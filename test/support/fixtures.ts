/** Small Database fixtures for service tests: books with every required column, versions, friendships. */
import { eq } from 'drizzle-orm';

import { bookVersions, books } from '../../src/db/schema';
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
