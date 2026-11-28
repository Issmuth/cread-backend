import type { NotesForReader } from '@core/domain';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { clubMembers, clubs, friendships, notes, readers, readingStates, shelfEntries } from '../../src/db/schema';
import { NOTES_PER_HOUR } from '../../src/services/note';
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
  for (const name of ['ada', 'bo', 'cy']) {
    t[name] = await api.signUp(`${name}@example.com`);
    id[name] = await readerOf(t[name] ?? '');
  }
  await test.db.insert(friendships).values(friendshipRow(id.ada ?? '', id.bo ?? '', DEMO_NOW));
}, 60_000);

const call = async <T>(who: string, method: string, args: unknown[]): Promise<T> => {
  const res = await api.rpc<T>('note', method, args, { token: t[who] });
  if (!res.body.ok) throw new Error(`note.${method}: ${JSON.stringify(res.body)}`);
  return res.body.value;
};
/** Leaves a note a millisecond after the last, so "newest first" has an order under the pinned clock. */
const leave = (who: string, page: number, audience: string, text = 'A note.', lastPage = false) => {
  api.clock.advance(1);
  return call<{ id: string }>(who, 'add', [{ bookId: 'crime', page, audience, text, ...(lastPage ? { lastPage } : {}) }]);
};
const at = (who: string, page: number) =>
  test.db
    .insert(readingStates)
    .values({ reader: id[who] ?? '', bookId: 'crime', furthestPage: page })
    .onConflictDoUpdate({ target: [readingStates.reader, readingStates.bookId], set: { furthestPage: page } });

describe('NoteRepo (Requirement 17; UI 51)', () => {
  it('shows a note to its audience once they reach its page, counting the rest as waiting', async () => {
    await leave('bo', 40, 'friends', '  Watch the rent.  ');
    await leave('bo', 200, 'friends');
    await at('ada', 50);
    const mine = await call<NotesForReader>('ada', 'forBook', ['crime']);
    expect(mine.shown.map((v) => [v.note.page, v.note.text, v.writer.id])).toEqual([[40, 'Watch the rent.', id.bo]]);
    expect(mine.waiting).toBe(1);
    expect(mine.waitingChapter).toBeGreaterThan(mine.shown[0]?.chapter ?? 0);
    // a reader outside the audience sees nothing, not even waiting
    await at('cy', 300);
    expect(await call('cy', 'forBook', ['crime'])).toEqual({ shown: [], waiting: 0 });
  });

  it('keeps "me" notes to the author, "everyone" notes for all, and last-page notes until the book is finished', async () => {
    await leave('bo', 10, 'me');
    await leave('bo', 12, 'everyone');
    await leave('bo', 430, 'everyone', 'The end.', true);
    await at('cy', 430);
    expect((await call<NotesForReader>('cy', 'forBook', ['crime'])).shown.map((v) => v.note.page)).toEqual([12]);
    await test.db.insert(shelfEntries).values({ reader: id.cy ?? '', bookId: 'crime', shelf: 'finished', position: 0, addedAt: DEMO_NOW });
    expect((await call<NotesForReader>('cy', 'forBook', ['crime'])).shown.map((v) => v.note.page)).toEqual([430, 12]);
    await at('bo', 20);
    expect((await call<NotesForReader>('bo', 'forBook', ['crime'])).shown.map((v) => v.note.page).sort()).toEqual([10, 12]);
  });

  it('shows club notes to club mates reading the book', async () => {
    await test.db.insert(clubs).values({
      id: 'club-1',
      name: 'Night',
      bookId: 'crime',
      week: 'w',
      due: { kind: 'note', text: '' },
      founder: id.cy,
      openToAnyone: false,
      createdAt: DEMO_NOW,
    });
    await test.db
      .insert(clubMembers)
      .values([id.bo, id.cy].map((reader) => ({ club: 'club-1', reader: reader ?? '', joinedAt: DEMO_NOW })));
    await leave('cy', 5, 'club');
    await at('bo', 5);
    await at('ada', 5);
    expect((await call<NotesForReader>('bo', 'forBook', ['crime'])).shown).toHaveLength(1);
    expect((await call<NotesForReader>('ada', 'forBook', ['crime'])).shown).toHaveLength(0);
    const [row] = await test.db.select({ club: notes.club }).from(notes);
    expect(row?.club).toBe('club-1');
  });

  it('leaves out notes of readers blocked either way and of deleted accounts (Requirement 17.2)', async () => {
    await leave('bo', 5, 'everyone');
    await leave('cy', 6, 'everyone');
    await at('ada', 10);
    await api.rpc('friend', 'block', [id.ada], { token: t.bo });
    await test.db
      .update(readers)
      .set({ deletedAt: DEMO_NOW })
      .where(eq(readers.id, id.cy ?? ''));
    expect(await call('ada', 'forBook', ['crime'])).toEqual({ shown: [], waiting: 0 });
  });

  it('gives kudos once per reader and note, only on a note the reader is shown (Requirement 17.3)', async () => {
    const note = await leave('bo', 5, 'friends');
    await at('ada', 3);
    expect((await api.rpc('note', 'setKudos', [note.id, true], { token: t.ada })).status).toBe(404);
    await at('ada', 5);
    expect(await call('ada', 'setKudos', [note.id, true])).toEqual({ count: 1, given: true });
    expect(await call('ada', 'setKudos', [note.id, true])).toEqual({ count: 1, given: true });
    expect(await call('ada', 'setKudos', [note.id, false])).toEqual({ count: 0, given: false });
  });

  it('refuses empty, overlong and off-book notes, and more than 30 an hour (Requirements 31.2, 31.3)', async () => {
    expect((await api.rpc('note', 'add', [{ bookId: 'crime', page: 5, audience: 'me', text: '   ' }], { token: t.ada })).status).toBe(400);
    expect(
      (await api.rpc('note', 'add', [{ bookId: 'crime', page: 5, audience: 'me', text: 'x'.repeat(501) }], { token: t.ada })).status,
    ).toBe(400);
    expect((await api.rpc('note', 'add', [{ bookId: 'crime', page: 431, audience: 'me', text: 'x' }], { token: t.ada })).status).toBe(400);
    for (let i = 0; i < NOTES_PER_HOUR; i += 1) await leave('ada', 1, 'me');
    expect((await api.rpc('note', 'add', [{ bookId: 'crime', page: 2, audience: 'me', text: 'one more' }], { token: t.ada })).status).toBe(
      429,
    );
    api.clock.advance(3_600_001);
    await leave('ada', 2, 'me');
  });
});
