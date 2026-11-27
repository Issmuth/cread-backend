/**
 * The Database handle services and rules use. Production runs node-postgres and the tests PGlite; both are
 * Drizzle `PgDatabase`s over the same schema, so code is written once against `Db` and `Tx`.
 */
import type { ExtractTablesWithRelations } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PgDatabase, PgQueryResultHKT, PgTransaction } from 'drizzle-orm/pg-core';
import type pg from 'pg';

import * as schema from './schema';

export type Schema = typeof schema;
export type Db = PgDatabase<PgQueryResultHKT, Schema, ExtractTablesWithRelations<Schema>>;
export type Tx = PgTransaction<PgQueryResultHKT, Schema, ExtractTablesWithRelations<Schema>>;

/** The production Database over a node-postgres pool. */
export function createDb(pool: pg.Pool): Db {
  return drizzle(pool, { schema });
}

export { schema };
