import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { and, count, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { authUsers, checkpointAnswers, checkpoints, readers } from '../../src/db/schema';
import { DEMO_ACCOUNT, type DemoGraph } from '../../src/seed/demoSeed';
import { loadDemoSeed } from '../../src/seed/loadDemo';
import { memoryObjectStore } from '../../src/storage/objectStore';
import { FEATURED_SINCE, importCatalogue } from '../../tools/ingest/catalogue';
import { testApi, type TestApi } from '../support/api';
import { openTestDb, type TestDb } from '../support/db';

const APP = resolve(process.cwd(), 'vendor/cread');
const GRAPH = JSON.parse(readFileSync(resolve(APP, 'scripts/generated/demo-seed.json'), 'utf8')) as DemoGraph;
const options = { environment: 'staging', reset: false, firstHuntWeek: FEATURED_SINCE };

let test: TestDb;
let api: TestApi;
beforeAll(async () => {
  test = await openTestDb();
  api = testApi(test);
}, 120_000);
afterAll(async () => {
  await test.close();
});

const readerCount = async () => (await test.db.select({ n: count() }).from(readers))[0]?.n;
const automaticCount = async () => (await test.db.select({ n: count() }).from(checkpoints).where(eq(checkpoints.automatic, true)))[0]?.n;

describe('Loading the Demo_Seed into Staging (Requirement 37.1)', () => {
  it('needs the catalogue first, and is never run in production', async () => {
    await expect(loadDemoSeed(test.db, api.auth, GRAPH, options)).rejects.toThrow('Import the catalogue first');
    await expect(loadDemoSeed(test.db, api.auth, GRAPH, { ...options, environment: 'production' })).rejects.toThrow(
      'never loaded into production',
    );
  });

  it('loads the sample people with the corvid account, and replaces them only when asked', async () => {
    await importCatalogue(
      { db: test.db, store: memoryObjectStore(), cdnBase: 'https://cdn.test', now: () => GRAPH.demoInstant },
      { appRoot: APP },
    );
    const imported = await automaticCount();
    expect(imported).toBeGreaterThan(0);
    await loadDemoSeed(test.db, api.auth, GRAPH, options);
    const loaded = await readerCount();
    // the books' own Checkpoints survive the load (the cascade from races and readers once emptied them)
    expect(await automaticCount()).toBe(imported);
    // a rival is seeded past the checkpoints before their page, so races do not stall them at the first
    const irisPassed = await test.db
      .select({ page: checkpoints.page })
      .from(checkpointAnswers)
      .innerJoin(checkpoints, eq(checkpoints.id, checkpointAnswers.checkpoint))
      .where(and(eq(checkpointAnswers.reader, 'iris'), eq(checkpoints.bookId, 'crime'), eq(checkpoints.automatic, true)));
    expect(irisPassed.length).toBeGreaterThan(0);
    expect(Math.max(...irisPassed.map((c) => c.page))).toBeLessThanOrEqual(158);
    expect(loaded).toBeGreaterThan(10);
    const [corvid] = await test.db.select({ email: authUsers.email }).from(authUsers);
    expect(corvid?.email).toBe(DEMO_ACCOUNT.email);
    const session = await api.rpc('auth', 'logIn', [DEMO_ACCOUNT.email, DEMO_ACCOUNT.password]);
    expect(session.body).toMatchObject({ ok: true, value: { signedIn: true, onboardingDone: true } });

    await expect(loadDemoSeed(test.db, api.auth, GRAPH, options)).rejects.toThrow('pass --reset');
    await test.db.update(readers).set({ name: 'Changed' }).where(eq(readers.id, GRAPH.userId));
    await loadDemoSeed(test.db, api.auth, GRAPH, { ...options, reset: true });
    expect(await readerCount()).toBe(loaded);
    expect(await automaticCount()).toBe(imported);
    const [me] = await test.db.select({ name: readers.name }).from(readers).where(eq(readers.id, GRAPH.userId));
    expect(me?.name).toBe(DEMO_ACCOUNT.name);
  }, 300_000);
});
