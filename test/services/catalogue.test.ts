import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { blocks, drawers, featured, firstBooks, readingStates, shelfEntries } from '../../src/db/schema';
import { fold } from '../../src/services/catalogue';
import { testApi, type TestApi } from '../support/api';
import { DEMO_NOW } from '../support/context';
import { openTestDb, truncateAll, type TestDb } from '../support/db';
import { insertBook, publishVersion } from '../support/fixtures';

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
  await insertBook(test, 'dracula', { title: 'Dracula', author: 'Bram Stoker', pages: 418, readMinutes: 627, spineTitle: 'Dracula' });
  await insertBook(test, 'crime', { title: 'Crime and Punishment', author: 'Fyodor Dostoevsky', pages: 430, readMinutes: 645 });
  await insertBook(test, 'bovary', { title: 'Madame Bovary', author: 'Gustave Flaubert', pages: 380, readMinutes: 570 });
  await insertBook(test, 'eclair', { title: 'Les Éclairs', author: 'Émile Zola', pages: 380, readMinutes: 500 });
  await insertBook(test, 'amontillado', { title: 'The Cask of Amontillado', author: 'Edgar Allan Poe', pages: 12, readMinutes: 10 });
});

const rpc = <T>(method: string, args: unknown[]) => api.rpc<T>('catalogue', method, args, { token });
const value = async <T>(method: string, args: unknown[]) => {
  const res = await rpc<T>(method, args);
  if (!res.body.ok) throw new Error(`${method}: ${JSON.stringify(res.body)}`);
  return res.body.value;
};

describe('CatalogueRepo (Requirement 9)', () => {
  it('serves a published book with its CDN cover, spine image and text (9.2, 9.3)', async () => {
    await publishVersion(test, 'dracula', {
      hash: 'h1',
      spineUrl: 'https://cdn.test/books/dracula/h1/spine.jpg',
      textUrl: 'https://cdn.test/books/dracula/h1/text.json',
    });
    const book = await value<Record<string, unknown>>('getBook', ['dracula']);
    expect(book).toMatchObject({
      id: 'dracula',
      bundled: true,
      cover: { kind: 'url', uri: 'https://cdn.test/books/dracula/h1/cover.jpg' },
      spine: {
        title: 'Dracula',
        h: 180,
        art: { kind: 'spine', image: { kind: 'url', uri: 'https://cdn.test/books/dracula/h1/spine.jpg' } },
      },
    });
  });

  it('cuts a spine-less book’s Spine from its cover by the Cover_Strip, inked by the strip (9.2)', async () => {
    const strip = { x: 0.85, y: 0.6, zoom: 1.5, aspect: 0.66, cloth: '#eccc49', ink: '#843f0c', label: false };
    await publishVersion(test, 'crime', { hash: 'h2', strip });
    const book = await value<{ bundled: boolean; spine: Record<string, unknown> }>('getBook', ['crime']);
    expect(book.bundled).toBe(false);
    expect(book.spine).toMatchObject({ cloth: '#eccc49', titleColour: '#843f0c', art: { kind: 'cover', strip } });
  });

  it('falls back to the app’s bundled cover before the first Book_Version (decision I32)', async () => {
    expect(await value('getBook', ['bovary'])).toMatchObject({ cover: { kind: 'catalogue', key: 'bovary', ext: 'jpg' }, bundled: false });
  });

  it('serves books in the order asked and refuses unknown ids with not_found', async () => {
    expect((await value<{ id: string }[]>('getBooks', [['crime', 'dracula']])).map((b) => b.id)).toEqual(['crime', 'dracula']);
    expect((await rpc('getBook', ['nope'])).status).toBe(404);
    expect((await rpc('getBooks', [['crime', 'nope']])).status).toBe(404);
  });

  it('searches titles and authors ignoring case and accents, shortest first (9.4)', async () => {
    expect((await value<{ bookId: string }[]>('search', ['ZOLA'])).map((c) => c.bookId)).toEqual(['eclair']);
    expect((await value<{ bookId: string }[]>('search', ['eclairs'])).map((c) => c.bookId)).toEqual(['eclair']);
    expect((await value<{ bookId: string }[]>('search', ['emile'])).map((c) => c.bookId)).toEqual(['eclair']);
    // pages first, then minutes: Les Éclairs and Madame Bovary both have 380 pages
    expect((await value<{ bookId: string }[]>('search', ['a'])).map((c) => c.bookId)).toEqual([
      'amontillado',
      'eclair',
      'bovary',
      'dracula',
      'crime',
    ]);
    expect((await rpc('search', ['  '])).status).toBe(400);
  });

  it('never matches a query across the title and the author', async () => {
    expect(await value('search', ['dracula bram'])).toEqual([]);
  });

  it('gives index cards with the checkpoint count of the pages', async () => {
    expect((await value<unknown[]>('search', ['amontillado']))[0]).toEqual({
      title: 'The Cask of Amontillado',
      author: 'Edgar Allan Poe',
      year: 1900,
      pages: 12,
      readMinutes: 10,
      checkpoints: 1,
      bookId: 'amontillado',
    });
  });

  it('picks the best match: exact title, then title start, then title, then author (UI 57.2)', async () => {
    expect((await value<{ id: string }>('bestMatch', ['DRACULA']))?.id).toBe('dracula');
    expect((await value<{ id: string }>('bestMatch', ['crime and']))?.id).toBe('crime');
    expect((await value<{ id: string }>('bestMatch', ['punishment']))?.id).toBe('crime');
    expect((await value<{ id: string }>('bestMatch', ['stoker']))?.id).toBe('dracula');
    expect(await value('bestMatch', ['zzzz'])).toBeNull();
    expect(await value('bestMatch', [''])).toBeNull();
  });

  it('serves drawers of catalogue books and printed cards, shortest first (UI 33.1)', async () => {
    const printed = { title: 'The Gift of the Magi', author: 'O. Henry', year: 1905, pages: 6, readMinutes: 11, checkpoints: 1 };
    await test.db.insert(drawers).values([
      { id: 'short', variant: 'day', entries: [{ bookId: 'amontillado' }, { card: printed }] },
      { id: 'gothic', variant: 'night', entries: [{ bookId: 'crime' }, { bookId: 'dracula' }] },
    ]);
    expect((await value<{ title: string }[]>('drawer', ['short', 'day'])).map((c) => c.title)).toEqual([
      'The Gift of the Magi',
      'The Cask of Amontillado',
    ]);
    expect((await value<{ bookId: string }[]>('drawer', ['gothic', 'night'])).map((c) => c.bookId)).toEqual(['dracula', 'crime']);
    expect(await value('drawer', ['poetry', 'day'])).toEqual([]);
  });

  it('serves the first-book options in order, and the week’s featured shelf by variant (9.5)', async () => {
    await test.db.insert(firstBooks).values([{ variant: 'night', bookIds: ['amontillado', 'dracula'] }]);
    await test.db.insert(featured).values([
      { variant: 'day', week: '2027-04-05', theme: 'Last week', bookIds: ['crime'] },
      { variant: 'day', week: '2027-04-12', theme: 'This week: long journeys', bookIds: ['bovary', 'eclair'] },
      { variant: 'day', week: '2027-04-19', theme: 'Next week', bookIds: ['dracula'] },
    ]);
    expect((await value<{ id: string }[]>('firstBookOptions', ['night'])).map((b) => b.id)).toEqual(['amontillado', 'dracula']);
    expect(await value('firstBookOptions', ['day'])).toEqual([]);
    const shelf = await value<{ theme: string; books: { id: string }[] }>('featured', ['day']);
    expect({ theme: shelf.theme, ids: shelf.books.map((b) => b.id) }).toEqual({
      theme: 'This week: long journeys',
      ids: ['bovary', 'eclair'],
    });
  });

  it('gives the book’s place on the reader’s shelves (UI 34.3)', async () => {
    await test.db.insert(shelfEntries).values([
      { reader: me, bookId: 'dracula', shelf: 'reading', position: 0, addedAt: DEMO_NOW },
      { reader: me, bookId: 'bovary', shelf: 'upNext', position: 0, addedAt: DEMO_NOW },
      { reader: me, bookId: 'crime', shelf: 'finished', position: 0, addedAt: DEMO_NOW },
    ]);
    await test.db.insert(readingStates).values([
      { reader: me, bookId: 'dracula', furthestPage: 61 },
      { reader: me, bookId: 'crime', furthestPage: 430, finishedOn: '2027-04-02' },
    ]);
    const state = async (id: string) => (await value<{ state: unknown }>('getBookDetail', [id])).state;
    expect(await state('dracula')).toEqual({ kind: 'reading', page: 61 });
    expect(await state('bovary')).toEqual({ kind: 'upNext' });
    expect(await state('crime')).toEqual({ kind: 'finished', finishedOn: '2027-04-02' });
    expect(await state('eclair')).toEqual({ kind: 'catalogue' });
  });

  it('lists who borrowed the book before, oldest first, without blocked readers (UI 34.10)', async () => {
    const other = async (email: string) => {
      const t = await api.signUp(email);
      return (await api.auth.api.getSession({ headers: new Headers({ authorization: `Bearer ${t}` }) }))?.user.id ?? '';
    };
    const [bo, cy, di] = [await other('bo@example.com'), await other('cy@example.com'), await other('di@example.com')];
    await test.db.insert(readingStates).values([
      { reader: bo, bookId: 'dracula', furthestPage: 418, borrowedOn: '2027-01-10', finishedOn: '2027-01-24' },
      { reader: cy, bookId: 'dracula', furthestPage: 90, borrowedOn: '2027-02-01' },
      { reader: di, bookId: 'dracula', furthestPage: 30, borrowedOn: '2027-03-01' },
    ]);
    await test.db.insert(shelfEntries).values({ reader: cy, bookId: 'dracula', shelf: 'reading', position: 0, addedAt: DEMO_NOW });
    await test.db.insert(blocks).values({ blocker: me, blocked: di, at: DEMO_NOW });
    const history = (
      await value<{ borrowHistory: { reader: { id: string }; date: string; outcome: unknown }[] }>('getBookDetail', ['dracula'])
    ).borrowHistory;
    expect(history.map((h) => [h.reader.id, h.date, h.outcome])).toEqual([
      [bo, '2027-01-10', { kind: 'finished', days: 14 }],
      [cy, '2027-02-01', { kind: 'reading', page: 90 }],
    ]);
  });

  it('folds accents, case and spaces', () => {
    expect(fold('  Émile   ZOLA ')).toBe('emile zola');
  });
});
