/**
 * Loading the Demo_Seed into a Staging Database (Requirement 37.1; decision I72): every reader's rows are
 * cleared and the app's Seed_Data graph is written over the imported catalogue, with the sample account
 * `corvid@mail.example`. Refused in production, and refused over existing readers unless asked to reset.
 */
import { count, eq, sql } from 'drizzle-orm';

import type { Auth } from '../auth/auth';
import type { Db } from '../db/client';
import { books, checkpoints, readers } from '../db/schema';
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
    // `checkpoints` has foreign keys to `races` and `readers`, so the cascade below empties it too: the
    // books' own Checkpoints are kept aside and put back, or a reset after an import leaves none (found
    // on a device: no book had a checkpoint, and an ingest of unchanged books does not rewrite them)
    const automatic = await tx.select().from(checkpoints).where(eq(checkpoints.automatic, true));
    if (tables.length > 0) await tx.execute(sql.raw(`truncate ${tables.map((t) => `"${t}"`).join(', ')} restart identity cascade`));
    for (let i = 0; i < automatic.length; i += 500) await tx.insert(checkpoints).values(automatic.slice(i, i + 500)).onConflictDoNothing();
    await tx.execute(sql`delete from hunts where week <> ${firstHuntWeek}`);
  });
}

/** The smoke load test's readers (Requirement 38.4): `load-01@loadtest.invalid` and on, never mailed. */
export const LOAD_PASSWORD = 'loadtest-reader';
export const loadEmail = (n: number): string => `load-${String(n).padStart(2, '0')}@loadtest.invalid`;

/** Adds `n` onboarded accounts for the smoke load test, beside the Demo_Seed; refused in production. */
export async function addLoadReaders(db: Db, auth: Auth, n: number, environment: string): Promise<void> {
  if (environment === 'production') throw new DemoLoadRefused('Load-test readers are never added to production');
  for (let i = 1; i <= n; i++) {
    const name = `load_reader_${String(i).padStart(2, '0')}`;
    const { user } = await auth.api.signUpEmail({ body: { email: loadEmail(i), password: LOAD_PASSWORD, name } });
    await db.update(readers).set({ name, nameLower: name, onboardingDone: true }).where(eq(readers.userId, user.id));
  }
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
