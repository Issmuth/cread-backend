import type { Checkpoint } from '@core/domain';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { checkpointAnswers, checkpoints, inboxItems, readingStates, settings } from '../../src/db/schema';
import { settleRace } from '../../src/rules/raceClose';
import { testApi, type TestApi } from '../support/api';
import { openTestDb, truncateAll, type TestDb } from '../support/db';
import { publishCrime } from '../support/fixtures';

let test: TestDb;
let api: TestApi;
let ada: string;
let bo: string;
let me: string;
let boId: string;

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
  await publishCrime(test);
  ada = await api.signUp('ada@example.com');
  bo = await api.signUp('bo@example.com');
  me = await readerOf(ada);
  boId = await readerOf(bo);
}, 60_000);

const ok = async <T>(repo: string, method: string, args: unknown[], token = ada): Promise<T> => {
  const res = await api.rpc<T>(repo, method, args, { token });
  if (!res.body.ok) throw new Error(`${repo}.${method}: ${JSON.stringify(res.body)}`);
  return res.body.value;
};
const status = async (repo: string, method: string, args: unknown[], token = ada) => (await api.rpc(repo, method, args, { token })).status;

const newRace = (readers: string[], length = 'twoWeeks', evenStart = false) => ({
  bookId: 'crime',
  readers,
  length,
  rules: { evenStart, ghostPace: false },
});
const setFurthest = (reader: string, page: number) =>
  test.db
    .insert(readingStates)
    .values({ reader, bookId: 'crime', furthestPage: page })
    .onConflictDoUpdate({ target: [readingStates.reader, readingStates.bookId], set: { furthestPage: page } });

describe('RaceRepo (Requirements 15.1, 15.4; UI 47, 48)', () => {
  it('refuses a race with no reader, and invites by Inbox_Item and push', async () => {
    expect(await status('race', 'create', [newRace([])])).toBe(400);
    expect(await status('race', 'create', [newRace(['nobody'])])).toBe(404);
    const race = await ok<{ id: string; state: string; invited: { id: string }[] }>('race', 'create', [newRace([boId], 'fourWeeks', true)]);
    expect(race).toMatchObject({ state: 'waiting', invited: [{ id: boId }] });
    const [item] = await test.db.select().from(inboxItems).where(eq(inboxItems.reader, boId));
    expect(item).toMatchObject({
      kind: 'race_invite',
      detail: '4 weeks, even start',
      action: { kind: 'joinRace', raceId: race.id, joined: false },
    });
    expect(item?.message).toEqual([{ text: 'reader_010001', bold: true }, { text: ' invites you to race Crime and Punishment.' }]);
    expect(api.enqueued.map((j) => j.name)).toContain('push-send');
  });

  it('starts the race when the first invited reader joins, for its length', async () => {
    const race = await ok<{ id: string }>('race', 'create', [newRace([boId])]);
    const joined = await ok<{ state: string; startedOn: string; endsOn: string; readers: unknown[] }>('race', 'join', [race.id], bo);
    expect(joined).toMatchObject({ state: 'running', startedOn: '2027-04-13', endsOn: '2027-04-27' });
    expect(joined.readers).toHaveLength(2);
    const [item] = await test.db.select({ action: inboxItems.action }).from(inboxItems).where(eq(inboxItems.reader, boId));
    expect(item?.action).toEqual({ kind: 'joinRace', raceId: race.id, joined: true });
    expect((await ok<{ readers: unknown[] }>('race', 'join', [race.id], bo)).readers).toHaveLength(2);
  });

  it('tells a racer who is not a friend that the track moved (Requirement 28.2)', async () => {
    const race = await ok<{ id: string }>('race', 'create', [newRace([boId])]);
    // only invited: not told
    api.published.length = 0;
    await ok('reading', 'recordPageTurn', ['crime', 3]);
    expect(api.published.filter((e) => e.readers.includes(boId))).toEqual([]);
    await ok('race', 'join', [race.id], bo);
    api.published.length = 0;
    await ok('reading', 'recordPageTurn', ['crime', 4]);
    expect(api.published.filter((e) => e.readers.includes(boId))).toEqual([{ readers: [boId], areas: ['race'] }]);
  });

  it('declines an invite, and hides a race from readers outside it', async () => {
    const race = await ok<{ id: string }>('race', 'create', [newRace([boId])]);
    await ok('race', 'decline', [race.id], bo);
    expect(await status('race', 'get', [race.id], bo)).toBe(404);
    expect((await ok<{ invited: unknown[] }>('race', 'get', [race.id])).invited).toEqual([]);
  });

  it('holds a racer at the first unpassed Checkpoint they reached (UI 41.8)', async () => {
    const race = await ok<{ id: string }>('race', 'create', [newRace([boId])]);
    await ok('race', 'join', [race.id], bo);
    const [first] = await test.db
      .select({ page: checkpoints.page })
      .from(checkpoints)
      .where(eq(checkpoints.bookId, 'crime'))
      .orderBy(checkpoints.page)
      .limit(1);
    await setFurthest(me, (first?.page ?? 20) + 15);
    const view = await ok<{ readers: { reader: { id: string }; racePosition: number; heldAt?: number }[] }>('race', 'get', [race.id]);
    expect(view.readers.find((r) => r.reader.id === me)).toMatchObject({ racePosition: first?.page, heldAt: first?.page });
  });

  it('closes at the end date and ranks the racers by race pages, with each result (Requirement 15.5)', async () => {
    const race = await ok<{ id: string }>('race', 'create', [newRace([boId])]);
    await ok('race', 'join', [race.id], bo);
    await setFurthest(me, 10);
    await setFurthest(boId, 15);
    expect(await status('race', 'result', [race.id])).toBe(404);
    api.clock.advance(15 * 86_400_000);
    const races = await ok<{ id: string; state: string; endedOn: string }[]>('race', 'list', []);
    expect(races.find((r) => r.id === race.id)).toMatchObject({ state: 'finished', endedOn: '2027-04-27' });
    expect(await ok('race', 'result', [race.id])).toMatchObject({ place: 2, checkpointsPassed: 0, xpEarned: 0 });
    expect(await ok('race', 'result', [race.id], bo)).toMatchObject({ place: 1, xpEarned: 100 });
  });

  it('settles a finisher as the winner at once, and is idempotent', async () => {
    const race = await ok<{ id: string }>('race', 'create', [newRace([boId], 'noDeadline')]);
    await ok('race', 'join', [race.id], bo);
    // every automatic Checkpoint passed, the book read through
    const all = await test.db.select({ id: checkpoints.id }).from(checkpoints).where(eq(checkpoints.bookId, 'crime'));
    await test.db.insert(checkpointAnswers).values(all.map((c) => ({ checkpoint: c.id, reader: boId, passedAt: 1 })));
    await setFurthest(boId, 430);
    expect(await settleRace(test.db, race.id, '2027-04-14')).toEqual({ changed: true, closed: false });
    expect(await settleRace(test.db, race.id, '2027-04-14')).toEqual({ changed: false, closed: false });
    expect(
      (await ok<{ winner: string; readers: { reader: { id: string }; finishedOn?: string }[] }>('race', 'get', [race.id])).winner,
    ).toBe(boId);
  });
});

describe('CheckpointRepo (Requirements 15.1 to 15.3, 15.6; UI 41, 43, 44)', () => {
  it('never sends the answer of a Checkpoint the reader has not passed (Requirement 15.2)', async () => {
    const list = await ok<{ checkpoint: Checkpoint; passed: boolean }[]>('checkpoint', 'forBook', ['crime']);
    expect(list.length).toBeGreaterThan(15);
    for (const { checkpoint } of list) expect(checkpoint).toMatchObject({ rightIndex: 0, explanation: '', answerPage: 0 });
    expect(await ok('checkpoint', 'get', [list[0]?.checkpoint.id])).toMatchObject({ rightIndex: 0, explanation: '', answerPage: 0 });
  });

  it('names the answer page on a miss, passes once with 30 XP, then shows the Checkpoint whole', async () => {
    const [row] = await test.db.select().from(checkpoints).where(eq(checkpoints.bookId, 'crime')).orderBy(checkpoints.page).limit(1);
    if (row === undefined) throw new Error('no Checkpoint');
    const wrong = ((row.rightIndex + 1) % 3) as 0 | 1 | 2;
    expect(await ok('checkpoint', 'answer', [row.id, wrong])).toEqual({ right: false, answerPage: row.answerPage });
    expect(await ok('checkpoint', 'answer', [row.id, row.rightIndex])).toEqual({ right: true, xp: 30 });
    expect(await ok('checkpoint', 'answer', [row.id, row.rightIndex])).toEqual({ right: true, xp: 0 });
    expect(await ok('checkpoint', 'get', [row.id])).toMatchObject({
      rightIndex: row.rightIndex,
      answerPage: row.answerPage,
      explanation: row.explanation,
    });
    expect(await ok<{ xpBalance: number }>('streak', 'getStreak', [])).toMatchObject({ xpBalance: 30 });
  });

  it('offers passages past every racer behind, and sets a question only once it verifies (UI 44.2 to 44.8)', async () => {
    const race = await ok<{ id: string }>('race', 'create', [newRace([boId])]);
    await ok('race', 'join', [race.id], bo);
    // the answer of an automatic Checkpoint is a word of its answer page: a question that verifies
    const [auto] = await test.db.select().from(checkpoints).where(eq(checkpoints.bookId, 'crime')).orderBy(checkpoints.page).limit(1);
    if (auto === undefined) throw new Error('no Checkpoint');
    const page = auto.answerPage;
    await setFurthest(me, page);
    await setFurthest(boId, page - 3);
    expect(await ok('checkpoint', 'passages', [race.id])).toEqual([{ from: page - 2, to: page }]);
    expect(await ok('checkpoint', 'draft', [race.id])).toBeNull();
    const draft = {
      raceId: race.id,
      bookId: 'crime',
      passage: { from: page - 2, to: page },
      question: 'Which word?',
      rightAnswer: auto.answers[auto.rightIndex],
      wrongAnswers: ['xylophone', 'zeppelin'],
    };
    expect(await ok('checkpoint', 'verify', [{ ...draft, rightAnswer: 'qqqqzzzz' }])).toEqual({ found: false });
    expect(await status('checkpoint', 'set', [{ ...draft, rightAnswer: 'qqqqzzzz' }])).toBe(400);
    expect(await ok<{ found: boolean }>('checkpoint', 'verify', [draft])).toMatchObject({ found: true });
    const set = await ok<Checkpoint>('checkpoint', 'set', [draft]);
    expect(set).toMatchObject({ page, setBy: me, question: 'Which word?' });
    expect(api.enqueued).toContainEqual({
      name: 'push-send',
      data: { reader: boId, kind: 'checkpoint_set', from: me, checkpointId: set.id, bookId: 'crime' },
      key: `push:checkpoint_set:${set.id}:${boId}`,
    });
    // the racer behind meets it, without its answer
    const theirs = await ok<{ checkpoint: Checkpoint }[]>('checkpoint', 'forBook', ['crime'], bo);
    expect(theirs.find((c) => c.checkpoint.id === set.id)?.checkpoint).toMatchObject({ rightIndex: 0, setBy: me });
  });

  it('skips written Checkpoints for a reader who turned "Friends can set checkpoints for me" off (Requirement 15.6)', async () => {
    const race = await ok<{ id: string }>('race', 'create', [newRace([boId])]);
    await ok('race', 'join', [race.id], bo);
    await test.db.insert(checkpoints).values({
      id: 'cp-written',
      bookId: 'crime',
      page: 7,
      race: race.id,
      setBy: me,
      question: 'Q?',
      answers: ['a', 'b', 'c'],
      rightIndex: 1,
      explanation: '',
      answerPage: 6,
      createdAt: 1,
    });
    expect(
      (await ok<{ checkpoint: Checkpoint }[]>('checkpoint', 'forBook', ['crime'], bo)).some((c) => c.checkpoint.id === 'cp-written'),
    ).toBe(true);
    await test.db.insert(settings).values({
      reader: boId,
      privacy: { showPageToFriends: true, friendsSetCheckpoints: false, appearInLeague: true, showPaperShelf: true },
      notifications: { nudges: true, checkpoints: true, kudos: false, swaps: true },
    });
    expect(
      (await ok<{ checkpoint: Checkpoint }[]>('checkpoint', 'forBook', ['crime'], bo)).some((c) => c.checkpoint.id === 'cp-written'),
    ).toBe(false);
    expect(await status('checkpoint', 'get', ['cp-written'], bo)).toBe(404);
  });
});
