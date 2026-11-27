/**
 * Graceful shutdown: every Host stops a container with SIGTERM before killing it. The handlers run
 * once, in order, then the process exits; a handler that hangs past the grace period is cut off.
 */
import type { Logger } from './config/logger';

const GRACE_MS = 10_000;

export function onShutdown(log: Logger, handlers: readonly (() => Promise<unknown>)[]): void {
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
      for (const handler of handlers) {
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
