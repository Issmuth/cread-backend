import { LEAGUE_LADDER, type LeagueName } from '@core/domain';
import { asc, eq } from 'drizzle-orm';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { checkpointAnswers, checkpoints, cohortMembers, cohorts, leagueResults, readers, readingStates } from '../../src/db/schema';
import { closeWeekBatch, COHORT_SIZE } from '../../src/rules/weekClose';
import { checkpointService } from '../../src/services/checkpoint';
import { standingIn } from '../../src/db/queries/checkpoints';
import { vendoredBookTexts } from '../support/api';
import { DEMO_NOW, testContext } from '../support/context';
import { openTestDb, type TestDb } from '../support/db';
import { insertBook } from '../support/fixtures';

const READERS = 70;
const END = DEMO_NOW + 86_400_000;
let test: TestDb;

beforeAll(async () => {
  test = await openTestDb();
  await test.db.insert(readers).values(
    Array.from({ length: READERS }, (_, i) => {
      const id = `r-${String(i).padStart(2, '0')}`;
      return {
        id,
        name: id,
        nameLower: id,
        readerNo: 100 + i,
        memberSince: '2027-01-01',
        admitted: '2027-01-01',
        face: { kind: 'colour' as const, colour: 'coal' as const },
        avatar: { kind: 'letter' as const, letter: 'R' },
        timeZone: ['Africa/Addis_Ababa', 'Europe/London', 'Asia/Tokyo'][i % 3] ?? 'UTC',
        createdAt: DEMO_NOW,
      };
    }),
  );
  await insertBook(test, 'b', { pages: 60 });
});
afterAll(async () => {
  await test.close();
});

/** Cohorts closing at one instant: each with a league and members' XP. */
const weekArb = fc.array(
  fc.record({ league: fc.constantFrom<LeagueName>(...LEAGUE_LADDER), xp: fc.array(fc.nat(500), { minLength: 1, maxLength: COHORT_SIZE }) }),
  { minLength: 1, maxLength: 3 },
);

describe('Property 8: Week close keeps cohorts whole and fair (Requirements 14.3, 14.5)', () => {
  it('leaves each reader in one cohort of at most 30, moves by the rule, keeps the ladder, zeroes XP, and closes once', async () => {
    await fc.assert(
      fc.asyncProperty(weekArb, async (week) => {
        await test.db.delete(cohortMembers);
        await test.db.delete(cohorts);
        await test.db.delete(leagueResults);
        let next = 0;
        const before = new Map<string, { league: LeagueName; xp: number; rank: number }>();
        for (const [c, cohort] of week.entries()) {
          const members = cohort.xp.slice(0, READERS - next).map((xp) => ({ reader: `r-${String(next++).padStart(2, '0')}`, xp }));
          if (members.length === 0) continue;
          await test.db.insert(cohorts).values({ id: `c-${c}`, league: cohort.league, zone: 'Africa/Addis_Ababa', weekEndsAt: END });
          await test.db.insert(cohortMembers).values(members.map((m, seat) => ({ cohort: `c-${c}`, reader: m.reader, xp: m.xp, seat })));
          // ranks by XP, ties in seat order
          [...members]
            .map((m, seat) => ({ ...m, seat }))
            .sort((a, b) => b.xp - a.xp || a.seat - b.seat)
            .forEach((m, i) => before.set(m.reader, { league: cohort.league, xp: m.xp, rank: i + 1 }));
        }
        await closeWeekBatch(test.db, END);

        const members = await test.db
          .select({ reader: cohortMembers.reader, cohort: cohortMembers.cohort, xp: cohortMembers.xp, league: cohorts.league })
          .from(cohortMembers)
          .innerJoin(cohorts, eq(cohorts.id, cohortMembers.cohort));
        expect(new Set(members.map((m) => m.reader)).size).toBe(before.size);
        expect(members).toHaveLength(before.size);
        const sizes = new Map<string, number>();
        for (const m of members) sizes.set(m.cohort, (sizes.get(m.cohort) ?? 0) + 1);
        for (const size of sizes.values()) expect(size).toBeLessThanOrEqual(COHORT_SIZE);
        for (const m of members) {
          const was = before.get(m.reader);
          if (was === undefined) throw new Error('a reader appeared');
          expect(m.xp).toBe(0);
          expect(LEAGUE_LADDER).toContain(m.league);
          const step = LEAGUE_LADDER.indexOf(m.league) - LEAGUE_LADDER.indexOf(was.league);
          if (step > 0) expect(was.rank <= 10 && was.xp > 0).toBe(true);
          if (step < 0) expect(was.rank >= 26).toBe(true);
          expect(Math.abs(step)).toBeLessThanOrEqual(1);
        }
        // closing the same week again changes nothing
        const snapshot = await test.db.select().from(cohortMembers).orderBy(asc(cohortMembers.reader));
        await closeWeekBatch(test.db, END);
        expect(await test.db.select().from(cohortMembers).orderBy(asc(cohortMembers.reader))).toEqual(snapshot);
      }),
    );
  }, 300_000);
});

describe('Property 9: No answer before passing (Requirements 15.1, 15.2)', () => {
  it('never sends a Checkpoint’s answer before a pass, and never lets a Race_Position pass the first unpassed Checkpoint', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(fc.integer({ min: 1, max: 60 }), { minLength: 1, maxLength: 6 }),
        fc.array(fc.boolean(), { minLength: 6, maxLength: 6 }),
        fc.integer({ min: 0, max: 60 }),
        fc.constantFrom<0 | 1 | 2>(0, 1, 2),
        async (pages, passed, furthest, right) => {
          await test.db.delete(checkpointAnswers);
          await test.db.delete(checkpoints);
          await test.db.delete(readingStates);
          await test.db.insert(readingStates).values({ reader: 'r-00', bookId: 'b', furthestPage: furthest });
          const ids = pages.map((page, i) => `b:auto:${i}`);
          await test.db.insert(checkpoints).values(
            pages.map((page, i) => ({
              id: ids[i] ?? '',
              bookId: 'b',
              page,
              automatic: true,
              question: 'Q?',
              answers: ['a', 'b', 'c'] as [string, string, string],
              rightIndex: right,
              explanation: 'Because.',
              answerPage: page,
              createdAt: 0,
            })),
          );
          const passedIds = ids.filter((_, i) => passed[i]);
          if (passedIds.length > 0)
            await test.db.insert(checkpointAnswers).values(passedIds.map((checkpoint) => ({ checkpoint, reader: 'r-00', passedAt: 1 })));

          const service = checkpointService({ texts: vendoredBookTexts })(testContext(test.db, { reader: 'r-00' }));
          for (const { checkpoint, passed: isPassed } of await service.forBook('b')) {
            if (!isPassed) expect(checkpoint).toMatchObject({ rightIndex: 0, explanation: '', answerPage: 0 });
            const got = await service.get(checkpoint.id);
            if (!isPassed) expect(JSON.stringify(got)).not.toContain('Because.');
          }
          const gate = await standingIn(test.db, 'r-00', 'b');
          const firstUnpassed = pages
            .map((page, i) => ({ page, passed: passed[i] === true }))
            .filter((c) => !c.passed && c.page <= furthest)
            .sort((a, b) => a.page - b.page)[0];
          if (firstUnpassed !== undefined) expect(gate.racePosition).toBeLessThanOrEqual(firstUnpassed.page);
          expect(gate.racePosition).toBeLessThanOrEqual(furthest);
        },
      ),
    );
  }, 300_000);
});
