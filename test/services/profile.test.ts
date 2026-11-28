import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  checkpointAnswers,
  checkpoints,
  cohortMembers,
  cohorts,
  friendships,
  pageLog,
  readers,
  savedWords,
  shelfEntries,
} from '../../src/db/schema';
import { testApi, type TestApi } from '../support/api';
import { DEMO_NOW } from '../support/context';
import { openTestDb, truncateAll, type TestDb } from '../support/db';
import { friendshipRow, insertBook } from '../support/fixtures';

let test: TestDb;
let api: TestApi;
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
});

async function readerOf(token: string): Promise<string> {
  const session = await api.auth.api.getSession({ headers: new Headers({ authorization: `Bearer ${token}` }) });
  if (session === null) throw new Error('no session');
  return session.user.id;
}

const MOSS = { kind: 'colour', colour: 'moss' } as const;

describe('ProfileRepo (Requirements 6.7, UI 22, 26.8, 61)', () => {
  it('checks names ignoring case, counting the reader’s own name as free, signed in or out', async () => {
    const ada = await api.signUp('ada@example.com');
    await api.rpc('profile', 'saveCard', [{ name: 'Corvid', face: MOSS }], { token: ada });
    const bo = await api.signUp('bo@example.com');

    expect((await api.rpc('profile', 'checkName', ['corVID'])).body).toEqual({ ok: true, value: { free: false } });
    expect((await api.rpc('profile', 'checkName', ['  corvid  '], { token: bo })).body).toEqual({ ok: true, value: { free: false } });
    expect((await api.rpc('profile', 'checkName', ['CORVID'], { token: ada })).body).toEqual({ ok: true, value: { free: true } });
    expect((await api.rpc('profile', 'checkName', ['Wren'], { token: bo })).body).toEqual({ ok: true, value: { free: true } });
    expect((await api.rpc('profile', 'checkName', ['ab'], { token: bo })).status).toBe(400);
  });

  it('saves the card, refuses a taken name with conflict, and records onboarding done at its end', async () => {
    const ada = await api.signUp('ada@example.com');
    const bo = await api.signUp('bo@example.com');
    expect(
      (await api.rpc('profile', 'saveCard', [{ name: ' Corvid ', face: { kind: 'colour', colour: 'brass' } }], { token: ada })).status,
    ).toBe(200);
    expect((await api.rpc('profile', 'saveCard', [{ name: 'CORVID', face: { kind: 'photo' } }], { token: bo })).status).toBe(409);

    const card = await api.rpc('profile', 'getCard', [], { token: ada });
    expect(card.body).toMatchObject({
      ok: true,
      value: { name: 'Corvid', face: { kind: 'colour', colour: 'brass' }, memberSince: '2027-04-13' },
    });
    expect(api.published).toContainEqual({ readers: [await readerOf(ada)], areas: ['profile'] });

    // the card is not the end of onboarding; the First_Book_Screen is (decision I22)
    const logIn = () => api.rpc('auth', 'logIn', ['ada@example.com', 'correct horse']);
    expect((await logIn()).body).toMatchObject({ value: { onboardingDone: false } });
    expect((await api.rpc('profile', 'finishOnboarding', [], { token: ada })).body).toEqual({ ok: true });
    // a second phone logs in to the same state (Requirement 6.7)
    expect((await logIn()).body).toEqual({ ok: true, value: { signedIn: true, onboardingDone: true, email: 'ada@example.com' } });
  });

  it('counts the profile from the Database', async () => {
    const ada = await api.signUp('ada@example.com');
    const me = await readerOf(ada);
    const friend = await readerOf(await api.signUp('bo@example.com'));
    await test.db.insert(friendships).values(friendshipRow(me, friend, DEMO_NOW));
    await insertBook(test, 'b-1');
    await insertBook(test, 'b-2');
    await test.db.insert(shelfEntries).values([
      { reader: me, bookId: 'b-1', shelf: 'finished', position: 0, addedAt: DEMO_NOW },
      { reader: me, bookId: 'b-2', shelf: 'reading', position: 0, addedAt: DEMO_NOW },
    ]);
    await test.db.insert(pageLog).values([
      { reader: me, day: '2027-04-12', bookId: 'b-1', pages: 30 },
      { reader: me, day: '2027-04-13', bookId: 'b-1', pages: 12 },
    ]);
    await test.db.insert(savedWords).values([
      {
        reader: me,
        word: 'lucid',
        bookId: 'b-1',
        page: 3,
        savedOn: '2027-04-01',
        due: '2027-04-13',
        rating: 'learning',
        ratedOn: '2027-04-10',
      },
      {
        reader: me,
        word: 'opaque',
        bookId: 'b-1',
        page: 4,
        savedOn: '2027-04-01',
        due: '2027-04-14',
        rating: 'learning',
        ratedOn: '2027-04-10',
      },
    ]);
    const res = await api.rpc('profile', 'getMyProfile', [], { token: ada });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      ok: true,
      value: {
        league: { league: 'paper', rank: 1, size: 1 },
        streak: 0,
        booksFinished: 1,
        pagesRead: 42,
        friends: 1,
        wordsDueToday: 1,
        checkpointsPassedPct: 0,
        suggestions: 0,
      },
    });
  });

  it('gives the share of met Checkpoints passed as a whole percent', async () => {
    const ada = await api.signUp('ada@example.com');
    const me = await readerOf(ada);
    await insertBook(test, 'b-1');
    const cp = (id: string, page: number) => ({
      id,
      bookId: 'b-1',
      page,
      question: 'Who?',
      answers: ['a', 'b', 'c'] as [string, string, string],
      rightIndex: 0 as const,
      explanation: 'Because.',
      answerPage: page,
      createdAt: DEMO_NOW,
    });
    await test.db.insert(checkpoints).values([cp('c-1', 10), cp('c-2', 20), cp('c-3', 30)]);
    await test.db.insert(checkpointAnswers).values([
      { checkpoint: 'c-1', reader: me, passedAt: DEMO_NOW },
      { checkpoint: 'c-2', reader: me, passedAt: DEMO_NOW },
      { checkpoint: 'c-3', reader: me, passedAt: null, misses: 2 },
    ]);
    expect((await api.rpc('profile', 'getMyProfile', [], { token: ada })).body).toMatchObject({ value: { checkpointsPassedPct: 67 } });
  });

  it('ranks the reader in their running cohort', async () => {
    const ada = await api.signUp('ada@example.com');
    const me = await readerOf(ada);
    const b = await readerOf(await api.signUp('b@example.com'));
    const c = await readerOf(await api.signUp('c@example.com'));
    await test.db.insert(cohorts).values({ id: 'co-1', league: 'cloth', zone: 'Africa/Addis_Ababa', weekEndsAt: DEMO_NOW + 86_400_000 });
    await test.db.insert(cohortMembers).values([
      { cohort: 'co-1', reader: me, xp: 40 },
      { cohort: 'co-1', reader: b, xp: 90 },
      { cohort: 'co-1', reader: c, xp: 10 },
    ]);
    expect((await api.rpc('profile', 'getMyProfile', [], { token: ada })).body).toMatchObject({
      value: { league: { league: 'cloth', rank: 2, size: 3 } },
    });
  });

  it('leaves a deleted friend out of the count', async () => {
    const ada = await api.signUp('ada@example.com');
    const me = await readerOf(ada);
    const bo = await readerOf(await api.signUp('bo@example.com'));
    await test.db.insert(friendships).values(friendshipRow(me, bo, DEMO_NOW));
    await test.db.update(readers).set({ deletedAt: DEMO_NOW }).where(eq(readers.id, bo));
    expect((await api.rpc('profile', 'getMyProfile', [], { token: ada })).body).toMatchObject({ value: { friends: 0 } });
  });

  it('needs a session for everything but the Name_Check', async () => {
    expect((await api.rpc('profile', 'getCard', [])).status).toBe(401);
    expect((await api.rpc('profile', 'saveCard', [{ name: 'Corvid', face: MOSS }])).status).toBe(401);
  });
});
