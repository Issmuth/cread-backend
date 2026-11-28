/**
 * The Worker's scheduled jobs (Requirement 30; task 15.2) against the Demo_Seed: each sweep settles what
 * fell due, publishes after commit and queues its notices once; and Property 12, running any of them
 * twice at the same instant changes nothing the second time.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import type { ReaderId } from '@core/domain';
import { and, eq } from 'drizzle-orm';
import fc from 'fast-check';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { hunts, readAlongMembers, readers, readingStates, streaks } from '../../src/db/schema';
import { weekOf } from '../../src/db/queries/hunt';
import { SCHEDULED_JOBS, SCHEDULES } from '../../src/jobs/schedules';
import { SWEEPS, type SweepDeps } from '../../src/jobs/sweeps';
import { seedDemo, type DemoGraph } from '../../src/seed/demoSeed';
import type { JobRequest, QueryArea } from '../../src/services/context';
import { fromWall, localDay } from '../../src/services/zone';
import { memoryObjectStore } from '../../src/storage/objectStore';
import { memoryUploadStore } from '../../src/storage/uploads';
import { memoryPushService } from '../../src/push/service';
import { FEATURED_SINCE, importCatalogue } from '../../tools/ingest/catalogue';
import { testApi, type TestApi } from '../support/api';
import { CATALOGUE_TABLES, openTestDb, truncateAllButCatalogue, type TestDb } from '../support/db';

const APP = resolve(process.cwd(), 'vendor/cread');
const GRAPH = JSON.parse(readFileSync(resolve(APP, 'scripts/generated/demo-seed.json'), 'utf8')) as DemoGraph;
const DAY = 86_400_000;

let test: TestDb;
let api: TestApi;
const published: { readers: readonly ReaderId[]; areas: readonly QueryArea[] }[] = [];
// the queue as BullMQ keeps it: one job per idempotency key
const queued = new Map<string, JobRequest>();
let deps: SweepDeps;

async function freshDemo(): Promise<void> {
  await truncateAllButCatalogue(test, FEATURED_SINCE);
  await api.reset();
  await seedDemo(test.db, api.auth, GRAPH);
  published.length = 0;
  queued.clear();
}

beforeAll(async () => {
  test = await openTestDb();
  api = testApi(test);
  await importCatalogue(
    { db: test.db, store: memoryObjectStore(), cdnBase: 'https://cdn.test', now: () => GRAPH.demoInstant },
    { appRoot: APP },
  );
  deps = {
    db: test.db,
    events: { publish: async (readers, areas) => void published.push({ readers, areas }) },
    enqueue: async (job) => void (queued.has(job.key) || queued.set(job.key, job)),
    uploads: memoryUploadStore(),
    push: memoryPushService(),
  };
}, 300_000);
afterAll(async () => {
  await test.close();
});

/** The wall time `HH:MM` on `day` in the demo zone, as an instant. */
const at = (day: string, time: string) => fromWall(Date.parse(`${day}T${time}:00Z`), GRAPH.zone);
const run = (name: keyof typeof SWEEPS, now: number) => {
  const sweep = SWEEPS[name];
  if (sweep === undefined) throw new Error(`no sweep ${name}`);
  return sweep(deps, now);
};

describe('Schedules (Requirement 30.1)', () => {
  it('schedules every job of design component 8 that runs on a clock', () => {
    expect(SCHEDULED_JOBS.sort()).toEqual(
      [
        'backup',
        'daily-part-notice',
        'day-close',
        'exchange-lapse',
        'push-receipts',
        'race-close',
        'read-along-notice',
        'upload-cleanup',
        'week-close',
        'weekly-hunt',
      ].sort(),
    );
    expect(SCHEDULES['day-close']).toEqual({ every: 15 * 60_000 });
    expect(SCHEDULES['weekly-hunt']).toEqual({ pattern: '0 12 * * 0' });
  });
});

describe('Scheduled sweeps (Requirements 13.3, 14.3, 15.5, 16.3, 19.4, 21.4, 27.4)', () => {
  beforeEach(freshDemo, 120_000);

  it('closes each reader’s day after their midnight, once, and tells them', async () => {
    const now = GRAPH.demoInstant + DAY;
    expect(await run('day-close', now)).toBeGreaterThan(0);
    const [row] = await test.db.select({ through: streaks.closedThrough }).from(streaks).where(eq(streaks.reader, GRAPH.userId));
    expect(row?.through).toBe(localDay(GRAPH.demoInstant, GRAPH.zone));
    expect(published).toContainEqual({ readers: [GRAPH.userId], areas: ['streak', 'profile'] });
    expect(await run('day-close', now)).toBe(0);
  });

  it('closes the league week once it has ended, telling every member', async () => {
    expect(await run('week-close', GRAPH.demoInstant)).toBe(0);
    const later = GRAPH.demoInstant + 8 * DAY;
    expect(await run('week-close', later)).toBeGreaterThan(0);
    expect(published.some((e) => e.readers.includes(GRAPH.userId) && e.areas.includes('league'))).toBe(true);
    expect(await run('week-close', later)).toBe(0);
  });

  it('sends "Today’s entry" to the read-along’s members from 08:00 on the entry’s date, once each', async () => {
    const [ra] = GRAPH.readAlongs;
    if (ra === undefined) throw new Error('the demo has a read-along');
    const first = ra.entries[0]?.date ?? '';
    // the Demo_Seed holds the read-along's member count only; two readers join it
    await test.db.insert(readAlongMembers).values([
      { readAlong: ra.id, reader: GRAPH.userId },
      { readAlong: ra.id, reader: 'iris' },
    ]);
    const members = await test.db.select().from(readAlongMembers).where(eq(readAlongMembers.readAlong, ra.id));
    expect(members).toHaveLength(2);
    expect(await run('read-along-notice', at(first, '07:59'))).toBe(0);
    expect(await run('read-along-notice', at(first, '08:05'))).toBe(members.length);
    expect(await run('read-along-notice', at(first, '09:05'))).toBe(0);
    const keys = [...queued.keys()];
    expect(keys).toHaveLength(members.length);
    for (const m of members) expect(keys).toContain(`read-along-notice:${ra.id}:${first}:${m.reader}`);
    expect([...queued.values()][0]).toMatchObject({
      name: 'push-send',
      data: { kind: 'read_along_entry', readAlongId: ra.id, date: first },
    });
  });

  it('sends the Daily parts morning notice once a Local_Day for each book with Daily parts on', async () => {
    const [state] = await test.db.select().from(readingStates).where(eq(readingStates.reader, GRAPH.userId)).limit(1);
    if (state === undefined) throw new Error('the demo reader reads a book');
    await test.db
      .update(readingStates)
      .set({ dailyParts: true, finishedOn: null })
      .where(and(eq(readingStates.reader, GRAPH.userId), eq(readingStates.bookId, state.bookId)));
    const day = localDay(GRAPH.demoInstant + DAY, GRAPH.zone);
    expect(await run('daily-part-notice', at(day, '07:30'))).toBe(0);
    expect(await run('daily-part-notice', at(day, '08:30'))).toBe(1);
    expect(await run('daily-part-notice', at(day, '12:30'))).toBe(0);
    expect(queued.get(`daily-part-notice:${GRAPH.userId}:${day}:${state.bookId}`)).toMatchObject({
      name: 'push-send',
      data: { reader: GRAPH.userId, kind: 'daily_part', bookId: state.bookId },
    });
    // the next morning is a new notice
    expect(await run('daily-part-notice', at(localDay(GRAPH.demoInstant + 2 * DAY, GRAPH.zone), '08:30'))).toBe(1);
    // and it follows the morning time the phone chose (decision I70)
    await test.db.update(readers).set({ dailyPartTime: '07:00' }).where(eq(readers.id, GRAPH.userId));
    const third = localDay(GRAPH.demoInstant + 3 * DAY, GRAPH.zone);
    expect(await run('daily-part-notice', at(third, '06:30'))).toBe(0);
    expect(await run('daily-part-notice', at(third, '07:05'))).toBe(1);
  });

  it('fixes the coming week’s hunt before the week starts', async () => {
    const sunday = Date.parse('2027-04-18T12:00:00Z');
    const week = weekOf('2027-04-19');
    expect(await test.db.select().from(hunts).where(eq(hunts.week, week))).toEqual([]);
    expect(await run('weekly-hunt', sunday)).toBe(1);
    const [row] = await test.db.select().from(hunts).where(eq(hunts.week, week));
    expect(row?.lines.length).toBeGreaterThan(0);
    expect(row?.lines.every((l) => l.id.startsWith(`${week}:`))).toBe(true);
  });
});

/** Every row of every table the jobs can touch, in a fixed order. */
async function snapshot(): Promise<string> {
  const { rows } = await test.client.query<{ tablename: string }>(
    "select tablename from pg_tables where schemaname = 'public' order by tablename",
  );
  const tables = rows.map((r) => r.tablename).filter((t) => !(CATALOGUE_TABLES as readonly string[]).includes(t));
  const dump: Record<string, string[]> = {};
  for (const table of tables) {
    const { rows: data } = await test.client.query(`select * from "${table}"`);
    dump[table] = data.map((d) => JSON.stringify(d)).sort();
  }
  return JSON.stringify({ dump, queued: [...queued.keys()].sort() });
}

describe('Property 12: Jobs are idempotent (Requirement 30.2)', () => {
  beforeAll(freshDemo, 120_000);

  it('leaves the Database, the Inbox_Items and the queued pushes as one run did when a job runs twice at an instant', async () => {
    const sweeps = Object.keys(SWEEPS) as (keyof typeof SWEEPS)[];
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...sweeps), fc.integer({ min: 0, max: 30 * DAY }), async (name, offset) => {
        const now = GRAPH.demoInstant + offset;
        await run(name, now);
        const once = await snapshot();
        published.length = 0;
        await run(name, now);
        expect(await snapshot()).toBe(once);
        expect(published).toEqual([]);
      }),
    );
  }, 600_000);
});
