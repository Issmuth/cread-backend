/**
 * Loading the Demo_Seed into a Staging Database (Requirement 37.1; decision I72): every reader's rows are
 * cleared and the app's Seed_Data graph is written over the imported catalogue, with the sample account
 * `corvid@mail.example`. Refused in production, and refused over existing readers unless asked to reset.
 */
import { count, sql } from 'drizzle-orm';

import type { Auth } from '../auth/auth';
import type { Db } from '../db/client';
import { books, readers } from '../db/schema';
import { seedDemo, type DemoGraph, type SeededIds } from './demoSeed';

/** The tables the Ingest_Tool fills; a reset keeps them. */
export const CATALOGUE_TABLES: readonly string[] = [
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

export class DemoLoadRefused extends Error {}

export interface LoadOptions {
  readonly environment: string;
  /** Clear the readers already there. */
  readonly reset: boolean;
  /** The first hunt week the import wrote; later weeks were carried forward and go with a reset. */
  readonly firstHuntWeek: string;
}

/** Empties every table but the catalogue's, and what readers added to it (written Checkpoints, carried hunts). */
export async function clearReaders(db: Db, firstHuntWeek: string): Promise<void> {
  // node-postgres and PGlite both answer with `rows`
  const listed = (await db.execute(sql`select tablename from pg_tables where schemaname = 'public'`)) as unknown as {
    rows: { tablename: string }[];
  };
  const tables = listed.rows.map((r) => r.tablename).filter((t) => !CATALOGUE_TABLES.includes(t));
  await db.transaction(async (tx) => {
    await tx.execute(sql`delete from checkpoint_answers`);
    await tx.execute(sql`delete from checkpoints where automatic = false`);
    if (tables.length > 0) await tx.execute(sql.raw(`truncate ${tables.map((t) => `"${t}"`).join(', ')} restart identity cascade`));
    await tx.execute(sql`delete from hunts where week <> ${firstHuntWeek}`);
  });
}

export async function loadDemoSeed(db: Db, auth: Auth, graph: DemoGraph, options: LoadOptions): Promise<SeededIds> {
  if (options.environment === 'production') throw new DemoLoadRefused('The Demo_Seed is never loaded into production');
  const [catalogue] = await db.select({ n: count() }).from(books);
  if ((catalogue?.n ?? 0) === 0) throw new DemoLoadRefused('Import the catalogue first: npm run ingest -- --all');
  const [people] = await db.select({ n: count() }).from(readers);
  if ((people?.n ?? 0) > 0 && !options.reset) throw new DemoLoadRefused('Readers exist; pass --reset to clear them and load the Demo_Seed');
  await clearReaders(db, options.firstHuntWeek);
  return seedDemo(db, auth, graph);
}
