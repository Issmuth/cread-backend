/**
 * `npm run seed:demo` (or `-- --reset`, and `--load-readers=50` for the smoke load test's accounts): loads the Demo_Seed into the Staging Database (Requirement 37.1;
 * decision I72). The catalogue is imported first with `npm run ingest -- --all`. The Seed_Data graph is
 * the app's own (`vendor/cread/scripts/generated/demo-seed.json`); the sample account is
 * `corvid@mail.example`. Refused in production. No email is sent.
 */
import '../../src/tz';

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import pg from 'pg';
import { z } from 'zod';

import { createAuth } from '../../src/auth/auth';
import { recordingSender } from '../../src/auth/email';
import { createLogger } from '../../src/config/logger';
import { createDb } from '../../src/db/client';
import { migrateUnderLock } from '../../src/db/migrate';
import { DEMO_ACCOUNT, type DemoGraph } from '../../src/seed/demoSeed';
import { addLoadReaders, DemoLoadRefused, loadDemoSeed } from '../../src/seed/loadDemo';
import { systemClock } from '../../src/services/clock';
import { FEATURED_SINCE } from '../ingest/catalogue';

const env = z
  .object({
    ENVIRONMENT: z.enum(['development', 'staging', 'production']),
    DATABASE_URL: z.string().url(),
    AUTH_SECRET: z.string().min(32),
    PUBLIC_BASE_URL: z.string().url(),
    APP_ROOT: z.string().default(resolve(process.cwd(), 'vendor/cread')),
  })
  .safeParse(process.env);

async function main(): Promise<number> {
  const log = createLogger({ LOG_LEVEL: 'info', ROLE: 'worker', ENVIRONMENT: 'development' });
  if (!env.success) {
    log.error({ variables: env.error.issues.map((i) => i.path.join('.')) }, 'seed:demo: missing or invalid variables');
    return 1;
  }
  const graph = JSON.parse(readFileSync(resolve(env.data.APP_ROOT, 'scripts/generated/demo-seed.json'), 'utf8')) as DemoGraph;
  const pool = new pg.Pool({ connectionString: env.data.DATABASE_URL, max: 2 });
  try {
    await migrateUnderLock(pool, log);
    const db = createDb(pool);
    const auth = createAuth(db, { secret: env.data.AUTH_SECRET, baseUrl: env.data.PUBLIC_BASE_URL }, recordingSender(), systemClock);
    await loadDemoSeed(db, auth, graph, {
      environment: env.data.ENVIRONMENT,
      reset: process.argv.includes('--reset'),
      firstHuntWeek: FEATURED_SINCE,
    });
    const loadArg = process.argv.find((a) => a.startsWith('--load-readers='));
    const loadReaders = loadArg === undefined ? 0 : Number(loadArg.split('=')[1]);
    if (loadReaders > 0) await addLoadReaders(db, auth, loadReaders, env.data.ENVIRONMENT);
    log.info({ readerNo: DEMO_ACCOUNT.readerNo, loadReaders }, 'seed:demo: loaded; pin the clock with POST /dev/clock');
    return 0;
  } catch (error) {
    if (error instanceof DemoLoadRefused) {
      log.error(error.message);
      return 1;
    }
    throw error;
  } finally {
    await pool.end();
  }
}

main().then((code) => process.exit(code));
