/**
 * `npm run ingest -- --all` (or `-- crime dracula`): publishes the Cread_App's catalogue from local disk
 * to the Database and the public bucket (Requirement 10). Reads only the variables it needs, applies
 * pending Migrations under the lock first, and exits 1 when any book was refused.
 */
import '../../src/tz';

import { resolve } from 'node:path';

import pg from 'pg';
import { z } from 'zod';

import { createDb } from '../../src/db/client';
import { migrateUnderLock } from '../../src/db/migrate';
import { createLogger } from '../../src/config/logger';
import { systemClock } from '../../src/services/clock';
import { r2ObjectStore } from '../../src/storage/objectStore';
import { importCatalogue } from './catalogue';
import { dictionarySize, importDictionary, readDictionary } from './dictionary';

const env = z
  .object({
    DATABASE_URL: z.string().url(),
    R2_ENDPOINT: z.string().url(),
    R2_ACCESS_KEY_ID: z.string().min(1),
    R2_SECRET_ACCESS_KEY: z.string().min(1),
    R2_BOOKS_BUCKET: z.string().min(1),
    CDN_BASE_URL: z.string().url(),
    APP_ROOT: z.string().default(resolve(process.cwd(), 'vendor/cread')),
  })
  .safeParse(process.env);

async function main(): Promise<number> {
  const log = createLogger({ LOG_LEVEL: 'info', ROLE: 'worker', ENVIRONMENT: 'development' });
  if (!env.success) {
    log.error({ variables: env.error.issues.map((i) => i.path.join('.')) }, 'ingest: missing or invalid variables');
    return 1;
  }
  const args = process.argv.slice(2);
  const all = args.includes('--all');
  const only = args.filter((a) => !a.startsWith('--'));
  if (!all && only.length === 0) {
    log.error('ingest: name books, or pass --all');
    return 1;
  }
  const pool = new pg.Pool({ connectionString: env.data.DATABASE_URL, max: 2 });
  try {
    await migrateUnderLock(pool, log);
    const report = await importCatalogue(
      {
        db: createDb(pool),
        store: r2ObjectStore({
          endpoint: env.data.R2_ENDPOINT,
          accessKeyId: env.data.R2_ACCESS_KEY_ID,
          secretAccessKey: env.data.R2_SECRET_ACCESS_KEY,
          bucket: env.data.R2_BOOKS_BUCKET,
        }),
        cdnBase: env.data.CDN_BASE_URL.replace(/\/$/, ''),
        now: () => systemClock.now(),
      },
      { appRoot: env.data.APP_ROOT, ...(all ? {} : { only }), log: (line) => log.info(line) },
    );
    // the Wiktionary dictionary beside the Prototype's words (decision I77)
    const db = createDb(pool);
    const added = await importDictionary(db, readDictionary());
    log.info({ added, total: await dictionarySize(db) }, 'dictionary imported');
    log.info(
      {
        published: report.published.length,
        unchanged: report.unchanged.length,
        metadata: report.metadata.length,
        refused: report.refused.length,
      },
      'ingest finished',
    );
    return report.refused.length > 0 ? 1 : 0;
  } finally {
    await pool.end();
  }
}

process.exitCode = await main();
