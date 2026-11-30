import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  clubMembers,
  clubs,
  friendships,
  inboxItems,
  moderationQueue,
  readers,
  readingStates,
  shelfEntries,
  streakDays,
  weeklyXp,
} from '../../src/db/schema';
import { weekEndAfter } from '../../src/rules/weekClose';
import { testApi, TEST_BASE, type TestApi } from '../support/api';
import { DEMO_NOW } from '../support/context';
import { openTestDb, truncateAll, type TestDb } from '../support/db';
import { friendshipRow, insertBook } from '../support/fixtures';

let test: TestDb;
let api: TestApi;
const t: Record<string, string> = {};
const id: Record<string, string> = {};

const readerOf = async (token: string) =>
  (await api.auth.api.getSession({ headers: new Headers({ authorization: `Bearer ${token}` }) }))?.user.id ?? '';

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
  for (const name of ['ada', 'bo', 'cy', 'di']) {
    t[name] = await api.signUp(`${name}@example.com`);
    id[name] = await readerOf(t[name] ?? '');
    await test.db
      .update(readers)
      .set({ name: name.toUpperCase() + '_reads', nameLower: `${name}_reads` })
      .where(eq(readers.id, id[name] ?? ''));
  }
});

const ok = async <T>(who: string, method: string, args: unknown[] = []): Promise<T> => {
  const res = await api.rpc<T>('friend', method, args, { token: t[who] });
  if (!res.body.ok) throw new Error(`friend.${method}: ${JSON.stringify(res.body)}`);
  return res.body.value;
};
const status = async (who: string, method: string, args: unknown[] = []) =>
  (await api.rpc('friend', method, args, { token: t[who] })).status;
const friendsOf = async (who: string) => (await ok<{ reader: { id: string } }[]>(who, 'list')).map((f) => f.reader.id);

describe('friend requests (UI 61.4, 61.5, 30.9)', () => {
  it('sends a request as an Inbox_Item, accepts it once, and makes the two friends', async () => {
    await test.db
      .insert(friendships)
      .values([friendshipRow(id.ada ?? '', id.cy ?? '', DEMO_NOW), friendshipRow(id.bo ?? '', id.cy ?? '', DEMO_NOW)]);
    await ok('bo', 'sendRequest', [id.ada]);
    const [item] = await test.db
      .select()
      .from(inboxItems)
      .where(eq(inboxItems.reader, id.ada ?? ''));
    expect(item).toMatchObject({ kind: 'friend_request', message: [{ text: 'BO_reads', bold: true }, { text: ' wants to be friends.' }] });
    const [request] = await ok<{ id: string; from: { id: string }; friendOf?: { id: string } }[]>('ada', 'requests');
    expect(request).toMatchObject({ from: { id: id.bo }, friendOf: { id: id.cy } });
    expect(await ok('ada', 'answerRequest', [request?.id, true])).toMatchObject({ answer: 'accepted' });
    expect(await friendsOf('ada')).toContain(id.bo);
    expect(await friendsOf('bo')).toContain(id.ada);
    expect(await status('ada', 'answerRequest', [request?.id, false])).toBe(409);
    const [answered] = await test.db
      .select({ action: inboxItems.action })
      .from(inboxItems)
      .where(eq(inboxItems.reader, id.ada ?? ''));
    expect(answered?.action).toMatchObject({ answer: 'accepted' });
  });

  it('befriends at once when asking back, and refuses the reader themself or an unknown one', async () => {
    await ok('bo', 'sendRequest', [id.ada]);
    await ok('ada', 'sendRequest', [id.bo]);
    expect(await friendsOf('ada')).toEqual([id.bo]);
    expect(await status('ada', 'sendRequest', [id.ada])).toBe(400);
    expect(await status('ada', 'sendRequest', ['nobody'])).toBe(404);
  });
});

describe('friends and profiles (UI 55.1, 61.1)', () => {
  it('gives each friend’s streak and latest open book', async () => {
    await test.db.insert(friendships).values(friendshipRow(id.ada ?? '', id.bo ?? '', DEMO_NOW));
    await test.db
      .insert(streakDays)
      .values(['2027-04-11', '2027-04-12'].map((day) => ({ reader: id.bo ?? '', day, kind: 'lit' as const })));
    for (const b of ['crime', 'emma', 'oz']) await insertBook(test, b);
    await test.db.insert(readingStates).values([
      { reader: id.bo ?? '', bookId: 'crime', furthestPage: 30, lastTurnAt: DEMO_NOW - 9000 },
      { reader: id.bo ?? '', bookId: 'emma', furthestPage: 5, lastTurnAt: DEMO_NOW - 1000 },
      { reader: id.bo ?? '', bookId: 'oz', furthestPage: 200, finishedOn: '2027-04-01' },
    ]);
    expect(await ok('ada', 'list')).toEqual([
      {
        reader: { id: id.bo, name: 'BO_reads', avatar: { kind: 'letter', letter: 'B' } },
        status: { kind: 'streak', days: 2 },
        readingBookId: 'emma',
        otherBooks: 1,
      },
    ]);
  });

  it('builds a profile with stamps, books in common and seals; refuses an unknown or blocked reader', async () => {
    await test.db.insert(friendships).values(friendshipRow(id.ada ?? '', id.bo ?? '', DEMO_NOW));
    await test.db
      .insert(streakDays)
      .values(['2027-04-12'].flatMap((day) => [id.ada ?? '', id.bo ?? ''].map((reader) => ({ reader, day, kind: 'lit' as const }))));
    await insertBook(test, 'crime');
    await test.db.insert(shelfEntries).values([
      { reader: id.ada ?? '', bookId: 'crime', shelf: 'reading', position: 0, addedAt: DEMO_NOW },
      { reader: id.bo ?? '', bookId: 'crime', shelf: 'upNext', variant: 'day', position: 0, addedAt: DEMO_NOW },
    ]);
    // Bo's place this week: second to a reader with more XP
    const weekEnd = weekEndAfter(DEMO_NOW);
    await test.db.insert(weeklyXp).values([
      { reader: id.ada ?? '', weekEnd, xp: 90, reachedAt: DEMO_NOW },
      { reader: id.bo ?? '', weekEnd, xp: 40, reachedAt: DEMO_NOW },
    ]);
    const profile = await ok<Record<string, unknown>>('ada', 'profile', [id.bo]);
    expect(profile).toMatchObject({
      reader: { id: id.bo },
      stamps: [
        { kind: 'league', rank: 2 },
        { kind: 'streak', days: 1 },
        { kind: 'friendStreak', days: 1 },
      ],
      racesWon: { you: 0, them: 0 },
      booksInCommon: 1,
      readingNow: [],
      paper: { openToSwap: 0 },
      seals: [],
      sealsPressed: 0,
      requestToYou: false,
    });
    expect(await status('ada', 'profile', ['nobody'])).toBe(404);
    await ok('bo', 'block', [id.ada]);
    expect(await status('ada', 'profile', [id.bo])).toBe(404);
  });

  it('suggests club mates, then the reader’s league, never a friend', async () => {
    await test.db.insert(friendships).values(friendshipRow(id.ada ?? '', id.di ?? '', DEMO_NOW));
    await insertBook(test, 'dracula');
    await test.db.insert(clubs).values({
      id: 'club-1',
      name: 'Night Shift',
      bookId: 'dracula',
      week: 'Chapters 1 to 4',
      due: { kind: 'note', text: '' },
      founder: id.bo,
      openToAnyone: false,
      createdAt: DEMO_NOW,
    });
    await test.db
      .insert(clubMembers)
      .values([id.ada, id.cy, id.di].map((reader) => ({ club: 'club-1', reader: reader ?? '', joinedAt: DEMO_NOW })));
    const suggestions = await ok<{ reader: { id: string }; reason: { kind: string } }[]>('ada', 'suggestions');
    expect(suggestions.map((s) => [s.reader.id, s.reason.kind])).toEqual([[id.cy, 'club']]);
  });

  it('searches names ignoring case, leaving out the reader, blocked readers and deleted accounts (Requirement 20.6)', async () => {
    await ok('cy', 'block', [id.ada]);
    await test.db
      .update(readers)
      .set({ deletedAt: DEMO_NOW })
      .where(eq(readers.id, id.di ?? ''));
    expect((await ok<{ id: string }[]>('ada', 'searchReaders', ['_READS'])).map((r) => r.id)).toEqual([id.bo]);
    expect(await ok('ada', 'searchReaders', ['  '])).toEqual([]);
  });
});

describe('blocking, reporting and invites (Requirements 20.3, 20.5, 31.1)', () => {
  it('hides blocked readers both ways and lists them for the blocker until unblocked', async () => {
    await test.db.insert(friendships).values(friendshipRow(id.ada ?? '', id.bo ?? '', DEMO_NOW));
    await ok('ada', 'block', [id.bo]);
    expect(await friendsOf('ada')).toEqual([]);
    expect(await friendsOf('bo')).toEqual([]);
    expect((await ok<{ id: string }[]>('ada', 'blocked')).map((b) => b.id)).toEqual([id.bo]);
    expect(await status('bo', 'sendRequest', [id.ada])).toBe(409);
    await ok('ada', 'unblock', [id.bo]);
    expect(await ok('ada', 'blocked')).toEqual([]);
    expect(await friendsOf('ada')).toEqual([id.bo]);
  });

  it('removes a friend', async () => {
    await test.db.insert(friendships).values(friendshipRow(id.ada ?? '', id.bo ?? '', DEMO_NOW));
    await ok('ada', 'remove', [id.bo]);
    expect(await friendsOf('bo')).toEqual([]);
  });

  it('adds a report to the Moderation_Queue with the reader as they are now', async () => {
    await ok('ada', 'report', [id.bo]);
    expect(await test.db.select().from(moderationQueue)).toMatchObject([
      { reporter: id.ada, subjectKind: 'reader', subjectId: id.bo, state: 'open', snapshot: { name: 'BO_reads' } },
    ]);
  });

  it('makes an invite link that befriends a signed-in reader who opens it', async () => {
    const link = await ok<string>('ada', 'createInviteLink');
    expect(link).toMatch(/^cread:\/\/invite\/[0-9a-z]{8}$/);
    const code = link.slice('cread://invite/'.length);
    const open = (who: string, c = code) =>
      api.app.request(`${TEST_BASE}/invites/${c}`, { method: 'POST', headers: { authorization: `Bearer ${t[who]}` } });
    expect((await open('bo')).status).toBe(200);
    expect(await friendsOf('ada')).toEqual([id.bo]);
    expect(await (await open('ada')).json()).toEqual({ ok: true, value: { friend: null } });
    expect((await open('cy', 'zzzzzzzz')).status).toBe(404);
    expect((await api.app.request(`${TEST_BASE}/invites/${code}`, { method: 'POST' })).status).toBe(401);
  });
});
