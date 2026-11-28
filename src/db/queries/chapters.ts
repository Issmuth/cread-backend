/** Chapters of a book's current text (UI 45.1, 50.4), shared by the note, club and reading services. */
import type { BookId } from '@core/domain';
import { and, eq } from 'drizzle-orm';

import { bookVersions, books } from '../schema';
import type { Executor } from './streak';

/** The page each chapter starts on, in order; empty for a book with no published text. */
export async function chapterStarts(q: Executor, bookId: BookId): Promise<number[]> {
  const [row] = await q
    .select({ chapters: bookVersions.chapters })
    .from(books)
    .innerJoin(bookVersions, and(eq(bookVersions.bookId, books.id), eq(bookVersions.hash, books.currentVersion)))
    .where(eq(books.id, bookId));
  return (row?.chapters ?? []).map((c) => c.from);
}

/** The 1-based chapter holding the page: the last chapter starting on or before it, 1 at the least. */
export const chapterOfPage = (starts: readonly number[], page: number): number => Math.max(1, starts.filter((s) => s <= page).length);
