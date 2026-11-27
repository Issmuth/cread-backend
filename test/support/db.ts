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

export async function openTestDb(): Promise<TestDb> {
  const client = new PGlite({ extensions: { pg_trgm } });
  const db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
  return { db, client, close: () => client.close() };
}

/** Empties every table of the schema, keeping the Migrations. */
export async function truncateAll(test: TestDb): Promise<void> {
  const { rows } = await test.client.query<{ tablename: string }>("select tablename from pg_tables where schemaname = 'public'");
  const names = rows.map((r) => `"${r.tablename}"`);
  if (names.length > 0) await test.client.exec(`truncate ${names.join(', ')} restart identity cascade`);
}
