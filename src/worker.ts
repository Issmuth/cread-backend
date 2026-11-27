/**
 * The Worker process (ROLE=worker). The Job_Queue's processors and schedules arrive with task 15.1;
 * until then it starts, reports its version and waits for the stop signal.
 */
import type { Config } from './config/config';
import type { Logger } from './config/logger';
import { onShutdown } from './lifecycle';
import { VERSION } from './shared/version';

export function startWorker(_config: Config, log: Logger): void {
  log.info({ version: VERSION }, 'worker started');
  // keeps the process alive until the job queue holds it open
  const idle = setInterval(() => undefined, 60_000);
  onShutdown(log, [() => Promise.resolve(clearInterval(idle))]);
}
