/** Small Database fixtures for service tests: a book row with every required column. */
import type { TestDb } from './db';
import { books } from '../../src/db/schema';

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
    searchText: `book ${id} an author`,
    ...overrides,
  });
}

/** The friendship row of two readers, lower id first. */
export function friendshipRow(x: string, y: string, since: number): { a: string; b: string; since: number } {
  return x < y ? { a: x, b: y, since } : { a: y, b: x, since };
}
