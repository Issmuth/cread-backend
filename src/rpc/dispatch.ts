/**
 * The RPC dispatcher (design, Request lifecycle; Requirements 4 and 5). For `POST /rpc/{repo}/{method}`:
 *
 * 1. checks the Shared_Core version (`426`), the session (`401`, public methods excepted) and the Rate_Limiter (`429`);
 * 2. parses `{ args }` with the method's schema (`400 invalid_input` with the failing path);
 * 3. runs the service method in one transaction, retried on a serialization conflict, recording a changed
 *    Reader_Time_Zone in the same transaction;
 * 4. after commit only, publishes the Invalidation_Events and enqueues the jobs the call caused;
 * 5. answers `{ ok: true, value }`, or `{ ok: false, error }` with the code's status.
 */
import type { RepoName, Repositories } from '@core/data/repositories';
import type { ReaderId } from '@core/domain';
import { eq } from 'drizzle-orm';
import type { Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';

import { LIMITS, type RateLimiter } from '../api/rateLimit';
import type { Logger } from '../config/logger';
import type { Db, Tx } from '../db/client';
import { readers } from '../db/schema';
import type { ServerClock } from '../services/clock';
import type { JobRequest, OutsideTransaction, PlainContext, QueryArea, ServiceContext, ServiceFactory } from '../services/context';
import { signUploadRefs, type UploadSigner } from '../storage/uploads';
import { errorBody, isRepoError, isRetryableConflict, STATUS_OF } from './errors';
import { findRoute } from './routeTable';
import type { ErrorReporter } from '../ops/errorReporter';

/** The signed-in reader a Session_Token belongs to, with the time zone stored for them. */
export interface SessionReader {
  readonly reader: ReaderId;
  readonly timeZone: string;
  /** The daily goal stored for them (decision I39). */
  readonly dailyGoal?: number;
  /** The Daily parts morning time stored for them (decision I70). */
  readonly dailyPartTime?: string;
  /** The account's email; Staging's shared demo account reads the pinned Demo_Date (`clockFor`). */
  readonly email?: string;
}

/** Resolves a bearer Session_Token; null for a missing, expired or revoked one. Implemented by the Auth_Service. */
export type Authenticator = (token: string) => Promise<SessionReader | null>;

/** Publishes Invalidation_Events to the Live_Channel (Redis fan-out in task 14). */
export interface EventPublisher {
  publish(readers: readonly ReaderId[], areas: readonly QueryArea[]): Promise<void>;
}

/** Enqueues jobs for the Worker (BullMQ in task 15). */
export interface JobQueue {
  enqueue(job: JobRequest): Promise<void>;
}

export type ServiceRegistry = { readonly [K in RepoName]?: ServiceFactory<K> | OutsideTransaction<K> };

export interface DispatchDeps {
  readonly db: Db;
  /** Real time: rate limits, signed URLs, and every call without a clock of its own. */
  readonly clock: ServerClock;
  /**
   * The clock a signed-in reader's call runs on, when it is not `clock`: Staging gives the shared demo
   * account its pinned Demo_Date and every other account real time.
   */
  readonly clockFor?: (session: SessionReader) => ServerClock;
  readonly log: Logger;
  readonly authenticate: Authenticator;
  readonly limiter: RateLimiter;
  readonly services: ServiceRegistry;
  readonly events: EventPublisher;
  readonly jobs: JobQueue;
  /** Shared_Core commits (or their prefixes) the API accepts in `X-Cread-Core` (Requirement 4.7). */
  readonly allowedCores: readonly string[];
  /** Where unexpected errors are reported (decision I73); none without a DSN. */
  readonly report?: ErrorReporter;
  /** Turns `upload:{key}` references in a reply into signed CDN URLs for its reader (decision I64). */
  readonly uploads?: UploadSigner;
}

/** The fallback zone when a signed-out call sends none (it only orders "today" for public methods). */
const DEFAULT_ZONE = 'UTC';
const MAX_ATTEMPTS = 3;

const bodySchema = z.object({ args: z.array(z.unknown()) });

/** The goal before a reader's phone has sent one: the app's default (UI 23.4). */
export const DEFAULT_DAILY_GOAL = 20;

/** A daily goal the app may send: whole pages from 1 to 500. */
/** The Daily parts morning times the app offers (decision I70). */
export const DAILY_PART_TIMES = ['07:00', '08:00', '09:00'] as const;
export const DEFAULT_DAILY_PART_TIME = '08:00';

/** `X-Daily-Part-Time`: one of the app's morning times, or undefined. */
export function parseDailyPartTime(sent: string | undefined): string | undefined {
  return sent !== undefined && (DAILY_PART_TIMES as readonly string[]).includes(sent) ? sent : undefined;
}

export function parseDailyGoal(sent: string | undefined): number | undefined {
  if (sent === undefined || !/^\d{1,3}$/.test(sent)) return undefined;
  const n = Number(sent);
  return n >= 1 && n <= 500 ? n : undefined;
}

/** True for an IANA zone this runtime knows. */
export function isTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return zone.length > 0 && zone.length <= 64;
  } catch {
    return false;
  }
}

class Refusal extends Error {
  constructor(
    readonly status: number,
    readonly body: unknown,
    readonly headers: Readonly<Record<string, string>> = {},
  ) {
    super('refused');
  }
}

/** The largest request body an RPC_Route reads. */
export const MAX_BODY_BYTES = 256 * 1024;

/** The reply header carrying the server's clock, an instant in ms. */
export const NOW_HEADER = 'x-cread-now';

export function mountRpc(app: Hono, deps: DispatchDeps): void {
  app.use(
    '/rpc/*',
    bodyLimit({ maxSize: MAX_BODY_BYTES, onError: (c) => c.json(errorBody('invalid_input', 'The request body is too large'), 413) }),
  );
  app.post('/rpc/:repo/:method', async (c) => {
    // the server's now on every reply, so the app's screens read the same clock as its data: the demo
    // account's pinned Demo_Date on Staging, or real time (found on a device: the app said "November
    // seal" and "1 min ago" over April 2027 data). A signed-in call replaces it with its reader's clock.
    c.header(NOW_HEADER, String(deps.clock.now()));
    try {
      return await dispatch(c, deps);
    } catch (error) {
      if (error instanceof Refusal) {
        for (const [name, value] of Object.entries(error.headers)) c.header(name, value);
        return c.json(error.body as object, error.status as 400);
      }
      deps.log.error({ err: error, route: c.req.path }, 'rpc failed');
      deps.report?.report(error, { route: `${c.req.param('repo')}.${c.req.param('method')}` });
      return c.json(errorBody('unavailable', 'The service is unavailable'), 500);
    }
  });
}

async function dispatch(c: Context, deps: DispatchDeps): Promise<Response> {
  const repo = c.req.param('repo') ?? '';
  const method = c.req.param('method') ?? '';
  const route = findRoute(repo, method);
  if (route === undefined) throw new Refusal(404, errorBody('not_found', `No method ${repo}.${method}`));

  const core = c.req.header('x-cread-core') ?? '';
  if (!deps.allowedCores.some((allowed) => core.startsWith(allowed))) {
    throw new Refusal(426, errorBody('invalid_input', 'This version of the app is no longer supported'));
  }

  const now = deps.clock.now();
  const session = await authenticate(c, deps);
  if (session === null && !route.public) throw new Refusal(401, errorBody('invalid_input', 'Sign in again'));
  const clock = session !== null && deps.clockFor !== undefined ? deps.clockFor(session) : deps.clock;
  if (clock !== deps.clock) c.header(NOW_HEADER, String(clock.now()));

  const limitKey = session !== null ? `reader:${session.reader}` : `addr:${address(c)}`;
  const decision = await deps.limiter.hit(limitKey, session !== null ? LIMITS.reader : LIMITS.address, now);
  if (!decision.allowed) {
    throw new Refusal(429, errorBody('limit_reached', 'Too many requests'), {
      'Retry-After': String(Math.ceil(decision.retryAfterMs / 1000)),
    });
  }

  const sentZone = c.req.header('x-time-zone');
  const zone = sentZone !== undefined && isTimeZone(sentZone) ? sentZone : (session?.timeZone ?? DEFAULT_ZONE);
  const storedGoal = session?.dailyGoal ?? DEFAULT_DAILY_GOAL;
  const dailyGoal = parseDailyGoal(c.req.header('x-daily-goal')) ?? storedGoal;
  const storedPartTime = session?.dailyPartTime ?? DEFAULT_DAILY_PART_TIME;
  const dailyPartTime = parseDailyPartTime(c.req.header('x-daily-part-time')) ?? storedPartTime;
  // what changed about the reader's phone, recorded with the call (Requirement 8.2, decision I39)
  const phoneChanges =
    session === null
      ? {}
      : {
          ...(zone !== session.timeZone ? { timeZone: zone } : {}),
          ...(dailyGoal !== storedGoal ? { dailyGoal } : {}),
          ...(dailyPartTime !== storedPartTime ? { dailyPartTime } : {}),
        };

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    throw new Refusal(400, errorBody('invalid_input', 'The body is not JSON'));
  }
  const envelope = bodySchema.safeParse(body);
  if (!envelope.success) throw new Refusal(400, errorBody('invalid_input', 'Expected { "args": [...] }', 'args'));
  const parsed = route.schema.safeParse(envelope.data.args);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Refusal(400, errorBody('invalid_input', issue?.message ?? 'Invalid arguments', ['args', ...(issue?.path ?? [])].join('.')));
  }

  const entry = deps.services[route.repo] as ServiceFactory<RepoName> | OutsideTransaction<RepoName> | undefined;
  if (entry === undefined) throw new Refusal(503, errorBody('unavailable', `${route.repo} is not served yet`));

  const events: { readers: readonly ReaderId[]; areas: readonly QueryArea[] }[] = [];
  const jobs: JobRequest[] = [];
  const replyHeaders = new Map<string, string>();
  const shared = (): Omit<ServiceContext, 'tx'> => ({
    clock,
    reader: session?.reader ?? null,
    zone,
    dailyGoal,
    request: { header: (name) => c.req.header(name), address: address(c) },
    reply: { header: (name, value) => void replyHeaders.set(name, value) },
    events: { invalidate: (to, areas) => events.push({ readers: [...to], areas: [...areas] }) },
    jobs: { enqueue: (job) => jobs.push(job) },
  });
  const invoke = (service: unknown) => {
    const call = (service as Record<string, ((...args: unknown[]) => Promise<unknown>) | undefined>)[route.method];
    if (call === undefined) throw new Refusal(503, errorBody('unavailable', `${route.repo}.${route.method} is not served yet`));
    return call.apply(service, [...(parsed.data as readonly unknown[])]);
  };
  const reset = () => {
    events.length = 0;
    jobs.length = 0;
    replyHeaders.clear();
  };

  let value: unknown;
  try {
    if (typeof entry === 'function') {
      value = await inTransaction(deps.db, async (tx) => {
        reset();
        if (session !== null && Object.keys(phoneChanges).length > 0) {
          await tx.update(readers).set(phoneChanges).where(eq(readers.id, session.reader));
        }
        return invoke(entry({ ...shared(), tx }));
      });
    } else {
      if (session !== null && Object.keys(phoneChanges).length > 0) {
        await deps.db.update(readers).set(phoneChanges).where(eq(readers.id, session.reader));
      }
      const ctx: PlainContext = { ...shared(), db: deps.db };
      value = await invoke(entry.outsideTransaction(ctx));
    }
  } catch (error) {
    if (isRepoError(error)) throw new Refusal(STATUS_OF[error.code], errorBody(error.code, error.message));
    throw error;
  }
  for (const [name, headerValue] of replyHeaders) c.header(name, headerValue);

  // released only now, after commit: nothing escapes a rolled-back call
  await Promise.all([...events.map((e) => deps.events.publish(e.readers, e.areas)), ...jobs.map((job) => deps.jobs.enqueue(job))]).catch(
    (error: unknown) => deps.log.error({ err: error }, 'post-commit release failed'),
  );

  // a void method answers { ok: true } with no value (JSON leaves undefined out); null stays a value
  return c.json(
    value === undefined
      ? { ok: true }
      : { ok: true, value: deps.uploads === undefined ? value : signUploadRefs(value, deps.uploads, deps.clock.now()) },
  );
}

async function authenticate(c: Context, deps: DispatchDeps): Promise<SessionReader | null> {
  const header = c.req.header('authorization') ?? '';
  const match = /^Bearer (.+)$/i.exec(header);
  if (match?.[1] === undefined) return null;
  return deps.authenticate(match[1]);
}

/** The caller's address, for signed-out rate limits; the Host's proxy sets the forwarded header. */
function address(c: Context): string {
  return c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ?? c.req.header('x-real-ip') ?? 'unknown';
}

/** Runs `work` in a transaction, retrying a serialization conflict up to three times (Requirement 12.3). */
async function inTransaction<T>(db: Db, work: (tx: Tx) => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await db.transaction(work);
    } catch (error) {
      if (!isRetryableConflict(error) || attempt >= MAX_ATTEMPTS) throw error;
    }
  }
}

/** The repositories a service may call, for typing service registries. */
export type { Repositories };
