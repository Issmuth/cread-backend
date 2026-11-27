/**
 * Structured JSON logs (Requirement 33.1) that never carry a secret, a Session_Token, a password or
 * an email (Requirement 3.4). Readers are logged by id only.
 */
import { pino, type DestinationStream, type Logger } from 'pino';

import type { Config } from './config';

/** Field names whose values are replaced wherever they appear, at the top level or one level down. */
const SECRET_FIELDS = [
  'password',
  'newPassword',
  'currentPassword',
  'token',
  'sessionToken',
  'accessToken',
  'refreshToken',
  'idToken',
  'apiKey',
  'secret',
  'email',
  'authorization',
  'cookie',
];

export const REDACT_PATHS = [
  ...SECRET_FIELDS,
  ...SECRET_FIELDS.map((field) => `*.${field}`),
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
];

export type { Logger };

export function createLogger(config: Pick<Config, 'LOG_LEVEL' | 'ROLE' | 'ENVIRONMENT'>, destination?: DestinationStream): Logger {
  return pino(
    {
      level: config.LOG_LEVEL,
      base: { role: config.ROLE, environment: config.ENVIRONMENT },
      redact: { paths: REDACT_PATHS, censor: '[redacted]' },
      timestamp: pino.stdTimeFunctions.isoTime,
    },
    destination,
  );
}
