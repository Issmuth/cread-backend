import { count, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { addInboxItem } from '../../src/db/queries/inbox';
import { inboxItems } from '../../src/db/schema';
import { testApi, type TestApi } from '../support/api';
import { DEMO_NOW } from '../support/context';
import { openTestDb, truncateAll, type TestDb } from '../support/db';

let test: TestDb;
let api: TestApi;
let token: string;
let me: string;
let bo: string;

const readerOf = async (t: string) =>
  (await api.auth.api.getSession({ headers: new Headers({ authorization: `Bearer ${t}` }) }))?.user.id ?? '';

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
  bo = await readerOf(await api.signUp('bo@example.com'));
});

const ok = async <T>(repo: string, method: string, args: unknown[] = []): Promise<T> => {
  const res = await api.rpc<T>(repo, method, args, { token });
  if (!res.body.ok) throw new Error(`${repo}.${method}: ${JSON.stringify(res.body)}`);
  return res.body.value;
};

const item = (id: string, at: number, reader = me) => ({
  id,
  reader,
  from: bo,
  kind: 'nudge' as const,
  message: [{ text: 'A nudge.' }],
  action: { kind: 'open' as const, style: 'icon' as const, to: { screen: 'streak' as const } },
  at,
});

describe('InboxRepo (Requirement 25)', () => {
  it('lists newest first with the sender, and counts the unread', async () => {
    await addInboxItem(test.db, item('i-1', DEMO_NOW - 2000));
    await addInboxItem(test.db, { ...item('i-2', DEMO_NOW - 1000), detail: 'today' });
    await addInboxItem(test.db, item('other', DEMO_NOW, bo));
    const list = await ok<{ id: string; from?: { id: string }; detail?: string; createdAt: number; read: boolean }[]>('inbox', 'list');
    expect(list.map((i) => i.id)).toEqual(['i-2', 'i-1']);
    expect(list[0]).toMatchObject({ from: { id: bo }, detail: 'today', createdAt: DEMO_NOW - 1000, read: false });
    expect(await ok('inbox', 'unreadCount')).toBe(2);
  });

  it('marks the listed items read, ignoring unknown ids and other readers’ items', async () => {
    await addInboxItem(test.db, item('i-1', DEMO_NOW));
    await addInboxItem(test.db, item('other', DEMO_NOW, bo));
    await ok('inbox', 'markRead', [['i-1', 'other', 'nope']]);
    expect(await ok('inbox', 'unreadCount')).toBe(0);
    const [theirs] = await test.db.select({ read: inboxItems.read }).from(inboxItems).where(eq(inboxItems.id, 'other'));
    expect(theirs?.read).toBe(false);
  });

  it('adds an item once and keeps the newest 200', async () => {
    await addInboxItem(test.db, item('dup', DEMO_NOW));
    await addInboxItem(test.db, item('dup', DEMO_NOW));
    for (let i = 0; i < 205; i += 1) await addInboxItem(test.db, item(`n-${i}`, DEMO_NOW + i));
    const [row] = await test.db.select({ n: count() }).from(inboxItems).where(eq(inboxItems.reader, me));
    expect(row?.n).toBe(200);
    const list = await ok<{ id: string }[]>('inbox', 'list');
    expect(list[0]?.id).toBe('n-204');
    expect(list.map((i) => i.id)).not.toContain('dup');
  });
});

describe('SettingsRepo (Requirement 26.1)', () => {
  it('starts from the Prototype’s switches and saves each one', async () => {
    expect(await ok('settings', 'get')).toEqual({
      privacy: { showPageToFriends: true, friendsSetCheckpoints: true, appearInLeague: true, showPaperShelf: true },
      notifications: { nudges: true, checkpoints: true, kudos: false, swaps: true },
    });
    await ok('settings', 'setPrivacy', ['showPaperShelf', false]);
    await ok('settings', 'setNotification', ['kudos', true]);
    expect(await ok('settings', 'get')).toMatchObject({
      privacy: { showPaperShelf: false, appearInLeague: true },
      notifications: { kudos: true, nudges: true },
    });
  });

  it('refuses an unknown setting', async () => {
    expect((await api.rpc('settings', 'setPrivacy', ['seeEverything', true], { token })).status).toBe(400);
  });
});
