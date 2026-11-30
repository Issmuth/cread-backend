import { asc } from 'drizzle-orm';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { checkpointAnswers, checkpoints, leagueResults, rankingWeeks, readers, readingStates, weeklyXp } from '../../src/db/schema';
import { closeWeek, weekEndAfter } from '../../src/rules/weekClose';
import { checkpointService } from '../../src/services/checkpoint';
import { standingIn } from '../../src/db/queries/checkpoints';
import { vendoredBookTexts } from '../support/api';
import { DEMO_NOW, testContext } from '../support/context';
import { openTestDb, type TestDb } from '../support/db';
import { insertBook } from '../support/fixtures';

const READERS = 70;
const END = weekEndAfter(DEMO_NOW);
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

/** A week's XP for some of the readers, and the order they reached it in. */
const weekArb = fc.array(fc.nat(500), { minLength: 1, maxLength: READERS });

describe('Property 8: Week close ranks every reader with XP once, fairly (Requirements 14.3, 14.5; UI review)', () => {
  it('gives ranks 1 to n by XP then who got there first, leaves out readers with none, and closes once', async () => {
    await fc.assert(
      fc.asyncProperty(weekArb, async (xps) => {
        await test.db.delete(leagueResults);
        await test.db.delete(rankingWeeks);
        await test.db.delete(weeklyXp);
        const rows = xps.map((xp, i) => ({
          reader: `r-${String(i).padStart(2, '0')}`,
          weekEnd: END,
          xp,
          reachedAt: DEMO_NOW + ((i * 7) % xps.length),
        }));
        await test.db.insert(weeklyXp).values(rows);

        await closeWeek(test.db, END, END);
        const results = await test.db.select().from(leagueResults).orderBy(asc(leagueResults.rank));
        const ranked = rows
          .filter((r) => r.xp > 0)
          .sort((x, y) => y.xp - x.xp || x.reachedAt - y.reachedAt || x.reader.localeCompare(y.reader));
        expect(results.map((r) => r.reader)).toEqual(ranked.map((r) => r.reader));
        expect(results.map((r) => r.rank)).toEqual(ranked.map((_, i) => i + 1));
        expect(results.every((r) => r.size === ranked.length)).toBe(true);

        // a second closer changes nothing
        expect((await closeWeek(test.db, END, END)).members).toHaveLength(0);
        expect(await test.db.select().from(leagueResults).orderBy(asc(leagueResults.rank))).toEqual(results);
      }),
      { numRuns: 25 },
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
