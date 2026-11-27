/**
 * The Ingest_Tool's first run over the vendored app (Requirements 9.5, 10.6): every catalogue book
 * published, the bundled texts with them, the shelves imported, and a second run changing nothing.
 */
import { resolve } from 'node:path';

import { isNotNull } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { bookVersions, books, drawers } from '../../src/db/schema';
import { memoryObjectStore } from '../../src/storage/objectStore';
import { importCatalogue, readExport, type CatalogueExport, type ImportReport } from '../../tools/ingest/catalogue';
import { testApi, type TestApi } from '../support/api';
import { DEMO_NOW } from '../support/context';
import { openTestDb, type TestDb } from '../support/db';

const APP = resolve(process.cwd(), 'vendor/cread');

let test: TestDb;
let api: TestApi;
let data: CatalogueExport;
let first: ImportReport;
let second: ImportReport;
let store: ReturnType<typeof memoryObjectStore>;
let token: string;

beforeAll(async () => {
  test = await openTestDb();
  api = testApi(test);
  store = memoryObjectStore();
  data = await readExport(APP);
  const deps = { db: test.db, store, cdnBase: 'https://cdn.test', now: () => DEMO_NOW };
  first = await importCatalogue(deps, { appRoot: APP });
  second = await importCatalogue(deps, { appRoot: APP });
  token = await api.signUp('ada@example.com');
}, 600_000);
afterAll(async () => {
  await test.close();
});

describe('importing the app’s catalogue (Requirement 10.6)', () => {
  it('publishes the 64 books, refusing none', () => {
    expect(first.refused).toEqual([]);
    expect(first.published).toHaveLength(64);
    expect(data.books).toHaveLength(64);
  });

  it('publishes the 10 bundled texts and the pictured spines with them', async () => {
    expect(await test.db.select({ id: bookVersions.bookId }).from(bookVersions).where(isNotNull(bookVersions.textUrl))).toHaveLength(10);
    const pictured = data.books.filter((b) => b.pictured).length;
    expect(await test.db.select({ id: bookVersions.bookId }).from(bookVersions).where(isNotNull(bookVersions.spineUrl))).toHaveLength(
      pictured,
    );
    // every spine-less book got its Cover_Strip
    expect(await test.db.select({ id: bookVersions.bookId }).from(bookVersions).where(isNotNull(bookVersions.strip))).toHaveLength(
      64 - pictured,
    );
  });

  it('is idempotent: a second run changes nothing', async () => {
    expect(second).toEqual({ published: [], unchanged: data.books.map((b) => b.id), metadata: [], refused: [] });
    expect(await test.db.select().from(bookVersions)).toHaveLength(64);
  });

  it('imports the drawers, featured shelves and first-book options', async () => {
    expect(await test.db.select().from(drawers)).toHaveLength(12);
    const gothic = await api.rpc<{ bookId: string }[]>('catalogue', 'drawer', ['gothic', 'day'], { token });
    const ids = gothic.body.ok ? gothic.body.value.map((c) => c.bookId) : [];
    expect(ids.sort()).toEqual(
      [...(data.drawers.find((d) => d.id === 'gothic' && d.variant === 'day')?.entries ?? [])]
        .map((e) => ('bookId' in e ? e.bookId : ''))
        .sort(),
    );
    const first3 = await api.rpc<{ id: string }[]>('catalogue', 'firstBookOptions', ['day'], { token });
    expect(first3.body.ok ? first3.body.value.map((b) => b.id) : []).toEqual(['happyprince', 'ripvanwinkle', 'peterrabbit']);
    const shelf = await api.rpc<{ theme: string; books: unknown[] }>('catalogue', 'featured', ['day'], { token });
    expect(shelf.body).toMatchObject({ ok: true, value: { theme: 'This week: long journeys and the people who take them' } });
  });

  it('serves the imported books as the app shows them', async () => {
    const crime = await api.rpc('catalogue', 'getBook', ['crime'], { token });
    expect(crime.body).toMatchObject({
      ok: true,
      value: {
        id: 'crime',
        title: 'Crime and Punishment',
        pages: 430,
        bundled: true,
        spine: { title: 'Crime and Punishment', art: { kind: 'spine' } },
      },
    });
    const search = await api.rpc<{ bookId: string }[]>('catalogue', 'search', ['drac'], { token });
    expect(search.body.ok ? search.body.value.map((c) => c.bookId) : []).toContain('dracula');
    expect((await test.db.select().from(books)).length).toBe(64);
  });
});
