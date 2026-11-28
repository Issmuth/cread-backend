import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import type { BundledBook } from '@core/domain';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { mountBookText } from '../../src/api/books';
import { bookVersions, books, checkpoints } from '../../src/db/schema';
import { IMMUTABLE, memoryObjectStore } from '../../src/storage/objectStore';
import { buildHash, publishBook, type BookBuild, type PublishDeps } from '../../tools/ingest/publish';
import { testApi, type TestApi } from '../support/api';
import { DEMO_NOW } from '../support/context';
import { openTestDb, truncateAll, type TestDb } from '../support/db';

const CDN = 'https://cdn.test';
const TEXT: BundledBook = {
  id: 'amontillado',
  gutenbergId: 1063,
  paragraphs: ['The thousand injuries of Fortunato.'],
  headings: [],
  canonicalOffsets: [0, 'The thousand injuries of Fortunato.'.length],
};

const build = (overrides: Partial<BookBuild> = {}): BookBuild => ({
  meta: {
    id: 'amontillado',
    title: 'The Cask of Amontillado',
    author: 'Edgar Allan Poe',
    surname: 'Poe',
    spineTitle: 'Amontillado',
    year: 1846,
    pages: 12,
    readMinutes: 10,
    description: 'A revenge in the catacombs.',
    spineHeight: 120,
    cloth: '#d4cac9',
    titleColour: '#4e2728',
  },
  text: TEXT,
  cover: Buffer.from('cover-v1'),
  strip: { x: 0.093, y: 0.633, zoom: 1.5, aspect: 0.6656, cloth: '#d4cac9', ink: '#4e2728', label: true },
  ...overrides,
});

let test: TestDb;
let api: TestApi;
let store: ReturnType<typeof memoryObjectStore>;
let deps: PublishDeps;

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
  store = memoryObjectStore();
  deps = { db: test.db, store, cdnBase: CDN, now: () => DEMO_NOW };
});

const current = async () =>
  (await test.db.select({ v: books.currentVersion, title: books.title }).from(books).where(eq(books.id, 'amontillado')))[0];

describe('publishing Book_Versions (Requirements 10.4, 10.5, 11.1)', () => {
  it('writes the files under the content hash with immutable caching, then points the book at them', async () => {
    const result = await publishBook(deps, build());
    expect(result).toEqual({ status: 'published', hash: buildHash(build()) });
    expect([...store.objects.keys()].sort()).toEqual([
      `books/amontillado/${result.hash}/cover.jpg`,
      `books/amontillado/${result.hash}/text.json`,
    ]);
    for (const object of store.objects.values()) expect(object.cacheControl).toBe(IMMUTABLE);
    expect(JSON.parse(store.objects.get(`books/amontillado/${result.hash}/text.json`)?.body.toString() ?? '')).toEqual(TEXT);
    expect(await current()).toEqual({ v: result.hash, title: 'The Cask of Amontillado' });
  });

  it('serves the published book through the CatalogueRepo', async () => {
    const { hash } = await publishBook(deps, build());
    const token = await api.signUp('ada@example.com');
    const res = await api.rpc('catalogue', 'getBook', ['amontillado'], { token });
    expect(res.body).toMatchObject({
      ok: true,
      value: {
        bundled: true,
        cover: { kind: 'url', uri: `${CDN}/books/amontillado/${hash}/cover.jpg` },
        spine: { art: { kind: 'cover' } },
      },
    });
  });

  it('changes nothing for an unchanged book', async () => {
    await publishBook(deps, build());
    const before = store.objects.size;
    store.failNextPut = new Error('no writes expected');
    expect((await publishBook(deps, build())).status).toBe('unchanged');
    expect(store.objects.size).toBe(before);
    expect(await test.db.select().from(bookVersions)).toHaveLength(1);
  });

  it('updates the row alone when only the metadata changed', async () => {
    const first = await publishBook(deps, build());
    const renamed = build({ meta: { ...build().meta, title: 'The Cask' } });
    expect(await publishBook(deps, renamed)).toEqual({ status: 'metadata', hash: first.hash });
    expect(await current()).toEqual({ v: first.hash, title: 'The Cask' });
  });

  it('publishes a new build beside the old one, whose files stay for readers mid-download', async () => {
    const first = await publishBook(deps, build());
    const second = await publishBook(deps, build({ cover: Buffer.from('cover-v2'), spine: Buffer.from('spine') }));
    expect(second.hash).not.toBe(first.hash);
    expect(store.objects.has(`books/amontillado/${first.hash}/cover.jpg`)).toBe(true);
    expect(store.objects.has(`books/amontillado/${second.hash}/spine.jpg`)).toBe(true);
    expect((await current())?.v).toBe(second.hash);
  });

  it('keeps serving the old version when a file of the new one fails to upload', async () => {
    const first = await publishBook(deps, build());
    store.failNextPut = new Error('R2 is down');
    await expect(publishBook(deps, build({ cover: Buffer.from('cover-v2') }))).rejects.toThrow('R2 is down');
    expect((await current())?.v).toBe(first.hash);
    expect(await test.db.select().from(bookVersions)).toHaveLength(1);
  });
});

describe('the text’s chapters and automatic Checkpoints (UI 41.1, 45.1)', () => {
  it('stores them with the version and keeps the Checkpoint ids on a re-publish', async () => {
    const crime = JSON.parse(readFileSync(resolve(process.cwd(), 'vendor/cread/src/books/generated/crime.json'), 'utf8')) as BundledBook;
    const real = build({ text: crime, meta: { ...build().meta, id: 'crime', pages: 430 } });
    await publishBook(deps, real);
    const [version] = await test.db.select({ chapters: bookVersions.chapters }).from(bookVersions);
    expect(version?.chapters?.length).toBeGreaterThan(30);
    expect(version?.chapters?.[0]?.from).toBeGreaterThanOrEqual(1);
    const auto = await test.db.select({ id: checkpoints.id, page: checkpoints.page }).from(checkpoints);
    expect(auto.length).toBeGreaterThan(15);
    expect(auto.every((c) => c.id.startsWith('crime:auto:'))).toBe(true);
    await publishBook(deps, { ...real, cover: Buffer.from('cover-v2') });
    expect((await test.db.select({ id: checkpoints.id }).from(checkpoints)).map((c) => c.id).sort()).toEqual(auto.map((c) => c.id).sort());
  });
});

describe('GET /books/{id}/text (decision I33)', () => {
  it('redirects to the current text, uncached, and answers 404 for a book without one', async () => {
    const app = new Hono();
    mountBookText(app, test.db);
    const { hash } = await publishBook(deps, build());
    const res = await app.request('/books/amontillado/text', { redirect: 'manual' });
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(`${CDN}/books/amontillado/${hash}/text.json`);
    expect(res.headers.get('cache-control')).toBe('no-cache');
    await publishBook(deps, { ...build({ meta: { ...build().meta, id: 'bovary' } }), text: undefined } as BookBuild);
    expect((await app.request('/books/bovary/text')).status).toBe(404);
    expect((await app.request('/books/nope/text')).status).toBe(404);
  });
});
