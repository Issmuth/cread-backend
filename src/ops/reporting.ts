/** The process's error reporter from its configuration: Sentry-style when `ERROR_TRACKING_DSN` is set (decision I73). */
import type { Config } from '../config/config';
import type { Logger } from '../config/logger';
import { VERSION } from '../shared/version';
import { noReporter, sentryReporter, type ErrorReporter } from './errorReporter';

export function errorReporterOf(config: Config, now: () => number, log: Logger): ErrorReporter {
  if (config.ERROR_TRACKING_DSN === undefined) return noReporter;
  return sentryReporter(config.ERROR_TRACKING_DSN, {
    environment: config.ENVIRONMENT,
    release: `${VERSION.service}+${VERSION.core.slice(0, 7)}`,
    now,
    onFailure: (reason) => log.warn({ err: reason instanceof Error ? reason.message : String(reason) }, 'error tracking failed'),
  });
}
