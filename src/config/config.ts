/**
 * The typed configuration of the Cread_API and the Worker, read once from the environment and
 * checked against one schema at start-up (Requirement 3). A missing or malformed variable stops the
 * process with the variable's name; nothing serves requests on a bad configuration.
 */
import { createPublicKey } from 'node:crypto';

import { z } from 'zod';

const nonEmpty = z.string().trim().min(1);
const url = z.url();

/** A comma-separated list of non-empty values ("a,b, c" gives ["a", "b", "c"]). */
const list = z
  .string()
  .transform((value) =>
    value
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item !== ''),
  )
  .pipe(z.array(nonEmpty).min(1));

const schema = z.object({
  // `all` runs the API and the Worker in one process, for a Host's single free service (decision I79)
  ROLE: z.enum(['api', 'worker', 'all']),
  ENVIRONMENT: z.enum(['development', 'staging', 'production']),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  PUBLIC_BASE_URL: url,
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),

  DATABASE_URL: url,
  DATABASE_POOL_SIZE: z.coerce.number().int().min(1).max(100).default(10),
  REDIS_URL: url,

  R2_ENDPOINT: url,
  R2_ACCESS_KEY_ID: nonEmpty,
  R2_SECRET_ACCESS_KEY: nonEmpty,
  R2_BOOKS_BUCKET: nonEmpty,
  R2_UPLOADS_BUCKET: nonEmpty,
  CDN_BASE_URL: url,
  CDN_SIGNING_KEY: nonEmpty,
  // the nightly Backup (decision I69): its private bucket and the operator's RSA public key (PEM, with
  // `\n` standing for line breaks); required in production, optional elsewhere
  R2_BACKUPS_BUCKET: nonEmpty.optional(),
  BACKUP_PUBLIC_KEY: nonEmpty.transform((pem) => pem.replaceAll('\\n', '\n')).optional(),

  AUTH_SECRET: z.string().min(32, 'must be at least 32 characters'),
  // Google sign-in waits on its developer credentials (Open question 6); without them it is refused.
  GOOGLE_CLIENT_ID: nonEmpty.optional(),
  GOOGLE_CLIENT_SECRET: nonEmpty.optional(),

  RESEND_API_KEY: nonEmpty,
  EMAIL_FROM: nonEmpty,

  // Expo's push service works without an access token unless enhanced push security is turned on.
  EXPO_ACCESS_TOKEN: nonEmpty.optional(),
  ALLOWED_CORE_COMMITS: list,
  ERROR_TRACKING_DSN: url.optional(),
});

export type Config = Readonly<z.infer<typeof schema>>;

/** Thrown when the environment does not satisfy the schema; lists every bad variable. */
export class ConfigError extends Error {
  readonly variables: readonly string[];

  constructor(problems: readonly { variable: string; message: string }[]) {
    super(`Invalid configuration:\n${problems.map((p) => `  ${p.variable}: ${p.message}`).join('\n')}`);
    this.name = 'ConfigError';
    this.variables = problems.map((p) => p.variable);
  }
}

/** Reads and checks the configuration; throws a `ConfigError` naming every bad variable. */
export function loadConfig(env: Readonly<Record<string, string | undefined>> = process.env): Config {
  const result = schema.safeParse(env);
  if (!result.success) {
    throw new ConfigError(result.error.issues.map((issue) => ({ variable: String(issue.path[0] ?? '(root)'), message: issue.message })));
  }
  const config = result.data;
  if ((config.GOOGLE_CLIENT_ID === undefined) !== (config.GOOGLE_CLIENT_SECRET === undefined)) {
    throw new ConfigError([
      { variable: 'GOOGLE_CLIENT_SECRET', message: 'GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are set together or not at all' },
    ]);
  }
  const backupProblems = backupKeyProblems(config);
  if (backupProblems.length > 0) throw new ConfigError(backupProblems);
  return Object.freeze(config);
}

/** Backups are set together, always in production, with an RSA public key of at least 3072 bits. */
function backupKeyProblems(config: z.infer<typeof schema>): { variable: string; message: string }[] {
  const { R2_BACKUPS_BUCKET: bucket, BACKUP_PUBLIC_KEY: pem } = config;
  if (bucket === undefined && pem === undefined)
    return config.ENVIRONMENT === 'production' ? [{ variable: 'BACKUP_PUBLIC_KEY', message: 'Backups are required in production' }] : [];
  if (bucket === undefined || pem === undefined)
    return [{ variable: 'BACKUP_PUBLIC_KEY', message: 'R2_BACKUPS_BUCKET and BACKUP_PUBLIC_KEY are set together or not at all' }];
  try {
    const key = createPublicKey(pem);
    if (key.asymmetricKeyType !== 'rsa' || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 3072)
      return [{ variable: 'BACKUP_PUBLIC_KEY', message: 'must be an RSA public key of at least 3072 bits' }];
  } catch {
    return [{ variable: 'BACKUP_PUBLIC_KEY', message: 'must be a PEM public key' }];
  }
  return [];
}

/** The entry points' start-up: the configuration, or the problem on stderr and exit code 1. */
export function configOrExit(env: Readonly<Record<string, string | undefined>> = process.env): Config {
  try {
    return loadConfig(env);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
}
