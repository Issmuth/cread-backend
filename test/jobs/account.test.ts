/**
 * Export and account deletion (Requirements 7.1, 7.3, 7.4, 39.3, 39.4; task 15.4) against the Demo_Seed,
 * and Property 17: after the deletion job no row holds the reader's id, kept notes and chat entries show
 * "A former reader", and from the request on no list, search or suggestion returns the reader.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import type { ReaderId } from '@core/domain';
import { eq, inArray } from 'drizzle-orm';
import fc from 'fast-check';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { recordingSender } from '../../src/auth/email';
import { chatEntries, exportBundles, notes, readers } from '../../src/db/schema';
import { buildExport, cleanupExports, deleteAccount, FORMER_READER, FORMER_READER_NAME } from '../../src/jobs/account';
import { DEMO_ACCOUNT, seedDemo, type DemoGraph } from '../../src/seed/demoSeed';
import { memoryObjectStore } from '../../src/storage/objectStore';
import { memoryUploadStore } from '../../src/storage/uploads';
import { FEATURED_SINCE, importCatalogue } from '../../tools/ingest/catalogue';
import { testApi, type TestApi } from '../support/api';
import { CATALOGUE_TABLES, openTestDb, truncateAllButCatalogue, type TestDb } from '../support/db';

const APP = resolve(process.cwd(), 'vendor/cread');
const GRAPH = JSON.parse(readFileSync(resolve(APP, 'scripts/generated/demo-seed.json'), 'utf8')) as DemoGraph;
const DAY = 86_400_000;

let test: TestDb;
let api: TestApi;
let token: string;
const store = memoryUploadStore();
const mail = recordingSender();

async function freshDemo(): Promise<void> {
  await truncateAllButCatalogue(test, FEATURED_SINCE);
  await api.reset();
  api.clock.set(GRAPH.demoInstant);
  await seedDemo(test.db, api.auth, GRAPH);
  store.objects.clear();
  store.bodies.clear();
  mail.sent.length = 0;
  const res = await api.rpc('auth', 'logIn', [DEMO_ACCOUNT.email, DEMO_ACCOUNT.password]);
  token = res.headers.get('set-auth-token') ?? '';
}

beforeAll(async () => {
  test = await openTestDb();
  api = testApi(test);
  await importCatalogue(
    { db: test.db, store: memoryObjectStore(), cdnBase: 'https://cdn.test', now: () => GRAPH.demoInstant },
    { appRoot: APP },
  );
}, 300_000);
afterAll(async () => {
  await test.close();
});

const call = async (repo: string, method: string, args: unknown[] = []) => {
  const res = await api.rpc(repo, method, args, { token });
  return res.body.ok ? res.body.value : res.body.error;
};

/** Every row of every table outside the catalogue, as JSON. */
async function rows(): Promise<string[]> {
  const { rows: tables } = await test.client.query<{ tablename: string }>("select tablename from pg_tables where schemaname = 'public'");
  const out: string[] = [];
  for (const { tablename } of tables) {
    if ((CATALOGUE_TABLES as readonly string[]).includes(tablename)) continue;
    const { rows: data } = await test.client.query(`select * from "${tablename}"`);
    for (const d of data) out.push(`${tablename} ${JSON.stringify(d)}`);
  }
  return out;
}

describe('Export_Bundle (Requirements 7.1, 39.3)', () => {
  beforeEach(freshDemo, 120_000);

  it('builds the reader’s data as JSON in the private bucket, emails a 7-day link once, and deletes it after 7 days', async () => {
    expect(await call('auth', 'requestExport')).toBeUndefined();
    const job = api.enqueued.find((j) => j.name === 'export-build');
    expect(job?.data).toEqual({ reader: GRAPH.userId, requestedAt: GRAPH.demoInstant });
    const deps = { db: test.db, store, mail };
    expect(await buildExport(deps, job?.data ?? {}, GRAPH.demoInstant + 60_000)).toEqual({ built: true });
    const key = `exports/${GRAPH.userId}/${GRAPH.demoInstant}.json`;
    const bundle = JSON.parse(store.bodies.get(key) ?? '{}') as Record<string, unknown[]>;
    for (const part of [
      'shelves',
      'readingStates',
      'pageLog',
      'streak',
      'notes',
      'savedWords',
      'clubs',
      'races',
      'paperShelf',
      'swaps',
      'chats',
    ])
      expect(bundle).toHaveProperty(part);
    expect(bundle.account).toMatchObject({ email: DEMO_ACCOUNT.email, readerNo: DEMO_ACCOUNT.readerNo });
    expect(bundle.pageLog?.length).toBeGreaterThan(0);
    expect(bundle.clubs?.length).toBeGreaterThan(0);
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0]).toMatchObject({ to: DEMO_ACCOUNT.email, subject: 'Your Cread data' });
    expect(mail.sent[0]?.text).toContain(`https://uploads.test/${key}?get=1&expires=${7 * 24 * 3600}`);
    // the same request again builds and mails nothing
    expect(await buildExport(deps, job?.data ?? {}, GRAPH.demoInstant + 120_000)).toEqual({ built: false });
    expect(mail.sent).toHaveLength(1);
    expect(await cleanupExports(test.db, store, GRAPH.demoInstant + 7 * DAY)).toBe(0);
    expect(await cleanupExports(test.db, store, GRAPH.demoInstant + 7 * DAY + 60_001)).toBe(1);
    expect(store.bodies.has(key)).toBe(false);
    expect(await test.db.select().from(exportBundles)).toEqual([]);
  });
});

describe('Account deletion (Requirements 7.3, 39.4)', () => {
  beforeEach(freshDemo, 120_000);

  it('ends every session at once, then deletes the account, page log included, keeping notes as "A former reader"', async () => {
    const before = await test.db.select({ id: notes.id }).from(notes).where(eq(notes.author, GRAPH.userId));
    expect(before.length).toBeGreaterThan(0);
    expect(await call('auth', 'deleteAccount')).toBeUndefined();
    expect((await api.rpc('profile', 'getCard', [], { token })).status).toBe(401);
    const job = api.enqueued.find((j) => j.name === 'account-delete');
    expect(job).toMatchObject({ data: { reader: GRAPH.userId }, key: `account-delete:${GRAPH.userId}` });
    const result = await deleteAccount({ db: test.db, store }, GRAPH.userId, GRAPH.demoInstant);
    expect(result.deleted).toBe(true);
    expect(result.told.length).toBeGreaterThan(0);
    expect((await rows()).filter((r) => r.includes(`"${GRAPH.userId}"`))).toEqual([]);
    const kept = await test.db
      .select({ author: notes.author })
      .from(notes)
      .where(
        inArray(
          notes.id,
          before.map((n) => n.id),
        ),
      );
    expect(kept.every((n) => n.author === FORMER_READER)).toBe(true);
    const [former] = await test.db.select({ name: readers.name }).from(readers).where(eq(readers.id, FORMER_READER));
    expect(former?.name).toBe(FORMER_READER_NAME);
    // a second run finds nothing to do
    expect(await deleteAccount({ db: test.db, store }, GRAPH.userId, GRAPH.demoInstant)).toEqual({ deleted: false, told: [] });
  });
});

/** The lists, searches and suggestions the demo reader sees, by the call that showed them. */
async function seenByDemoReader(names: readonly string[]): Promise<Record<string, string>> {
  const clubs = (await call('club', 'listMine')) as { id: string }[];
  const replies: Record<string, string> = {};
  for (const [repo, method, args] of [
    ['friend', 'list', []],
    ['friend', 'requests', []],
    ['friend', 'suggestions', []],
    ['feed', 'list', []],
    ['race', 'list', []],
    ['league', 'getLeague', []],
    ['exchange', 'shelvesToBrowse', []],
    ['reading', 'friendsInBook', ['dracula']],
    ['note', 'forBook', ['dracula']],
    ...clubs.map((c) => ['club', 'get', [c.id]] as const),
    ...names.map((n) => ['friend', 'searchReaders', [n]] as const),
  ] as const)
    replies[`${repo}.${method}(${args.join(',')})`] = JSON.stringify(await call(repo, method, [...args]));
  return replies;
}

describe('Property 17: Deletion leaves no trace (Requirements 7.3, 7.4)', () => {
  const others = GRAPH.readers.map((r) => r.id as ReaderId).filter((id) => id !== GRAPH.userId);

  it('takes the reader out of every list at the request, and out of every table after the job', async () => {
    await fc.assert(
      fc.asyncProperty(fc.shuffledSubarray(others, { minLength: 1, maxLength: 6 }), async (gone) => {
        await freshDemo();
        const names = (await test.db.select({ name: readers.name }).from(readers).where(inArray(readers.id, gone))).map((r) => r.name);
        for (const reader of gone) {
          // the request, as `auth.deleteAccount` makes it
          await test.db.update(readers).set({ deletedAt: api.clock.now() }).where(eq(readers.id, reader));
          const seen = await seenByDemoReader(names);
          expect(Object.keys(seen).filter((call) => seen[call]?.includes(`"${reader}"`))).toEqual([]);
        }
        const chatsBefore = await test.db.select({ id: chatEntries.id, author: chatEntries.author }).from(chatEntries);
        for (const reader of gone) await deleteAccount({ db: test.db, store }, reader, api.clock.now());
        const left = await rows();
        for (const reader of gone) expect(left.filter((r) => r.includes(`"${reader}"`))).toEqual([]);
        // their chat entries are kept, by the former reader
        const chatsAfter = new Map(
          (await test.db.select({ id: chatEntries.id, author: chatEntries.author }).from(chatEntries)).map((c) => [c.id, c.author]),
        );
        for (const c of chatsBefore)
          if (gone.includes(c.author as ReaderId) && chatsAfter.has(c.id)) expect(chatsAfter.get(c.id)).toBe(FORMER_READER);
      }),
      // each run reseeds the demo and deletes up to six readers; 25 keeps the gate under a minute (60 passed once by hand)
      { numRuns: 25 },
    );
  }, 900_000);
});
