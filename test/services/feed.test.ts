import type { FeedItem } from '@core/domain';
import { addDays } from '@core/engines/calendarDay';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { bookVersions, checkpoints, clubMembers, clubs, friendships, inboxItems, settings, streakDays } from '../../src/db/schema';
import { testApi, type TestApi } from '../support/api';
import { DEMO_NOW } from '../support/context';
import { openTestDb, truncateAll, type TestDb } from '../support/db';
import { friendshipRow, publishCrime } from '../support/fixtures';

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
  await publishCrime(test);
  for (const name of ['ada', 'bo', 'cy', 'di']) {
    t[name] = await api.signUp(`${name}@example.com`);
    id[name] = await readerOf(t[name] ?? '');
  }
  await test.db.insert(friendships).values(friendshipRow(id.ada ?? '', id.bo ?? '', DEMO_NOW));
}, 60_000);

const call = async <T>(
  who: string,
  repo: string,
  method: string,
  args: unknown[] = [],
  headers: Record<string, string> = {},
): Promise<T> => {
  const res = await api.rpc<T>(repo, method, args, { token: t[who], headers });
  if (!res.body.ok) throw new Error(`${repo}.${method}: ${JSON.stringify(res.body)}`);
  return res.body.value;
};
const feedOf = (who: string) => call<FeedItem[]>(who, 'feed', 'list');

async function firstPartEnd(): Promise<number> {
  const [v] = await test.db.select({ parts: bookVersions.parts }).from(bookVersions).where(eq(bookVersions.bookId, 'crime'));
  // the first real part: the contents page lists every part on one page
  const end = v?.parts?.find((p) => p.to > p.from)?.to;
  if (end === undefined) throw new Error('crime has no parts');
  return end;
}

describe('the feed writer (Requirement 20.2)', () => {
  it('writes a finished part once, with the day’s pages, for friends to see', async () => {
    const end = await firstPartEnd();
    await call('bo', 'reading', 'recordPageTurn', ['crime', end]);
    await call('bo', 'reading', 'recordPageTurn', ['crime', end + 1]);
    const feed = await feedOf('ada');
    expect(feed).toHaveLength(1);
    expect(feed[0]).toMatchObject({
      from: { id: id.bo },
      event: { kind: 'finishedPart', part: 1, bookId: 'crime' },
      // the pages of the day when the part was finished
      pagesToday: end,
      kudos: { count: 0, given: false },
    });
    // a stranger sees nothing, and nobody sees their own
    expect(await feedOf('cy')).toEqual([]);
    expect(await feedOf('bo')).toEqual([]);
  });

  it('writes a streak milestone when the lit day reaches it', async () => {
    await test.db
      .insert(streakDays)
      .values(Array.from({ length: 6 }, (_, i) => ({ reader: id.bo ?? '', day: addDays('2027-04-13', -(i + 1)), kind: 'lit' as const })));
    await call('bo', 'reading', 'recordPageTurn', ['crime', 3], { 'x-daily-goal': '3' });
    expect((await feedOf('ada')).map((f) => f.event)).toContainEqual({ kind: 'streak', days: 7 });
  });

  it('writes rereading on a Checkpoint miss, once a day', async () => {
    const [c] = await test.db.select().from(checkpoints).where(eq(checkpoints.bookId, 'crime')).orderBy(checkpoints.page).limit(1);
    if (c === undefined) throw new Error('no Checkpoint');
    const wrong = (c.rightIndex + 1) % 3;
    await call('bo', 'checkpoint', 'answer', [c.id, wrong]);
    await call('bo', 'checkpoint', 'answer', [c.id, wrong]);
    expect((await feedOf('ada')).map((f) => f.event)).toEqual([{ kind: 'rereading', checkpointPage: c.page }]);
  });

  it('shows club mates’ items, and hides blocked readers and those who share no reading', async () => {
    const end = await firstPartEnd();
    await test.db
      .insert(clubs)
      .values({
        id: 'club-1',
        name: 'Night',
        bookId: 'crime',
        week: 'w',
        due: { kind: 'note', text: '' },
        founder: id.cy,
        openToAnyone: true,
        createdAt: DEMO_NOW,
      });
    await test.db
      .insert(clubMembers)
      .values([id.cy, id.di].map((reader) => ({ club: 'club-1', reader: reader ?? '', joinedAt: DEMO_NOW })));
    await call('di', 'reading', 'recordPageTurn', ['crime', end]);
    expect((await feedOf('cy')).map((f) => f.from.id)).toEqual([id.di]);
    await call('cy', 'friend', 'block', [id.di]);
    expect(await feedOf('cy')).toEqual([]);
    await call('bo', 'reading', 'recordPageTurn', ['crime', end]);
    await test.db.insert(settings).values({
      reader: id.bo ?? '',
      privacy: { showPageToFriends: false, friendsSetCheckpoints: true, appearInLeague: true, showPaperShelf: true },
      notifications: { nudges: true, checkpoints: true, kudos: false, swaps: true },
    });
    expect(await feedOf('ada')).toEqual([]);
  });
});

describe('FeedRepo (UI 27.7, 27.12, 50.3)', () => {
  it('gives kudos once and takes them back, refusing an item the reader cannot see', async () => {
    await call('bo', 'reading', 'recordPageTurn', ['crime', await firstPartEnd()]);
    const [item] = await feedOf('ada');
    expect(await call('ada', 'feed', 'setKudos', [item?.id, true])).toEqual({ count: 1, given: true });
    expect(await call('ada', 'feed', 'setKudos', [item?.id, true])).toEqual({ count: 1, given: true });
    expect(await call('ada', 'feed', 'setKudos', [item?.id, false])).toEqual({ count: 0, given: false });
    expect((await api.rpc('feed', 'setKudos', [item?.id, true], { token: t.cy })).status).toBe(404);
  });

  it('limits the list, refusing a limit that is not a whole number', async () => {
    const end = await firstPartEnd();
    await call('bo', 'reading', 'recordPageTurn', ['crime', end]);
    await test.db
      .insert(streakDays)
      .values(Array.from({ length: 6 }, (_, i) => ({ reader: id.bo ?? '', day: addDays('2027-04-13', -(i + 1)), kind: 'lit' as const })));
    await call('bo', 'reading', 'recordPageTurn', ['crime', end + 3], { 'x-daily-goal': '1' });
    expect(await call<FeedItem[]>('ada', 'feed', 'list', [1])).toHaveLength(1);
    expect(await call<FeedItem[]>('ada', 'feed', 'list', [0])).toEqual([]);
    expect((await api.rpc('feed', 'list', [1.5], { token: t.ada })).status).toBe(400);
  });

  it('nudges once a day as an Inbox_Item and a push, refusing the reader themself or a blocked one (Requirement 20.4)', async () => {
    await call('ada', 'feed', 'nudge', [{ to: id.bo, bookId: 'crime' }]);
    await call('ada', 'feed', 'nudge', [{ to: id.bo }]);
    const items = await test.db
      .select()
      .from(inboxItems)
      .where(eq(inboxItems.reader, id.bo ?? ''));
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: 'nudge', action: { kind: 'open', to: { screen: 'reader', bookId: 'crime' } } });
    expect(api.enqueued.filter((j) => j.name === 'push-send')).toHaveLength(1);
    api.clock.advance(86_400_000);
    await call('ada', 'feed', 'nudge', [{ to: id.bo }]);
    expect(
      await test.db
        .select()
        .from(inboxItems)
        .where(eq(inboxItems.reader, id.bo ?? '')),
    ).toHaveLength(2);
    expect((await api.rpc('feed', 'nudge', [{ to: id.ada }], { token: t.ada })).status).toBe(400);
    await call('bo', 'friend', 'block', [id.ada]);
    expect((await api.rpc('feed', 'nudge', [{ to: id.bo }], { token: t.ada })).status).toBe(409);
  });
});
