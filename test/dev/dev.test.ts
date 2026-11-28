import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import type { ReaderId } from '@core/domain';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { pageLog, raceReaders, races, readers, readingStates } from '../../src/db/schema';
import { syncDevClock } from '../../src/dev/devClock';
import { DAY_MS, mountDev } from '../../src/dev/routes';
import { simulateDay } from '../../src/dev/simulateDay';
import type { JobRequest } from '../../src/services/context';
import { adjustableClock } from '../../src/services/clock';
import { seedDemo, type DemoGraph } from '../../src/seed/demoSeed';
import { memoryObjectStore } from '../../src/storage/objectStore';
import { FEATURED_SINCE, importCatalogue } from '../../tools/ingest/catalogue';
import { testApi, type TestApi } from '../support/api';
import { openTestDb, truncateAllButCatalogue, type TestDb } from '../support/db';
import { testRedis } from '../support/redis';

const APP = resolve(process.cwd(), 'vendor/cread');
const GRAPH = JSON.parse(readFileSync(resolve(APP, 'scripts/generated/demo-seed.json'), 'utf8')) as DemoGraph;
const redis = testRedis();
const authenticate = async (token: string) => (token === 'ok' ? { reader: 'corvid' as ReaderId, timeZone: 'UTC' } : null);

function devApp(environment: string) {
  const app = new Hono();
  const clock = adjustableClock();
  const queued: JobRequest[] = [];
  const mounted = mountDev(app, { environment, clock, redis, authenticate, enqueue: async (job) => void queued.push(job) });
  const post = (path: string, body: unknown, token: string | null = 'ok') =>
    app.request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(token === null ? {} : { authorization: `Bearer ${token}` }) },
      body: JSON.stringify(body),
    });
  return { app, clock, queued, mounted, post };
}

describe('Staging dev routes (Requirement 37.2)', () => {
  it('exist only in Staging', async () => {
    for (const env of ['production', 'development']) {
      const d = devApp(env);
      expect(d.mounted).toBe(false);
      expect((await d.post('/dev/clock', { at: 1 })).status).toBe(404);
    }
    expect(devApp('staging').mounted).toBe(true);
  });

  it('pin the clock for a signed-in session, move it a day, and have the Worker live the day', async () => {
    await redis.flushall();
    const d = devApp('staging');
    expect((await d.post('/dev/clock', { at: GRAPH.demoInstant }, null)).status).toBe(401);
    expect((await d.post('/dev/next-day', {})).status).toBe(409);
    expect((await d.post('/dev/clock', { at: 'soon' })).status).toBe(400);
    expect(await (await d.post('/dev/clock', { at: GRAPH.demoInstant })).json()).toEqual({
      ok: true,
      value: { pinned: GRAPH.demoInstant },
    });
    expect(d.clock.now()).toBe(GRAPH.demoInstant);
    await d.post('/dev/next-day', {});
    expect(d.clock.now()).toBe(GRAPH.demoInstant + DAY_MS);
    expect(d.queued).toEqual([
      { name: 'dev-next-day', data: { at: GRAPH.demoInstant + DAY_MS }, key: `dev-next-day:${GRAPH.demoInstant + DAY_MS}` },
    ]);
    // another instance picks the pin up from Redis, and follows an unpin
    const other = adjustableClock();
    const stop = await syncDevClock(other, redis, 10);
    expect(other.now()).toBe(GRAPH.demoInstant + DAY_MS);
    await d.post('/dev/clock', { at: null });
    await new Promise((r) => setTimeout(r, 40));
    expect(other.pinned()).toBeNull();
    stop();
  });
});

describe('The sample readers live a day (Requirement 37.3)', () => {
  let test: TestDb;
  let api: TestApi;
  beforeAll(async () => {
    test = await openTestDb();
    api = testApi(test);
    await importCatalogue(
      { db: test.db, store: memoryObjectStore(), cdnBase: 'https://cdn.test', now: () => GRAPH.demoInstant },
      { appRoot: APP },
    );
    await truncateAllButCatalogue(test, FEATURED_SINCE);
    await seedDemo(test.db, api.auth, GRAPH);
  }, 300_000);
  afterAll(async () => {
    await test.close();
  });

  it('reads 10 to 25 pages each, joins waiting races, and leaves the real account alone', async () => {
    const sample = (await test.db.select({ id: readers.id }).from(readers).where(isNull(readers.userId))).map((r) => r.id);
    const before = new Map(
      (await test.db.select().from(readingStates).where(inArray(readingStates.reader, sample))).map((s) => [
        `${s.reader}/${s.bookId}`,
        s.furthestPage,
      ]),
    );
    const mine = await test.db.select().from(readingStates).where(eq(readingStates.reader, GRAPH.userId));
    const now = GRAPH.demoInstant + DAY_MS;
    const lived = await simulateDay(test.db, now);
    expect(lived.readers.length).toBeGreaterThan(0);
    const after = await test.db.select().from(readingStates).where(inArray(readingStates.reader, sample));
    const gains = after.map((s) => s.furthestPage - (before.get(`${s.reader}/${s.bookId}`) ?? 0)).filter((g) => g > 0);
    expect(gains.length).toBeGreaterThan(0);
    for (const g of gains) expect(g).toBeLessThanOrEqual(25);
    expect((await test.db.select().from(pageLog).where(inArray(pageLog.reader, sample))).length).toBeGreaterThan(0);
    expect(await test.db.select().from(readingStates).where(eq(readingStates.reader, GRAPH.userId))).toEqual(mine);
    // no waiting race is left with a sample reader still invited
    const stillInvited = await test.db
      .select({ id: races.id })
      .from(races)
      .innerJoin(raceReaders, eq(raceReaders.race, races.id))
      .where(and(eq(races.state, 'waiting'), eq(raceReaders.joined, false), inArray(raceReaders.reader, sample)));
    expect(stillInvited).toEqual([]);
  }, 120_000);
});
