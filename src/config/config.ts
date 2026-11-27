/**
 * The typed configuration of the Cread_API and the Worker, read once from the environment and
 * checked against one schema at start-up (Requirement 3). A missing or malformed variable stops the
 * process with the variable's name; nothing serves requests on a bad configuration.
 */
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
  ROLE: z.enum(['api', 'worker']),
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
  return Object.freeze(config);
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
