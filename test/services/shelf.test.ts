import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { readingStates } from '../../src/db/schema';
import { testApi, type TestApi } from '../support/api';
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
  for (const id of ['crime', 'dracula', 'emma', 'oz']) await insertBook(test, id);
});

const shelf = async <T>(method: string, args: unknown[]) => {
  const res = await api.rpc<T>('shelf', method, args, { token });
  if (!res.body.ok) throw new Error(`${method}: ${JSON.stringify(res.body)}`);
  return res.body.value;
};

describe('ShelfRepo (Requirements 12.1; UI 25.7, 27.6, 33.4, 45.9)', () => {
  it('starts with empty shelves', async () => {
    expect(await shelf('getLibrary', ['day'])).toEqual({ reading: [], finished: [], upNext: [] });
  });

  it('puts a new book first on Reading, once, and dates the borrow (UI 27.6)', async () => {
    await shelf('addToReading', ['crime']);
    await shelf('addToReading', ['dracula']);
    expect((await shelf<{ reading: string[] }>('addToReading', ['crime'])).reading).toEqual(['crime', 'dracula']);
    const [state] = await test.db
      .select()
      .from(readingStates)
      .where(and(eq(readingStates.reader, me), eq(readingStates.bookId, 'dracula')));
    expect(state).toMatchObject({ furthestPage: 0, borrowedOn: '2027-04-13' });
  });

  it('adds to Up next by day and by night, last, once, and takes it off both (UI 33.4, 34.5)', async () => {
    await shelf('addToUpNext', ['emma']);
    await shelf('addToUpNext', ['oz']);
    expect((await shelf<{ upNext: string[] }>('addToUpNext', ['emma'])).upNext).toEqual(['emma', 'oz']);
    expect((await shelf<{ upNext: string[] }>('getLibrary', ['night'])).upNext).toEqual(['emma', 'oz']);
    await shelf('removeFromUpNext', ['emma']);
    expect((await shelf<{ upNext: string[] }>('getLibrary', ['night'])).upNext).toEqual(['oz']);
  });

  it('takes a book off Up next, by day and by night, when it is started (UI review, 30 Nov)', async () => {
    await shelf('addToUpNext', ['emma']);
    await shelf('addToUpNext', ['oz']);
    const started = await shelf<{ reading: string[]; upNext: string[] }>('addToReading', ['emma']);
    expect(started.reading).toEqual(['emma']);
    expect(started.upNext).toEqual(['oz']);
    expect((await shelf<{ upNext: string[] }>('getLibrary', ['night'])).upNext).toEqual(['oz']);
  });

  it('moves a finished book from Reading to the end of Finished, dated today (UI 45.9)', async () => {
    await shelf('addToReading', ['crime']);
    await shelf('markFinished', ['dracula']);
    expect(await shelf('markFinished', ['crime'])).toEqual({ bookId: 'crime', finishedOn: '2027-04-13' });
    expect(await shelf('getLibrary', ['day'])).toEqual({
      reading: [],
      finished: [
        { bookId: 'dracula', finishedOn: '2027-04-13' },
        { bookId: 'crime', finishedOn: '2027-04-13' },
      ],
      upNext: [],
    });
  });

  it('keeps a finished book on Finished when it is started again (UI 25.7)', async () => {
    await shelf('markFinished', ['crime']);
    const library = await shelf<{ reading: string[]; finished: { bookId: string }[] }>('addToReading', ['crime']);
    expect(library.reading).toEqual(['crime']);
    expect(library.finished.map((f) => f.bookId)).toEqual(['crime']);
  });

  it('refuses an unknown book with not_found', async () => {
    for (const method of ['addToReading', 'addToUpNext', 'removeFromUpNext', 'markFinished']) {
      expect((await api.rpc('shelf', method, ['nope'], { token })).status).toBe(404);
    }
  });

  it('tells the reader’s phones to refetch the shelves', async () => {
    await shelf('addToUpNext', ['oz']);
    expect(api.published).toContainEqual({ readers: [me], areas: ['shelf', 'catalogue'] });
  });
});
