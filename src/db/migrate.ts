/**
 * Applies pending Migrations at API start-up under a PostgreSQL advisory lock (Requirement 33.5): the
 * first instance to take the lock migrates, the others wait on it and then find nothing left to do.
 * The lock lives on one connection, so the migration runs on that same checked-out client.
 */
import { resolve } from 'node:path';

import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import type pg from 'pg';

import type { Logger } from '../config/logger';

/** The advisory lock key of Cread's migrations: an arbitrary constant no other code takes. */
export const MIGRATION_LOCK_KEY = 4_270_421;

/** Committed migrations, at the same path relative to the working directory in development and in the image. */
export const MIGRATIONS_FOLDER = resolve(process.cwd(), 'src/db/migrations');

export async function migrateUnderLock(pool: pg.Pool, log: Logger, folder: string = MIGRATIONS_FOLDER): Promise<void> {
  const client = await pool.connect();
  try {
    const started = Date.now();
    await client.query('select pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);
    try {
      await migrate(drizzle(client), { migrationsFolder: folder });
      log.info({ ms: Date.now() - started }, 'migrations applied');
    } finally {
      await client.query('select pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY]);
    }
  } finally {
    client.release();
  }
}
