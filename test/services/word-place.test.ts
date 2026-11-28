import type { PublicPlace } from '@core/domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { clubMembers, clubs, dictionary, placeCache, venues } from '../../src/db/schema';
import { testApi, type TestApi } from '../support/api';
import { DEMO_NOW } from '../support/context';
import { openTestDb, truncateAll, type TestDb } from '../support/db';
import { insertBook } from '../support/fixtures';

let test: TestDb;
let api: TestApi;
let token: string;
let me: string;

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
  me = (await api.auth.api.getSession({ headers: new Headers({ authorization: `Bearer ${token}` }) }))?.user.id ?? '';
  await insertBook(test, 'crime');
  await test.db.insert(dictionary).values([
    { word: 'garret', pos: 'noun', definition: 'A small room under the roof.', context: 'his room is like a cupboard.' },
    { word: 'lodged', pos: 'verb', definition: 'Lived in a rented room.', context: '' },
  ]);
  await test.db.insert(venues).values([
    { name: 'Central Library', street: 'Mill Road', type: 'library' },
    { name: 'Corner Café', street: 'Station Road', type: 'café' },
    { name: 'Riverside Library', street: 'Quay Street', type: 'library' },
  ]);
});

const ok = async <T>(repo: string, method: string, args: unknown[] = []): Promise<T> => {
  const res = await api.rpc<T>(repo, method, args, { token });
  if (!res.body.ok) throw new Error(`${repo}.${method}: ${JSON.stringify(res.body)}`);
  return res.body.value;
};
const status = async (repo: string, method: string, args: unknown[] = []) => (await api.rpc(repo, method, args, { token })).status;

describe('WordRepo (Requirement 18; UI 38, 46)', () => {
  it('serves the dictionary and looks a word up ignoring case, refusing one with no entry', async () => {
    expect(await ok('word', 'dictionary')).toHaveLength(2);
    expect(await ok('word', 'lookup', ['  GARRET '])).toEqual({
      word: 'garret',
      pos: 'noun',
      definition: 'A small room under the roof.',
      context: 'his room is like a cupboard.',
    });
    expect(await status('word', 'lookup', ['zephyr'])).toBe(404);
  });

  it('saves a word due the next day, once, and removes it (UI 38.4, 46.1)', async () => {
    expect(await ok('word', 'save', ['Garret', 'crime', 1])).toEqual({
      word: 'garret',
      bookId: 'crime',
      page: 1,
      savedOn: '2027-04-13',
      due: '2027-04-14',
    });
    expect(await status('word', 'save', ['garret ', 'crime', 2])).toBe(409);
    expect(await ok('word', 'listSaved')).toHaveLength(1);
    await ok('word', 'remove', ['GARRET']);
    expect(await ok('word', 'listSaved')).toEqual([]);
    expect(await status('word', 'save', ['garret', 'nope', 1])).toBe(404);
  });

  it('schedules a rated word with the Word_Scheduler, refusing a word not saved (UI 46.2, 46.3)', async () => {
    await ok('word', 'save', ['garret', 'crime', 1]);
    const learning = await ok<{ due: string }>('word', 'rate', ['garret', 'learning']);
    const known = await ok<{ due: string }>('word', 'rate', ['garret', 'known']);
    expect(learning.due > '2027-04-13').toBe(true);
    expect(known.due > learning.due).toBe(true);
    expect(await status('word', 'rate', ['lodged', 'known'])).toBe(404);
  });
});

describe('PlaceRepo (Requirement 23; UI 60.10 to 60.14, 64)', () => {
  it('searches places by name, street and type, every place for an empty query (UI 60.12)', async () => {
    expect((await ok<PublicPlace[]>('place', 'search', ['LIBRARY'])).map((p) => p.name)).toEqual(['Central Library', 'Riverside Library']);
    expect((await ok<PublicPlace[]>('place', 'search', ['station'])).map((p) => p.name)).toEqual(['Corner Café']);
    expect(await ok('place', 'search', [''])).toHaveLength(3);
    expect(await ok('place', 'search', ['zzzz'])).toEqual([]);
  });

  it('keeps an answer 24 hours (decision I59)', async () => {
    await ok('place', 'search', ['library']);
    await test.db.delete(venues);
    expect(await ok('place', 'search', ['library'])).toHaveLength(2);
    api.clock.advance(24 * 3_600_000 + 1);
    expect(await ok('place', 'search', ['library'])).toEqual([]);
    expect(await test.db.select().from(placeCache)).toHaveLength(1);
  });

  it('saves a place once, "saved today", and removes it, refusing an unnamed one (UI 64.3, 64.4)', async () => {
    const place = { name: 'Riverside Library', street: 'Quay Street', type: 'library' } as const;
    expect(await ok('place', 'save', [place])).toEqual({ place, savedOn: '2027-04-13' });
    api.clock.advance(86_400_000);
    expect(await ok('place', 'save', [place])).toEqual({ place, savedOn: '2027-04-13' });
    expect(await ok('place', 'saved')).toEqual([{ place, savedOn: '2027-04-13' }]);
    await ok('place', 'remove', ['Riverside Library']);
    expect(await status('place', 'remove', ['Riverside Library'])).toBe(404);
    expect(await status('place', 'save', [{ ...place, name: '  ' }])).toBe(400);
  });

  it('lists the meeting places of the reader’s clubs, once per place', async () => {
    const meeting = { place: { name: 'Corner Café', street: 'Station Road', type: 'café' as const }, day: 0 as const, time: '16:00' };
    await test.db.insert(clubs).values([
      {
        id: 'c-1',
        name: 'Night Shift',
        bookId: 'crime',
        week: 'w',
        due: { kind: 'note', text: '' },
        founder: me,
        meeting,
        openToAnyone: false,
        createdAt: DEMO_NOW,
      },
      {
        id: 'c-2',
        name: 'Day Shift',
        bookId: 'crime',
        week: 'w',
        due: { kind: 'note', text: '' },
        founder: me,
        meeting,
        openToAnyone: false,
        createdAt: DEMO_NOW,
      },
      {
        id: 'c-3',
        name: 'Elsewhere',
        bookId: 'crime',
        week: 'w',
        due: { kind: 'note', text: '' },
        founder: me,
        openToAnyone: false,
        createdAt: DEMO_NOW,
      },
    ]);
    await test.db.insert(clubMembers).values(['c-1', 'c-2', 'c-3'].map((club, i) => ({ club, reader: me, joinedAt: DEMO_NOW + i })));
    expect(await ok('place', 'clubPlaces')).toEqual([
      { clubId: 'c-1', clubName: 'Night Shift', place: meeting.place, day: 0, time: '16:00' },
    ]);
  });
});
