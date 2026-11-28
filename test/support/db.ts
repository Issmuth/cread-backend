/**
 * A real PostgreSQL in the test process (PGlite) with the committed Migrations applied (Requirement
 * 38.1). Open one per test file, and `truncateAll` between tests for a clean Database.
 */
import { PGlite } from '@electric-sql/pglite';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { schema, type Db } from '../../src/db/client';
import { MIGRATIONS_FOLDER } from '../../src/db/migrate';

export interface TestDb {
  readonly db: Db;
  readonly client: PGlite;
  close(): Promise<void>;
}

/** A statement the services ran, as the query-plan check reads them. */
export interface RanStatement {
  readonly sql: string;
  readonly params: unknown[];
}

/** Opens the Database; with `record`, every statement Drizzle runs (in transactions too) is pushed to it. */
export async function openTestDb(record?: { push(statement: RanStatement): unknown }): Promise<TestDb> {
  const client = new PGlite({ extensions: { pg_trgm } });
  const logger = record === undefined ? undefined : { logQuery: (sql: string, params: unknown[]) => void record.push({ sql, params }) };
  const db = drizzle(client, { schema, ...(logger === undefined ? {} : { logger }) });
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
  return { db, client, close: () => client.close() };
}

/** Empties every table of the schema, keeping the Migrations. */
export async function truncateAll(test: TestDb): Promise<void> {
  const { rows } = await test.client.query<{ tablename: string }>("select tablename from pg_tables where schemaname = 'public'");
  const names = rows.map((r) => `"${r.tablename}"`);
  if (names.length > 0) await test.client.exec(`truncate ${names.join(', ')} restart identity cascade`);
}

/** The catalogue's tables, which the Ingest_Tool fills and a test may keep between tests. */
export const CATALOGUE_TABLES = [
  'books',
  'book_versions',
  'drawers',
  'featured',
  'first_books',
  'seal_defs',
  'dictionary',
  'venues',
  'hunts',
  'checkpoints',
];

/**
 * Empties every table but the catalogue's, keeping the Migrations; written Checkpoints and carried hunts
 * go too, so only what the import wrote stays.
 */
export async function truncateAllButCatalogue(test: TestDb, firstHuntWeek: string): Promise<void> {
  const { rows } = await test.client.query<{ tablename: string }>("select tablename from pg_tables where schemaname = 'public'");
  const names = rows.map((r) => r.tablename).filter((n) => !CATALOGUE_TABLES.includes(n) && !n.startsWith('__drizzle'));
  await test.client.exec('delete from checkpoint_answers; delete from checkpoints where automatic = false;');
  if (names.length > 0) await test.client.exec(`truncate ${names.map((n) => `"${n}"`).join(', ')} restart identity cascade`);
  await test.client.query('delete from hunts where week <> $1', [firstHuntWeek]);
}
