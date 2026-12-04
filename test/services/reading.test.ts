import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import type { BundledBook } from '@core/domain';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { activeMinutes, friendships, pageLog, raceReaders, races, readingStates, settings, streakDays } from '../../src/db/schema';
import { memoryObjectStore } from '../../src/storage/objectStore';
import { publishBook } from '../../tools/ingest/publish';
import { testApi, type TestApi } from '../support/api';
import { DEMO_NOW } from '../support/context';
import { openTestDb, truncateAll, type TestDb } from '../support/db';
import { friendshipRow, insertBook } from '../support/fixtures';

let test: TestDb;
let api: TestApi;
let token: string;
let me: string;

const CRIME = JSON.parse(readFileSync(resolve(process.cwd(), 'vendor/cread/src/books/generated/crime.json'), 'utf8')) as BundledBook;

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
  await insertBook(test, 'oz', { pages: 100 });
}, 60_000);

async function readerOf(t: string): Promise<string> {
  return (await api.auth.api.getSession({ headers: new Headers({ authorization: `Bearer ${t}` }) }))?.user.id ?? '';
}

const call = async <T>(method: string, args: unknown[], options: { token?: string; headers?: Record<string, string> } = {}) => {
  const res = await api.rpc<T>('reading', method, args, { token: options.token ?? token, headers: options.headers ?? {} });
  if (!res.body.ok) throw new Error(`${method}: ${JSON.stringify(res.body)}`);
  return res.body.value;
};

const pages = async (reader = me) =>
  (await test.db.select().from(pageLog).where(eq(pageLog.reader, reader))).map((r) => [r.day, r.bookId, r.pages]);

async function publishCrime(): Promise<void> {
  await publishBook(
    { db: test.db, store: memoryObjectStore(), cdnBase: 'https://cdn.test', now: () => DEMO_NOW },
    {
      meta: {
        id: 'crime',
        title: 'Crime and Punishment',
        author: 'Fyodor Dostoevsky',
        surname: 'Dostoevsky',
        spineTitle: 'Crime and Punishment',
        year: 1866,
        pages: 430,
        readMinutes: 645,
        description: '',
        spineHeight: 144,
        cloth: '#b56a46',
        titleColour: '#f5eedc',
      },
      text: CRIME,
      cover: Buffer.from('c'),
    },
  );
}

describe('page turns (Requirements 12.2, 12.3)', () => {
  it('raises the Furthest_Page and logs the new pages, with the Reading_Pace in minutes', async () => {
    expect(await call('recordPageTurn', ['oz', 3])).toMatchObject({ bookId: 'oz', furthestPage: 3, lastTurnAt: DEMO_NOW });
    expect(await pages()).toEqual([['2027-04-13', 'oz', 3]]);
    const [minutes] = await test.db.select().from(activeMinutes).where(eq(activeMinutes.reader, me));
    expect(minutes?.minutes).toBe(4.5);
  });

  it('counts a page at or below the Furthest_Page, and a repeated turn, as nothing', async () => {
    await call('recordPageTurn', ['oz', 5]);
    await call('recordPageTurn', ['oz', 5]);
    await call('recordPageTurn', ['oz', 2]);
    expect(await pages()).toEqual([['2027-04-13', 'oz', 5]]);
    expect((await call<{ furthestPage: number }>('getState', ['oz'])).furthestPage).toBe(5);
  });

  it('refuses a page outside the book, and an unknown book', async () => {
    expect((await api.rpc('reading', 'recordPageTurn', ['oz', 101], { token })).status).toBe(400);
    expect((await api.rpc('reading', 'recordPageTurn', ['nope', 1], { token })).status).toBe(404);
  });

  it('counts a turn kept offline on the day it was read, within the last 7 days (UI review)', async () => {
    const day = 86_400_000;
    // read offline last night, sent this morning: yesterday gets the pages and is lit
    const after = await call<{ lastTurnAt: number }>('recordPageTurn', ['oz', 20, DEMO_NOW - day], { headers: { 'x-daily-goal': '10' } });
    expect(after.lastTurnAt).toBe(DEMO_NOW - day);
    // a time in the future counts now; one older than 7 days counts 7 days back
    await call('recordPageTurn', ['oz', 21, DEMO_NOW + day]);
    await call('recordPageTurn', ['oz', 22, DEMO_NOW - 30 * day]);
    await call('recordPageTurn', ['oz', 23]);
    expect(await pages()).toEqual(
      expect.arrayContaining([
        ['2027-04-12', 'oz', 20],
        ['2027-04-13', 'oz', 2],
        ['2027-04-06', 'oz', 1],
      ]),
    );
    const lit = await test.db.select({ day: streakDays.day }).from(streakDays).where(eq(streakDays.reader, me));
    expect(lit.map((d) => d.day)).toEqual(['2027-04-12']);
  });

  it('logs pages on the reader’s Local_Day (Requirement 8.3)', async () => {
    // 22:30 UTC on 13 April is 01:30 on 14 April in Addis Ababa
    api.clock.set(Date.UTC(2027, 3, 13, 22, 30));
    await call('recordPageTurn', ['oz', 2]);
    await call('recordPageTurn', ['oz', 4], { headers: { 'x-time-zone': 'America/New_York' } });
    expect(await pages()).toEqual([
      ['2027-04-14', 'oz', 2],
      ['2027-04-13', 'oz', 2],
    ]);
  });

  it('lights the day once its pages reach the daily goal (UI 28.1)', async () => {
    await call('recordPageTurn', ['oz', 4], { headers: { 'x-daily-goal': '5' } });
    expect(await test.db.select().from(streakDays).where(eq(streakDays.reader, me))).toEqual([]);
    await call('recordPageTurn', ['oz', 5], { headers: { 'x-daily-goal': '5' } });
    expect(await test.db.select({ day: streakDays.day, kind: streakDays.kind }).from(streakDays).where(eq(streakDays.reader, me))).toEqual([
      { day: '2027-04-13', kind: 'lit' },
    ]);
  });

  it('moves the book to the front of Reading', async () => {
    await insertBook(test, 'emma');
    await api.rpc('shelf', 'addToReading', ['oz'], { token });
    await api.rpc('shelf', 'addToReading', ['emma'], { token });
    await call('recordPageTurn', ['oz', 1]);
    const library = await api.rpc<{ reading: string[] }>('shelf', 'getLibrary', ['day'], { token });
    expect(library.body.ok && library.body.value.reading).toEqual(['oz', 'emma']);
  });
});

describe('the reader’s place and day (Requirements 12.1, 12.4)', () => {
  it('saves the position and lists the states', async () => {
    await call('savePosition', ['oz', 1234]);
    expect(await call('listStates', [])).toEqual([{ bookId: 'oz', furthestPage: 0, positionOffset: 1234, lastTurnAt: expect.any(Number) }]);
    expect((await api.rpc('reading', 'savePosition', ['oz', -1], { token })).status).toBe(400);
  });

  it('sums today in the summary, with the book read last', async () => {
    await api.rpc('shelf', 'addToReading', ['oz'], { token });
    await call('recordPageTurn', ['oz', 8]);
    expect(await call('todaySummary', [])).toEqual({
      date: '2027-04-13',
      pagesRead: 8,
      currentBookId: 'oz',
      activeMinutes: 12,
      // 2 XP a page (decision I46)
      xpEarned: 16,
      readingPace: 1.5,
    });
  });

  it('makes a book on Reading the current book once it is opened, before a page counts (user, 4 Dec)', async () => {
    await api.rpc('shelf', 'addToReading', ['oz'], { token });
    expect((await call<{ currentBookId: string | null }>('todaySummary', [])).currentBookId).toBeNull();
    await call('savePosition', ['oz', 0]);
    const today = await call<{ currentBookId: string | null; pagesRead: number }>('todaySummary', []);
    expect(today.currentBookId).toBe('oz');
    expect(today.pagesRead).toBe(0);
  });

  it('serves today’s part from where the day began, the daily goal long', async () => {
    expect(await call('dailyPart', ['oz'])).toBeNull();
    await call('setDailyParts', ['oz', true]);
    await test.db
      .update(readingStates)
      .set({ furthestPage: 30 })
      .where(and(eq(readingStates.reader, me), eq(readingStates.bookId, 'oz')));
    await call('recordPageTurn', ['oz', 33]);
    expect(await call('dailyPart', ['oz'], { headers: { 'x-daily-goal': '10' } })).toEqual({
      bookId: 'oz',
      from: 31,
      to: 40,
      read: 3,
      done: false,
    });
  });

  it('shows friends’ pages in the book, unless a friend turned that off (UI 40.2, 63.2)', async () => {
    const bo = await readerOf(await api.signUp('bo@example.com'));
    const cy = await readerOf(await api.signUp('cy@example.com'));
    await test.db.insert(readingStates).values([
      { reader: bo, bookId: 'oz', furthestPage: 40 },
      { reader: cy, bookId: 'oz', furthestPage: 70 },
    ]);
    await test.db.insert(friendships).values([friendshipRow(me, bo, DEMO_NOW), friendshipRow(me, cy, DEMO_NOW)]);
    await test.db.insert(settings).values({
      reader: cy,
      privacy: { showPageToFriends: false, friendsSetCheckpoints: true, appearInLeague: true, showPaperShelf: true },
      notifications: { nudges: true, checkpoints: true, kudos: false, swaps: true },
    });
    expect((await call<{ reader: { id: string }; page: number }[]>('friendsInBook', ['oz'])).map((p) => [p.reader.id, p.page])).toEqual([
      [bo, 40],
    ]);
  });
});

describe('chapter done and finished (UI 45.1, 45.6, 45.7)', () => {
  it('sums the chapter with its Checkpoints, the quests done and the reader ahead in the race', async () => {
    await publishCrime();
    const bo = await readerOf(await api.signUp('bo@example.com'));
    await test.db.insert(races).values({
      id: 'r-1',
      bookId: 'crime',
      startedBy: me,
      length: 'twoWeeks',
      rules: { evenStart: false, ghostPace: false },
      state: 'running',
      createdAt: DEMO_NOW,
    });
    await test.db.insert(raceReaders).values([
      { race: 'r-1', reader: me, joined: true },
      { race: 'r-1', reader: bo, joined: true },
    ]);
    await test.db.insert(readingStates).values({ reader: bo, bookId: 'crime', furthestPage: 19 });
    await call('recordPageTurn', ['crime', 10]);
    const done = await call<Record<string, unknown>>('chapterDone', ['crime', 1], { headers: { 'x-daily-goal': '10' } });
    expect(done).toMatchObject({ bookId: 'crime', chapter: 1, pagesToday: 10, checkpointsPassed: 0, questsDone: ['readGoal'] });
    expect(done.race).toMatchObject({ ahead: { id: bo }, behind: 9, behindBefore: 19 });
    expect((await api.rpc('reading', 'chapterDone', ['crime', 999], { token })).status).toBe(404);
    expect((await api.rpc('reading', 'chapterDone', ['oz', 1], { token })).status).toBe(404);
  });

  it('gives a book borrowed and finished on one day one day (Requirement 12.4)', async () => {
    await api.rpc('shelf', 'addToReading', ['oz'], { token });
    await call('recordPageTurn', ['oz', 100]);
    await api.rpc('shelf', 'markFinished', ['oz'], { token });
    expect(await call('finishedSummary', ['oz'])).toEqual({
      bookId: 'oz',
      borrowedOn: '2027-04-13',
      finishedOn: '2027-04-13',
      pages: 100,
      days: 1,
      checkpointsPassed: 0,
      checkpoints: 0,
      lastPageNoteLeft: false,
    });
  });

  it('refuses the summary of a book not finished', async () => {
    expect((await api.rpc('reading', 'finishedSummary', ['oz'], { token })).status).toBe(404);
  });
});
