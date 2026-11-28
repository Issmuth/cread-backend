/**
 * Error tracking (Requirement 33.3; decision I73): unexpected errors go to the error-tracking service when
 * `ERROR_TRACKING_DSN` is set, as Sentry envelopes over `fetch`, so no SDK patches the process. An event
 * carries the error's type, message and stack frames, the environment, the release and a few tags (route
 * or job); never a request body, a token or an email. Sending is fire-and-forget: tracking never fails a
 * request.
 */
import { randomUUID } from 'node:crypto';

export type ErrorTags = Readonly<Record<string, string | number>>;

export interface ErrorReporter {
  report(error: unknown, tags?: ErrorTags): void;
}

export const noReporter: ErrorReporter = { report: () => undefined };

interface Dsn {
  readonly key: string;
  readonly endpoint: string;
}

/** `https://{key}@{host}/{project}` → the project's envelope endpoint and key. */
export function parseDsn(dsn: string): Dsn | null {
  try {
    const url = new URL(dsn);
    const project = url.pathname
      .split('/')
      .filter((p) => p !== '')
      .pop();
    if (url.username === '' || project === undefined) return null;
    return { key: url.username, endpoint: `${url.protocol}//${url.host}/api/${project}/envelope/` };
  } catch {
    return null;
  }
}

interface Frame {
  function: string;
  filename: string;
  lineno?: number;
  colno?: number;
}

/** V8 stack lines as Sentry frames, oldest call first. */
export function framesOf(stack: string | undefined): Frame[] {
  const frames: Frame[] = [];
  for (const line of (stack ?? '').split('\n').slice(1)) {
    const m = /^\s*at (?:(.+?) \()?(.+?):(\d+):(\d+)\)?$/.exec(line);
    if (m === null) continue;
    frames.push({ function: m[1] ?? '?', filename: m[2] ?? '?', lineno: Number(m[3]), colno: Number(m[4]) });
  }
  return frames.reverse();
}

export interface ReporterOptions {
  readonly environment: string;
  readonly release: string;
  readonly now: () => number;
  readonly fetch?: typeof fetch;
  /** Told when an event could not be sent, for the log. */
  readonly onFailure?: (reason: unknown) => void;
}

export function sentryReporter(dsn: string, options: ReporterOptions): ErrorReporter {
  const parsed = parseDsn(dsn);
  if (parsed === null) return noReporter;
  const fetchImpl = options.fetch ?? fetch;
  return {
    report(error, tags = {}) {
      const e = error instanceof Error ? error : new Error(typeof error === 'string' ? error : 'Non-error thrown');
      const eventId = randomUUID().replaceAll('-', '');
      const sentAt = new Date(options.now()).toISOString();
      const event = {
        event_id: eventId,
        timestamp: options.now() / 1000,
        platform: 'node',
        level: 'error',
        environment: options.environment,
        release: options.release,
        tags,
        exception: { values: [{ type: e.name, value: e.message, stacktrace: { frames: framesOf(e.stack) } }] },
      };
      const body = [JSON.stringify({ event_id: eventId, sent_at: sentAt }), JSON.stringify({ type: 'event' }), JSON.stringify(event)].join(
        '\n',
      );
      void fetchImpl(parsed.endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-sentry-envelope',
          'x-sentry-auth': `Sentry sentry_version=7, sentry_key=${parsed.key}, sentry_client=cread-backend/1`,
        },
        body,
      })
        .then((res) => {
          if (!res.ok) options.onFailure?.(new Error(`error tracking answered ${res.status}`));
        })
        .catch((reason: unknown) => options.onFailure?.(reason));
    },
  };
}
