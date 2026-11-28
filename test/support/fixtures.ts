/** Small Database fixtures for service tests: books with every required column, versions, friendships. */
import type { BundledBook } from '@core/domain';
import { eq } from 'drizzle-orm';

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { bookVersions, books } from '../../src/db/schema';
import { memoryObjectStore } from '../../src/storage/objectStore';
import { publishBook } from '../../tools/ingest/publish';
import { searchTextOf } from '../../src/services/catalogue';
import type { TestDb } from './db';

export async function insertBook(test: TestDb, id: string, overrides: Partial<typeof books.$inferInsert> = {}): Promise<void> {
  await test.db.insert(books).values({
    id,
    title: `Book ${id}`,
    author: 'An Author',
    surname: 'Author',
    spineTitle: `Book ${id}`,
    year: 1900,
    pages: 200,
    readMinutes: 300,
    description: 'A book.',
    spineHeight: 180,
    cloth: '#5a3b2e',
    titleColour: '#f3ead8',
    ...overrides,
    searchText: searchTextOf(overrides.title ?? `Book ${id}`, overrides.author ?? 'An Author'),
  });
}

/** Publishes a Book_Version row for a book and points the book at it. */
export async function publishVersion(
  test: TestDb,
  bookId: string,
  version: Partial<typeof bookVersions.$inferInsert> & { hash: string },
): Promise<void> {
  await test.db
    .insert(bookVersions)
    .values({ bookId, coverUrl: `https://cdn.test/books/${bookId}/${version.hash}/cover.jpg`, publishedAt: 0, ...version });
  await test.db.update(books).set({ currentVersion: version.hash }).where(eq(books.id, bookId));
}

/** The friendship row of two readers, lower id first. */
export function friendshipRow(x: string, y: string, since: number): { a: string; b: string; since: number } {
  return x < y ? { a: x, b: y, since } : { a: y, b: x, since };
}

/** Publishes the vendored app's Crime and Punishment: its text, chapters and automatic Checkpoints. */
export async function publishCrime(test: TestDb): Promise<void> {
  const text = JSON.parse(readFileSync(resolve(process.cwd(), 'vendor/cread/src/books/generated/crime.json'), 'utf8')) as BundledBook;
  await publishBook(
    { db: test.db, store: memoryObjectStore(), cdnBase: 'https://cdn.test', now: () => 0 },
    {
      meta: {
        id: 'crime',
        title: 'Crime and Punishment',
        author: 'Fyodor Dostoevsky',
        surname: 'Dostoevsky',
        spineTitle: 'Crime and Punishment',
        year: 1866,
        pages: 430,
        readMinutes: 645,
        description: '',
        spineHeight: 144,
        cloth: '#b56a46',
        titleColour: '#f5eedc',
      },
      text,
      cover: Buffer.from('c'),
    },
  );
}
