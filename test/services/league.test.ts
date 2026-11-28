import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { cohortMembers, cohorts, friendships, inboxItems, readers, settings } from '../../src/db/schema';
import { balancedSizes, closeWeekBatch, moved, weekEndAfter } from '../../src/rules/weekClose';
import { testApi, type TestApi } from '../support/api';
import { DEMO_NOW, DEMO_ZONE } from '../support/context';
import { openTestDb, truncateAll, type TestDb } from '../support/db';
import { insertBook } from '../support/fixtures';

let test: TestDb;
let api: TestApi;
let token: string;
let me: string;

async function readerOf(t: string): Promise<string> {
  return (await api.auth.api.getSession({ headers: new Headers({ authorization: `Bearer ${t}` }) }))?.user.id ?? '';
}

beforeAll(async () => {
  test = await openTestDb();
  api = testApi(test);
});
afterAll(async () => {
  await test.close();
});
beforeEach(async () => {
  await truncateAll(test);
  await api.reset();
  token = await api.signUp('ada@example.com');
  me = await readerOf(token);
  await insertBook(test, 'oz', { pages: 200 });
});

const league = async <T>(method: string, t = token) => {
  const res = await api.rpc<T>('league', method, [], { token: t });
  if (!res.body.ok) throw new Error(`${method}: ${JSON.stringify(res.body)}`);
  return res.body.value;
};
const turn = (page: number, t = token) => api.rpc('reading', 'recordPageTurn', ['oz', page], { token: t });

/** Demo_Date's week end: Monday 19 April 2027, 09:00 in Addis Ababa. */
const WEEK_END = Date.UTC(2027, 3, 19, 6, 0);

describe('the league week (UI 49.6, 49.7)', () => {
  it('ends on the next Monday at 09:00 in the zone', () => {
    expect(weekEndAfter(DEMO_NOW, DEMO_ZONE)).toBe(WEEK_END);
    expect(weekEndAfter(Date.UTC(2027, 3, 19, 5, 0), DEMO_ZONE)).toBe(WEEK_END);
    expect(weekEndAfter(WEEK_END, DEMO_ZONE)).toBe(WEEK_END + 7 * 86_400_000);
    expect(weekEndAfter(DEMO_NOW, 'America/New_York')).toBe(Date.UTC(2027, 3, 19, 13, 0));
  });

  it('moves the top 10 up only with XP, and 26 and below down, within the ladder', () => {
    expect(moved('cloth', 1, 50)).toBe('leather');
    expect(moved('cloth', 10, 0)).toBe('cloth');
    expect(moved('cloth', 11, 900)).toBe('cloth');
    expect(moved('cloth', 26, 900)).toBe('paper');
    expect(moved('paper', 30, 0)).toBe('paper');
    expect(moved('gilt', 1, 900)).toBe('gilt');
  });

  it('balances cohorts to 30 where it can', () => {
    expect(balancedSizes(30)).toEqual([30]);
    expect(balancedSizes(31)).toEqual([16, 15]);
    expect(balancedSizes(65)).toEqual([22, 22, 21]);
    expect(balancedSizes(0)).toEqual([]);
  });
});

describe('LeagueRepo (Requirements 14.1, 14.2, 14.4)', () => {
  it('places a reader in a Paper cohort of their zone with the XP of their pages', async () => {
    expect(await league('getStanding')).toEqual({ league: 'paper', rank: 1, size: 1 });
    await turn(6);
    const view = await league<{ name: string; weekEndsAt: number; rows: { xp: number; you: boolean }[] }>('getLeague');
    expect(view).toMatchObject({ name: 'paper', weekEndsAt: WEEK_END, rows: [{ xp: 12, you: true }] });
    const [cohort] = await test.db.select().from(cohorts);
    expect(cohort?.zone).toBe(DEMO_ZONE);
  });

  it('ranks by weekly XP, equal XP in the order readers joined, friends marked', async () => {
    const bo = await api.signUp('bo@example.com');
    const cy = await api.signUp('cy@example.com');
    await turn(3);
    await turn(5, bo);
    await turn(3, cy);
    const [a, b] = [me, await readerOf(cy)].sort();
    await test.db.insert(friendships).values({ a: a ?? '', b: b ?? '', since: DEMO_NOW });
    const rows = (await league<{ rows: { rank: number; xp: number; you: boolean; friend: boolean }[] }>('getLeague')).rows;
    expect(rows.map((r) => [r.rank, r.xp, r.you, r.friend])).toEqual([
      [1, 10, false, false],
      [2, 6, true, false],
      [3, 6, false, true],
    ]);
    expect(await league('getStanding')).toEqual({ league: 'paper', rank: 2, size: 3 });
  });

  it('leaves a reader who turned "Appear in the league" off out of others’ lists', async () => {
    const bo = await api.signUp('bo@example.com');
    await turn(3);
    await turn(5, bo);
    await test.db.insert(settings).values({
      reader: await readerOf(bo),
      privacy: { showPageToFriends: true, friendsSetCheckpoints: true, appearInLeague: false, showPaperShelf: true },
      notifications: { nudges: true, checkpoints: true, kudos: false, swaps: true },
    });
    expect(await league('getStanding')).toEqual({ league: 'paper', rank: 1, size: 1 });
    expect((await league<{ rows: unknown[] }>('getLeague', bo)).rows).toHaveLength(2);
  });
});

describe('the week close (Requirements 14.3, 14.5)', () => {
  it('closes on the first read after the end: the move, the card, the Inbox line, XP from 0', async () => {
    await turn(4);
    api.clock.set(WEEK_END + 60_000);
    const view = await league<{ name: string; lastWeek: unknown; rows: { xp: number }[]; weekEndsAt: number }>('getLeague');
    expect(view).toMatchObject({
      name: 'cloth',
      lastWeek: { rank: 1, from: 'paper', to: 'cloth' },
      rows: [{ xp: 0 }],
      weekEndsAt: WEEK_END + 7 * 86_400_000,
    });
    const [line] = await test.db.select().from(inboxItems).where(eq(inboxItems.reader, me));
    expect(line).toMatchObject({
      kind: 'league_move',
      at: WEEK_END,
      message: [{ text: 'The week is over. You move up to ' }, { text: 'Cloth League', bold: true }, { text: '.' }],
    });
    await league('dismissWeekResult');
    expect((await league<{ lastWeek?: unknown }>('getLeague')).lastWeek).toBeUndefined();
  });

  it('re-forms the readers of a week into balanced cohorts, each reader in one', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 65; i += 1) {
      const id = `x-${String(i).padStart(2, '0')}`;
      ids.push(id);
      await test.db.insert(readers).values({
        id,
        name: id,
        nameLower: id,
        readerNo: 500 + i,
        memberSince: '2027-01-01',
        admitted: '2027-01-01',
        face: { kind: 'colour', colour: 'coal' },
        avatar: { kind: 'letter', letter: 'X' },
        timeZone: i % 2 === 0 ? DEMO_ZONE : 'Europe/London',
        createdAt: DEMO_NOW,
      });
    }
    await test.db.insert(cohorts).values([
      { id: 'c-a', league: 'cloth', zone: DEMO_ZONE, weekEndsAt: WEEK_END },
      { id: 'c-b', league: 'cloth', zone: DEMO_ZONE, weekEndsAt: WEEK_END },
      { id: 'c-c', league: 'cloth', zone: DEMO_ZONE, weekEndsAt: WEEK_END },
    ]);
    await test.db
      .insert(cohortMembers)
      .values(ids.map((reader, i) => ({ cohort: ['c-a', 'c-b', 'c-c'][i % 3] ?? 'c-a', reader, xp: 0, seat: i })));
    const report = await closeWeekBatch(test.db, WEEK_END);
    expect(report).toMatchObject({ closedCohorts: 3, readers: 65, formedCohorts: 3 });
    expect(report.members).toHaveLength(65);
    const members = await test.db.select().from(cohortMembers);
    expect(new Set(members.map((m) => m.reader)).size).toBe(65);
    const sizes = new Map<string, number>();
    for (const m of members) sizes.set(m.cohort, (sizes.get(m.cohort) ?? 0) + 1);
    expect([...sizes.values()].sort()).toEqual([21, 22, 22]);
    // a second close finds nothing left
    expect(await closeWeekBatch(test.db, WEEK_END)).toEqual({ closedCohorts: 0, readers: 0, formedCohorts: 0, members: [] });
  });
});
