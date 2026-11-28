import type { StreakState } from '@core/domain';
import { addDays, toISODate } from '@core/engines/calendarDay';
import { autoFreeze, computeStreak } from '@core/engines/streak';

import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { activeMinutes, pageLog, readers, readingStates, shelfEntries, streakDays, streaks } from '../../src/db/schema';
import { readingService } from '../../src/services/reading';
import { closeReaderDay, streakService } from '../../src/services/streak';
import { localDay, toWall } from '../../src/services/zone';
import { DEMO_NOW, DEMO_ZONE, testContext } from '../support/context';
import { openTestDb, type TestDb } from '../support/db';
import { insertBook } from '../support/fixtures';

const ME = 'r-1';
let test: TestDb;

beforeAll(async () => {
  test = await openTestDb();
  await test.db.insert(readers).values({
    id: ME,
    name: 'Corvid',
    nameLower: 'corvid',
    readerNo: 1,
    memberSince: '2027-03-30',
    admitted: '2027-03-30',
    face: { kind: 'colour', colour: 'coal' },
    avatar: { kind: 'self' },
    timeZone: DEMO_ZONE,
    createdAt: DEMO_NOW,
  });
  await insertBook(test, 'oz', { pages: 120 });
});
afterAll(async () => {
  await test.close();
});

async function reset(): Promise<void> {
  for (const table of [pageLog, activeMinutes, readingStates, shelfEntries, streakDays, streaks]) await test.db.delete(table);
}

const ZONES = [
  'UTC',
  'Africa/Addis_Ababa',
  'America/New_York',
  'Asia/Kolkata',
  'Pacific/Chatham',
  'Pacific/Kiritimati',
  'America/St_Johns',
];

describe('Property 4: Page turns count once (Requirements 12.2, 12.3)', () => {
  it('logs the highest page reported minus the Furthest_Page before, whatever the order, repeats or duplicates', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 0, max: 60 }),
        fc.array(fc.array(fc.integer({ min: 1, max: 120 }), { minLength: 1, maxLength: 3 }), { minLength: 1, maxLength: 8 }),
        async (start, batches) => {
          await reset();
          if (start > 0) await test.db.insert(readingStates).values({ reader: ME, bookId: 'oz', furthestPage: start });
          // each call in its own transaction, as the dispatcher runs it
          const turn = (page: number) =>
            test.db.transaction((tx) => readingService(testContext(tx, { reader: ME })).recordPageTurn('oz', page));
          // each batch arrives at once, as duplicates from two phones or retries would
          for (const batch of batches) await Promise.all(batch.map((page) => turn(page)));
          const logged = async () => (await test.db.select({ pages: pageLog.pages }).from(pageLog)).reduce((n, r) => n + r.pages, 0);
          const highest = Math.max(...batches.flat());
          expect(await logged()).toBe(Math.max(0, highest - start));
          // repeating any call changes nothing
          await turn(batches[0]?.[0] ?? 1);
          expect(await logged()).toBe(Math.max(0, highest - start));
        },
      ),
    );
  }, 120_000);
});

describe('Property 5: Local days follow the reader’s zone (Requirements 8.3, 13.3)', () => {
  it('assigns the zone’s calendar date to any instant', () => {
    fc.assert(
      fc.property(fc.integer({ min: Date.UTC(2020, 0, 1), max: Date.UTC(2040, 0, 1) }), fc.constantFrom(...ZONES), (at, zone) => {
        expect(localDay(at, zone)).toBe(toISODate(toWall(at, zone)));
        const parts = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
        expect(localDay(at, zone)).toBe(parts);
      }),
    );
  });

  it('closes each reader’s day exactly once, after their local midnight and never before', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: Date.UTC(2027, 0, 1), max: Date.UTC(2027, 11, 1) }),
        fc.array(fc.integer({ min: 1, max: 9 * 3_600_000 }), { minLength: 1, maxLength: 20 }),
        fc.constantFrom(...ZONES),
        async (start, steps, zone) => {
          await reset();
          await test.db.insert(streaks).values({ reader: ME, closedThrough: addDays(localDay(start, zone), -1) });
          let t = start;
          const closed: string[] = [];
          for (const step of steps) {
            t += step;
            const result = await closeReaderDay(test.db, ME, t, zone);
            if (result.closedThrough !== null) {
              // a day closes only once it has ended where the reader is
              expect(result.closedThrough < localDay(t, zone)).toBe(true);
              expect(result.closedThrough).toBe(addDays(localDay(t, zone), -1));
              closed.push(result.closedThrough);
            } else {
              expect(addDays(localDay(t, zone), -1) <= (closed.at(-1) ?? addDays(localDay(start, zone), -1))).toBe(true);
            }
          }
          expect(new Set(closed).size).toBe(closed.length);
          expect([...closed].sort()).toEqual(closed);
        },
      ),
    );
  }, 120_000);
});

/** A history over the 20 days before the Demo_Date: each day lit, frozen or missed. */
const history = fc.record({
  days: fc.array(fc.constantFrom('lit', 'frozen', 'missed'), { minLength: 20, maxLength: 20 }),
  freezes: fc.integer({ min: 0, max: 2 }),
  longest: fc.integer({ min: 0, max: 30 }),
  xpBalance: fc.integer({ min: 0, max: 900 }),
});

async function store(h: { days: string[]; freezes: number; longest: number; xpBalance: number }): Promise<StreakState> {
  await reset();
  const today = '2027-04-13';
  const lit: string[] = [];
  const frozen: string[] = [];
  h.days.forEach((kind, i) => {
    const day = addDays(today, i - h.days.length);
    if (kind === 'lit') lit.push(day);
    if (kind === 'frozen') frozen.push(day);
  });
  // the Demo_Date's yesterday is the last day of the history; the day before it is closed
  await test.db
    .insert(streaks)
    .values({ reader: ME, freezes: h.freezes, longest: h.longest, xpBalance: h.xpBalance, closedThrough: addDays(today, -2) });
  const rows = [
    ...lit.map((day) => ({ reader: ME, day, kind: 'lit' as const })),
    ...frozen.map((day) => ({ reader: ME, day, kind: 'frozen' as const })),
  ];
  if (rows.length > 0) await test.db.insert(streakDays).values(rows);
  return { lit, frozen, freezes: h.freezes, longest: h.longest, xpBalance: h.xpBalance };
}

describe('Property 6: Streak parity with the engine (Requirements 13.1, 13.4)', () => {
  it('answers what the Streak_Engine computes from the same days in the reader’s zone', async () => {
    await fc.assert(
      fc.asyncProperty(history, async (h) => {
        const state = await store(h);
        const wall = toWall(DEMO_NOW, DEMO_ZONE);
        const got = await streakService(testContext(test.db, { reader: ME })).getStreak();
        expect(got).toEqual(computeStreak(autoFreeze(state, wall), wall));
      }),
    );
  }, 120_000);
});

describe('Property 7: Freezes never overdraw (Requirement 13.2)', () => {
  it('keeps 0 to 2 Freezes and a balance never below 0, falling 200 a purchase, spending only on an Open_Missed_Day', async () => {
    await fc.assert(
      fc.asyncProperty(history, fc.array(fc.constantFrom('buy', 'spend'), { minLength: 1, maxLength: 8 }), async (h, calls) => {
        await store(h);
        const streak = streakService(testContext(test.db, { reader: ME }));
        for (const call of calls) {
          const before = await streak.getStreak();
          const attempt = call === 'buy' ? streak.buyFreeze() : streak.spendFreeze();
          const ok = await attempt.then(
            () => true,
            () => false,
          );
          const after = await streak.getStreak();
          expect(after.freezes).toBeGreaterThanOrEqual(0);
          expect(after.freezes).toBeLessThanOrEqual(2);
          expect(after.xpBalance).toBeGreaterThanOrEqual(0);
          if (call === 'buy') {
            expect(ok).toBe(before.freezes < 2 && before.xpBalance >= 200);
            expect(after.xpBalance).toBe(ok ? before.xpBalance - 200 : before.xpBalance);
          } else {
            expect(ok).toBe(before.openMissedDay !== null && before.freezes > 0);
            if (ok) expect(after.openMissedDay).toBeNull();
          }
        }
      }),
    );
  }, 120_000);
});
