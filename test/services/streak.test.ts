import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { cohortMembers, cohorts, pageLog, streakDays, streaks } from '../../src/db/schema';
import { closeReaderDay } from '../../src/services/streak';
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
});

async function seed(reader: string, lit: string[], frozen: string[] = [], numbers: Partial<typeof streaks.$inferInsert> = {}) {
  await test.db.insert(streaks).values({ reader, ...numbers });
  const days = [
    ...lit.map((day) => ({ reader, day, kind: 'lit' as const })),
    ...frozen.map((day) => ({ reader, day, kind: 'frozen' as const })),
  ];
  if (days.length > 0) await test.db.insert(streakDays).values(days);
}

const call = async <T>(method: string, args: unknown[] = [], t = token) => {
  const res = await api.rpc<T>('streak', method, args, { token: t });
  if (!res.body.ok) throw new Error(`${method}: ${JSON.stringify(res.body)}`);
  return res.body.value;
};

const days = async () =>
  (await test.db.select({ day: streakDays.day, kind: streakDays.kind }).from(streakDays).where(eq(streakDays.reader, me)))
    .map((d) => `${d.day}:${d.kind}`)
    .sort();

describe('StreakRepo (Requirements 13.1, 13.2, 13.4)', () => {
  it('computes the streak from the stored days with the Streak_Engine', async () => {
    await seed(me, ['2027-04-08', '2027-04-09', '2027-04-11', '2027-04-12'], ['2027-04-10'], { freezes: 1, longest: 9, xpBalance: 40 });
    expect(await call('getStreak')).toMatchObject({
      today: '2027-04-13',
      current: 5,
      longest: 9,
      freezes: 1,
      xpBalance: 40,
      litToday: false,
      openMissedDay: null,
    });
  });

  it('refuses a Freeze with no Open_Missed_Day (invalid_input) and with none in store (limit_reached)', async () => {
    await seed(me, ['2027-04-12'], [], { freezes: 0 });
    expect((await api.rpc('streak', 'spendFreeze', [], { token })).body).toMatchObject({ error: { code: 'invalid_input' } });
    await truncateAll(test);
    token = await api.signUp('bo@example.com');
    me = await readerOf(token);
    await seed(me, ['2027-04-10', '2027-04-11'], [], { freezes: 0 });
    expect((await api.rpc('streak', 'spendFreeze', [], { token })).body).toMatchObject({ error: { code: 'limit_reached' } });
  });

  it('sells a Freeze for 200 XP from the balance and the week’s league XP', async () => {
    await seed(me, [], [], { freezes: 0, xpBalance: 250 });
    await test.db.insert(cohorts).values({ id: 'co-1', league: 'cloth', zone: DEMO_ZONE, weekEndsAt: DEMO_NOW + 86_400_000 });
    await test.db.insert(cohortMembers).values({ cohort: 'co-1', reader: me, xp: 150 });
    expect(await call('buyFreeze')).toEqual({ freezes: 1, xpBalance: 50 });
    expect((await test.db.select({ xp: cohortMembers.xp }).from(cohortMembers))[0]?.xp).toBe(0);
    expect((await api.rpc('streak', 'buyFreeze', [], { token })).body).toMatchObject({
      error: { code: 'limit_reached', message: 'The XP_Balance is below 200' },
    });
  });

  it('refuses a purchase while 2 Freezes are in store', async () => {
    await seed(me, [], [], { freezes: 2, xpBalance: 900 });
    expect((await api.rpc('streak', 'buyFreeze', [], { token })).body).toMatchObject({
      error: { code: 'limit_reached', message: 'The store is full' },
    });
  });

  it('gives the Friend_Streak from both readers’ days, and refuses an unknown reader', async () => {
    const bo = await readerOf(await api.signUp('bo@example.com'));
    await seed(me, ['2027-04-10', '2027-04-11', '2027-04-12']);
    await seed(bo, ['2027-04-11', '2027-04-12']);
    expect(await call('friendStreak', [bo])).toBe(2);
    expect((await api.rpc('streak', 'friendStreak', ['nobody'], { token })).status).toBe(404);
  });
});

describe('closing the reader’s day (Requirement 13.3)', () => {
  it('covers yesterday’s miss with a stored Freeze, once, on the first call of the day', async () => {
    await seed(me, ['2027-04-10', '2027-04-11'], [], { freezes: 1 });
    expect(await call('getStreak')).toMatchObject({ current: 3, freezes: 0, openMissedDay: null });
    expect(await days()).toEqual(['2027-04-10:lit', '2027-04-11:lit', '2027-04-12:frozen']);
    expect(await call('getStreak')).toMatchObject({ freezes: 0 });
  });

  it('leaves the miss open when no Freeze is in store, for the Lapsed_Screen', async () => {
    await seed(me, ['2027-04-10', '2027-04-11'], [], { freezes: 0 });
    expect(await call('getStreak')).toMatchObject({ openMissedDay: '2027-04-12' });
  });

  it('is idempotent per Local_Day, and follows the reader’s zone', async () => {
    await seed(me, ['2027-04-11'], [], { freezes: 2 });
    // 23:00 UTC on 12 April is already 13 April in Addis Ababa
    const late = Date.UTC(2027, 3, 12, 23, 0);
    expect(await closeReaderDay(test.db, me, late, DEMO_ZONE)).toEqual({ closedThrough: '2027-04-12', autoFrozen: true });
    expect(await closeReaderDay(test.db, me, late + 3_600_000, DEMO_ZONE)).toEqual({ closedThrough: null, autoFrozen: false });
    expect(await days()).toEqual(['2027-04-11:lit', '2027-04-12:frozen']);
    // in UTC the same instant is still 12 April: nothing more to close
    expect(await closeReaderDay(test.db, me, late, 'UTC')).toEqual({ closedThrough: null, autoFrozen: false });
  });
});

describe('lighting today with the goal of the call (Requirements 13.1, 28.1)', () => {
  beforeEach(async () => {
    await insertBook(test, 'oz', { pages: 100 });
  });
  const goal = (n: number) => ({ token, headers: { 'x-daily-goal': String(n) } });
  const streakWith = async (n: number) => {
    const res = await api.rpc<{ litToday: boolean; current: number }>('streak', 'getStreak', [], goal(n));
    if (!res.body.ok) throw new Error(JSON.stringify(res.body));
    return res.body.value;
  };
  const turn = (page: number, n: number) => api.rpc('reading', 'recordPageTurn', ['oz', page], goal(n));

  it('lights a day of enough pages once the goal is lowered to them, without another page turn', async () => {
    for (let p = 1; p <= 16; p++) await turn(p, 20);
    expect(await streakWith(20)).toMatchObject({ litToday: false, current: 0 });
    expect(await streakWith(10)).toMatchObject({ litToday: true, current: 1 });
    expect(await days()).toEqual(['2027-04-13:lit']);
    // a raised goal never unlights it
    expect(await streakWith(40)).toMatchObject({ litToday: true, current: 1 });
  });

  it('shows the lit day on the profile too', async () => {
    await test.db.insert(pageLog).values({ reader: me, day: '2027-04-13', bookId: 'oz', pages: 12 });
    const res = await api.rpc<{ streak: number }>('profile', 'getMyProfile', [], goal(10));
    expect(res.body.ok && res.body.value.streak).toBe(1);
  });

  it('leaves a day below the goal unlit', async () => {
    await test.db.insert(pageLog).values({ reader: me, day: '2027-04-13', bookId: 'oz', pages: 9 });
    expect(await streakWith(10)).toMatchObject({ litToday: false, current: 0 });
    expect(await days()).toEqual([]);
  });
});
