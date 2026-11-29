/**
 * Graceful shutdown: every Host stops a container with SIGTERM before killing it. The handlers run
 * once, in order, then the process exits; a handler that hangs past the grace period is cut off.
 * With `ROLE=all` the API and the Worker each register theirs; all of them run before the exit.
 */
import type { Logger } from './config/logger';

const GRACE_MS = 10_000;

const registered: (() => Promise<unknown>)[] = [];
let installed = false;

export function onShutdown(log: Logger, handlers: readonly (() => Promise<unknown>)[]): void {
  registered.push(...handlers);
  if (installed) return;
  installed = true;
  let stopping = false;
  const stop = (signal: NodeJS.Signals) => {
    if (stopping) return;
    stopping = true;
    log.info({ signal }, 'shutting down');
    const timer = setTimeout(() => {
      log.error('shutdown took too long, exiting');
      process.exit(1);
    }, GRACE_MS);
    timer.unref();
    void (async () => {
      for (const handler of registered) {
        try {
          await handler();
        } catch (error) {
          log.error({ err: error }, 'shutdown step failed');
        }
      }
      process.exit(0);
    })();
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}
