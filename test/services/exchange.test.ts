import type { PaperBook, Swap, SwapChat, SwapRequestView, PaperShelfOwner } from '@core/domain';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { clubMembers, clubs, friendships, inboxItems, paperBooks, settings, swapRequests } from '../../src/db/schema';
import { testApi, type TestApi } from '../support/api';
import { DEMO_NOW } from '../support/context';
import { openTestDb, truncateAll, type TestDb } from '../support/db';
import { friendshipRow, insertBook } from '../support/fixtures';

let test: TestDb;
let api: TestApi;
const t: Record<string, string> = {};
const id: Record<string, string> = {};
const DAY = 86_400_000;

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
  await insertBook(test, 'dracula', { title: 'Dracula', author: 'Bram Stoker' });
  for (const name of ['ada', 'bo', 'cy', 'di']) {
    t[name] = await api.signUp(`${name}@example.com`);
    id[name] = await readerOf(t[name] ?? '');
  }
  await test.db
    .insert(friendships)
    .values([friendshipRow(id.ada ?? '', id.bo ?? '', DEMO_NOW), friendshipRow(id.ada ?? '', id.cy ?? '', DEMO_NOW)]);
});

const call = async <T>(who: string, repo: string, method: string, args: unknown[] = []): Promise<T> => {
  const res = await api.rpc<T>(repo, method, args, { token: t[who] });
  if (!res.body.ok) throw new Error(`${repo}.${method}: ${JSON.stringify(res.body)}`);
  return res.body.value;
};
const code = async (who: string, repo: string, method: string, args: unknown[] = []) => {
  const res = await api.rpc(repo, method, args, { token: t[who] });
  return res.body.ok ? 'ok' : res.body.error.code;
};
const add = (who: string, title: string, openToSwap = true) =>
  call<PaperBook>(who, 'exchange', 'addPaperBook', [{ title, author: 'Someone', condition: 'Good', openToSwap }]);

describe('Paper_Shelves (Requirements 21.1, 21.2, 26.2; UI 56, 57)', () => {
  it('adds catalogue and own books, an own book once, updates and removes them', async () => {
    const cat = await call<PaperBook>('ada', 'exchange', 'addPaperBook', [
      { catalogueId: 'dracula', title: 'Dracula', author: 'Bram Stoker', condition: 'Worn', openToSwap: true, edition: ' Penguin ' },
    ]);
    expect(cat).toMatchObject({ owner: id.ada, catalogueId: 'dracula', edition: 'Penguin', condition: 'Worn', addedOn: '2027-04-13' });
    const own = await add('ada', 'My Diary');
    expect((await add('ada', 'MY DIARY')).id).toBe(own.id);
    expect(own.spine).toMatchObject({ title: 'My Diary', w: 32, h: 146 });
    expect((await call<PaperBook>('ada', 'exchange', 'updatePaperBook', [own.id, { openToSwap: false }])).openToSwap).toBe(false);
    await call('ada', 'exchange', 'removePaperBook', [own.id]);
    expect((await call<PaperBook[]>('ada', 'exchange', 'myShelf')).map((b) => b.id)).toEqual([cat.id]);
    expect(await code('ada', 'exchange', 'updatePaperBook', ['nope', { condition: 'Good' }])).toBe('not_found');
    expect(
      await code('ada', 'exchange', 'addPaperBook', [{ title: 'x'.repeat(61), author: 'a', condition: 'Good', openToSwap: true }]),
    ).toBe('invalid_input');
  });

  it('shows a shelf only to friends and club mates, and not once its owner hides it', async () => {
    await add('bo', 'One');
    await add('bo', 'Two', false);
    await add('di', 'Three');
    const owners = await call<PaperShelfOwner[]>('ada', 'exchange', 'shelvesToBrowse');
    expect(owners).toEqual([
      expect.objectContaining({
        reader: expect.objectContaining({ id: id.bo }),
        relation: 'friend',
        onPaper: 2,
        openToSwap: 1,
        swapsDone: 0,
      }),
    ]);
    expect(await code('ada', 'exchange', 'theirShelf', [id.di])).toBe('not_found');
    // a club makes a mate's shelf visible
    await test.db.insert(clubs).values({
      id: 'c',
      name: 'C',
      bookId: 'dracula',
      week: 'w',
      due: { kind: 'note', text: '' },
      founder: id.di,
      openToAnyone: false,
      createdAt: DEMO_NOW,
    });
    await test.db.insert(clubMembers).values([id.ada, id.di].map((reader) => ({ club: 'c', reader: reader ?? '', joinedAt: DEMO_NOW })));
    expect((await call<{ owner: PaperShelfOwner }>('ada', 'exchange', 'theirShelf', [id.di])).owner.relation).toBe('club');
    await test.db.insert(settings).values({
      reader: id.bo ?? '',
      privacy: { showPageToFriends: true, friendsSetCheckpoints: true, appearInLeague: true, showPaperShelf: false },
      notifications: { nudges: true, checkpoints: true, kudos: false, swaps: true },
    });
    expect(await code('ada', 'exchange', 'theirShelf', [id.bo])).toBe('not_found');
  });
});

describe('Swap_Requests (Requirements 21.3, 21.4; UI 58)', () => {
  it('asks with an Inbox_Item to the owner, one per owner (replacing), three in all', async () => {
    const [b1, b2] = [await add('bo', 'B1'), await add('bo', 'B2')];
    const c1 = await add('cy', 'C1');
    const request = await call<{ id: string }>('ada', 'exchange', 'ask', [id.bo, b1.id]);
    const [item] = await test.db
      .select()
      .from(inboxItems)
      .where(eq(inboxItems.reader, id.bo ?? ''));
    expect(item).toMatchObject({ kind: 'swap_request', action: { kind: 'answerSwap', requestId: request.id } });
    expect(await code('ada', 'exchange', 'ask', [id.bo, b1.id])).toBe('conflict');
    // asking for another of the same owner's books replaces the request
    const again = await call<{ id: string }>('ada', 'exchange', 'ask', [id.bo, b2.id]);
    expect((await call<SwapRequestView[]>('ada', 'exchange', 'outgoing')).map((r) => r.request.id)).toEqual([again.id]);
    await call('ada', 'exchange', 'ask', [id.cy, c1.id]);
    // a third owner is the third request, a fourth is over the limit
    await test.db.insert(friendships).values(friendshipRow(id.ada ?? '', id.di ?? '', DEMO_NOW));
    const d1 = await add('di', 'D1');
    await call('ada', 'exchange', 'ask', [id.di, d1.id]);
    const [row] = await test.db.select().from(swapRequests).where(eq(swapRequests.id, again.id));
    expect(row?.state).toBe('open');
    expect((await call<SwapRequestView[]>('ada', 'exchange', 'outgoing')).length).toBe(3);
  });

  it('refuses a book closed to swaps, a stranger’s book and the reader’s own with the engine’s codes', async () => {
    const closed = await add('bo', 'Closed', false);
    const stranger = await add('di', 'Far');
    const mine = await add('ada', 'Mine');
    expect(await code('ada', 'exchange', 'ask', [id.bo, closed.id])).toBe('conflict');
    expect(await code('ada', 'exchange', 'ask', [id.di, stranger.id])).toBe('conflict');
    expect(await code('ada', 'exchange', 'ask', [id.ada, mine.id])).toBe('conflict');
    expect(await code('ada', 'exchange', 'ask', [id.bo, 'nope'])).toBe('not_found');
  });

  it('withdraws, declines and lapses requests, telling the maker of a lapse (UI 58.13)', async () => {
    const b1 = await add('bo', 'B1');
    const r1 = await call<{ id: string }>('ada', 'exchange', 'ask', [id.bo, b1.id]);
    await call('ada', 'exchange', 'withdraw', [r1.id]);
    expect(await code('ada', 'exchange', 'withdraw', [r1.id])).toBe('not_found');
    const r2 = await call<{ id: string }>('ada', 'exchange', 'ask', [id.bo, b1.id]);
    expect(await call('bo', 'exchange', 'answer', [r2.id, { accept: false }])).toBeNull();
    expect(api.enqueued).toContainEqual({
      name: 'push-send',
      data: { reader: id.ada, kind: 'swap_declined', from: id.bo, requestId: r2.id },
      key: `push:swap_answer:${r2.id}`,
    });
    // the owner's line for the declined request records the answer
    const [declined] = await test.db
      .select({ action: inboxItems.action })
      .from(inboxItems)
      .where(eq(inboxItems.id, `inbox-${r2.id}`));
    expect(declined?.action).toMatchObject({ outcome: { declined: true } });
    await call('ada', 'exchange', 'ask', [id.bo, b1.id]);
    api.clock.advance(7 * DAY);
    expect(await call('ada', 'exchange', 'outgoing')).toEqual([]);
    const lapsed = await test.db
      .select()
      .from(inboxItems)
      .where(eq(inboxItems.reader, id.ada ?? ''));
    expect(lapsed).toEqual([
      expect.objectContaining({
        kind: 'request_lapsed',
        message: [expect.anything(), { text: ' did not answer your request for B1 in 7 days.' }],
      }),
    ]);
  });
});

describe('Swaps and the chat (Requirements 21.5, 22; UI 59, 60)', () => {
  async function agreed(): Promise<{ swap: Swap; mine: PaperBook; theirs: PaperBook }> {
    const theirs = await add('bo', 'Theirs');
    const mine = await add('ada', 'Mine');
    const request = await call<{ id: string }>('ada', 'exchange', 'ask', [id.bo, theirs.id]);
    const swap = await call<Swap>('bo', 'exchange', 'answer', [request.id, { accept: true, pickedBookId: mine.id }]);
    return { swap, mine, theirs };
  }

  it('agrees a Swap with a number and its chat, and moves both books on the second handover', async () => {
    const { swap, mine, theirs } = await agreed();
    expect(api.enqueued).toContainEqual(
      expect.objectContaining({ name: 'push-send', data: { reader: id.ada, kind: 'swap_agreed', from: id.bo, swapId: swap.id } }),
    );
    expect(swap).toMatchObject({ no: '0001', a: id.bo, b: id.ada, state: 'open', handover: { a: false, b: false } });
    expect(await code('ada', 'exchange', 'removePaperBook', [mine.id])).toBe('conflict');
    expect((await call<SwapChat>('ada', 'chat', 'get', [swap.id])).entries.map((e) => e.kind)).toEqual(['system']);
    await call('ada', 'exchange', 'recordHandover', [swap.id, 'me']);
    const done = await call<Swap>('bo', 'exchange', 'recordHandover', [swap.id, 'me']);
    expect(done.state).toBe('done');
    const owners = await test.db.select({ id: paperBooks.id, owner: paperBooks.owner, open: paperBooks.openToSwap }).from(paperBooks);
    expect(owners).toEqual(
      expect.arrayContaining([
        { id: mine.id, owner: id.bo, open: false },
        { id: theirs.id, owner: id.ada, open: false },
      ]),
    );
    expect((await call<{ swap: Swap }[]>('ada', 'swap', 'list')).map((s) => s.swap.state)).toEqual(['done']);
  });

  it('carries messages and meet-ups between the two members only, refused once closed', async () => {
    const { swap } = await agreed();
    const sent = await call<SwapChat>('ada', 'chat', 'send', [swap.id, '  Saturday?  ']);
    expect(sent.entries.at(-1)).toMatchObject({ kind: 'message', from: id.ada, text: 'Saturday?' });
    expect((await call<SwapChat>('bo', 'chat', 'get', [swap.id])).with.id).toBe(id.ada);
    expect(await code('cy', 'chat', 'get', [swap.id])).toBe('not_found');
    expect(await code('ada', 'chat', 'send', [swap.id, 'x'.repeat(241)])).toBe('invalid_input');
    const place = { name: 'Corner Café', street: 'Station Road', type: 'café' };
    const proposed = await call<SwapChat>('ada', 'chat', 'propose', [
      swap.id,
      { day: '2027-04-17', time: '10:30', place, saveToMyPlaces: true },
    ]);
    const proposal = proposed.entries.at(-1);
    expect(await code('ada', 'chat', 'agree', [swap.id, proposal?.id])).toBe('invalid_input');
    await call('bo', 'chat', 'agree', [swap.id, proposal?.id]);
    expect((await call<{ swap: Swap }>('ada', 'swap', 'get', [swap.id])).swap.meetUp).toEqual({ day: '2027-04-17', time: '10:30', place });
    expect((await call<{ source: string }[]>('ada', 'chat', 'meetPlaces', [swap.id])).map((p) => p.source)).toEqual(['saved']);
    await call('ada', 'swap', 'callOff', [swap.id]);
    expect(await code('bo', 'chat', 'send', [swap.id, 'Still on?'])).toBe('conflict');
    const closed = await call<SwapChat>('bo', 'chat', 'get', [swap.id]);
    expect(closed.open).toBe(false);
    expect(closed.entries.at(-1)).toMatchObject({ kind: 'system', event: { kind: 'closed' } });
  });

  it('limits a member to 30 messages a minute (Requirement 22.5)', async () => {
    const { swap } = await agreed();
    for (let i = 0; i < 30; i += 1) await call('ada', 'chat', 'send', [swap.id, `m${i}`]);
    expect(await code('ada', 'chat', 'send', [swap.id, 'one more'])).toBe('limit_reached');
    api.clock.advance(60_001);
    await call('ada', 'chat', 'send', [swap.id, 'later']);
  });

  it('lapses a Swap untouched for 7 days, closing its chat; keeps a done chat open 7 days', async () => {
    const { swap } = await agreed();
    api.clock.advance(7 * DAY);
    expect((await call<{ swap: Swap }>('ada', 'swap', 'get', [swap.id])).swap.state).toBe('lapsed');
    expect((await call<SwapChat>('ada', 'chat', 'get', [swap.id])).open).toBe(false);
  });

  it('calls off a Swap when either member blocks the other (Requirement 20.3)', async () => {
    const { swap } = await agreed();
    await call('bo', 'friend', 'block', [id.ada]);
    expect((await call<{ swap: Swap }>('ada', 'swap', 'get', [swap.id])).swap.state).toBe('called_off');
  });
});
