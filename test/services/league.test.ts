import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { friendships, inboxItems, readers, settings, streaks, weeklyXp } from '../../src/db/schema';
import { closeWeek, weekEndAfter } from '../../src/rules/weekClose';
import { testApi, type TestApi } from '../support/api';
import { DEMO_NOW } from '../support/context';
import { openTestDb, truncateAll, type TestDb } from '../support/db';
import { friendshipRow, insertBook } from '../support/fixtures';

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
}, 60_000);

interface Row {
  rank: number;
  xp: number;
  you: boolean;
  friend: boolean;
  reader: { id: string };
}
interface View {
  rows: Row[];
  size: number;
  weekEndsAt: number;
  lastWeek?: { rank: number; size: number };
}

const league = async <T>(method: string, t = token) => {
  const res = await api.rpc<T>('league', method, [], { token: t });
  if (!res.body.ok) throw new Error(`${method}: ${JSON.stringify(res.body)}`);
  return res.body.value;
};
/** A page turn earns 2 XP a page (decision I46). */
const turn = (page: number, t = token) => api.rpc('reading', 'recordPageTurn', ['oz', page], { token: t });

/** Demo_Date (Tuesday 13 April 2027) is in the week ending Monday 19 April 2027, 00:00 UTC. */
const WEEK_END = Date.UTC(2027, 3, 19);

/** `n` more readers with this week's XP, highest first by the order given. */
async function others(xps: readonly number[]): Promise<string[]> {
  const ids: string[] = [];
  for (const [i, xp] of xps.entries()) {
    const id = await readerOf(await api.signUp(`r${i}@example.com`));
    await test.db.insert(weeklyXp).values({ reader: id, weekEnd: WEEK_END, xp, reachedAt: DEMO_NOW - 10_000 + i });
    ids.push(id);
  }
  return ids;
}

describe('the league week: one for every reader (UI review)', () => {
  it('ends on the next Monday at 00:00 UTC, whatever the reader’s zone', () => {
    expect(weekEndAfter(DEMO_NOW)).toBe(WEEK_END);
    expect(weekEndAfter(WEEK_END - 1)).toBe(WEEK_END);
    expect(weekEndAfter(WEEK_END)).toBe(WEEK_END + 7 * 86_400_000);
    expect(new Date(WEEK_END).getUTCDay()).toBe(1);
  });
});

describe('the global ranking (Requirements 14.2, 14.4; UI 27.1, 49.5)', () => {
  it('ranks every reader by this week’s XP, and a reader with none stands last, counted', async () => {
    await others([90, 30]);
    expect(await league('getStanding')).toEqual({ rank: 3, size: 3 });
    const view = await league<View>('getLeague');
    expect(view.rows.map((r) => [r.rank, r.xp, r.you])).toEqual([
      [1, 90, false],
      [2, 30, false],
      [3, 0, true],
    ]);
    expect(view.weekEndsAt).toBe(WEEK_END);

    // 20 pages earn 40 XP: second
    for (let p = 1; p <= 20; p++) await turn(p);
    expect(await league('getStanding')).toEqual({ rank: 2, size: 3 });
  });

  it('ranks equal XP by who got there first', async () => {
    const [first] = await others([40]);
    await test.db.insert(weeklyXp).values({ reader: me, weekEnd: WEEK_END, xp: 40, reachedAt: DEMO_NOW });
    const rows = (await league<View>('getLeague')).rows;
    expect(rows.map((r) => r.reader.id)).toEqual([first, me]);
  });

  it('sends the top ten, the readers two either side of the reader and friends, with true ranks', async () => {
    // 20 readers at 200, 190 … 10 XP; the reader at 15 XP is 20th of 21
    const ids = await others(Array.from({ length: 20 }, (_, i) => 200 - i * 10));
    await test.db.insert(weeklyXp).values({ reader: me, weekEnd: WEEK_END, xp: 15, reachedAt: DEMO_NOW });
    await test.db.insert(friendships).values(friendshipRow(me, ids[12] ?? '', DEMO_NOW));
    const view = await league<View>('getLeague');
    expect(view.size).toBe(21);
    expect(view.rows.map((r) => r.rank)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 13, 18, 19, 20, 21]);
    expect(view.rows.find((r) => r.rank === 13)?.friend).toBe(true);
    expect(view.rows.find((r) => r.you)?.rank).toBe(20);
  });

  it('keeps a hidden reader’s place but does not send their row, and leaves out a deleted reader', async () => {
    const [hidden, gone] = await others([90, 80]);
    await test.db.insert(settings).values({
      reader: hidden ?? '',
      privacy: { showPageToFriends: true, friendsSetCheckpoints: true, appearInLeague: false, showPaperShelf: true },
      notifications: { nudges: true, checkpoints: true, kudos: false, swaps: true },
    });
    await test.db
      .update(readers)
      .set({ deletedAt: DEMO_NOW })
      .where(eq(readers.id, gone ?? ''));
    await test.db.insert(weeklyXp).values({ reader: me, weekEnd: WEEK_END, xp: 10, reachedAt: DEMO_NOW });
    const view = await league<View>('getLeague');
    expect(view.rows.map((r) => [r.rank, r.you])).toEqual([[2, true]]);
    expect(view.size).toBe(2);
  });

  it('takes a bought Freeze’s 200 XP from the week too', async () => {
    await test.db.insert(weeklyXp).values({ reader: me, weekEnd: WEEK_END, xp: 250, reachedAt: DEMO_NOW });
    await test.db.insert(streaks).values({ reader: me, xpBalance: 250 });
    const res = await api.rpc('streak', 'buyFreeze', [], { token });
    expect(res.body.ok).toBe(true);
    expect((await league<View>('getLeague')).rows.find((r) => r.you)?.xp).toBe(50);
  });
});

describe('closing the week (Requirement 14.5, UI 49.6)', () => {
  it('records each ranked reader’s place, says so in the Inbox, and starts the week from nothing', async () => {
    await others([90]);
    for (let p = 1; p <= 10; p++) await turn(p);
    api.clock.set(WEEK_END + 60_000);
    const view = await league<View>('getLeague');
    expect(view.lastWeek).toEqual({ rank: 2, size: 2 });
    expect(view.weekEndsAt).toBe(WEEK_END + 7 * 86_400_000);
    expect(view.rows.map((r) => [r.rank, r.xp])).toEqual([[1, 0]]);
    const inbox = await test.db.select().from(inboxItems).where(eq(inboxItems.reader, me));
    expect(inbox.map((i) => i.message)).toContainEqual([
      { text: 'The week is over. You came ' },
      { text: '2nd', bold: true },
      { text: ' of 2 readers.' },
    ]);
    await league('dismissWeekResult');
    expect((await league<View>('getLeague')).lastWeek).toBeUndefined();
  });

  it('closes a week once, however many closers come', async () => {
    await others([90]);
    expect((await closeWeek(test.db, WEEK_END, WEEK_END)).members).toHaveLength(1);
    expect((await closeWeek(test.db, WEEK_END, WEEK_END)).members).toHaveLength(0);
  });
});
