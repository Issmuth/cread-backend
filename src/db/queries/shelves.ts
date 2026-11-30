/**
 * The reader's shelves (UI Requirements 25.7, 27.6, 31, 33.4, 45.9), shared by the shelf, reading and
 * club services. Reading is most recently read first, Finished oldest first, Up next in the order books
 * were added, one list by day and one by night (decision I41).
 */
import type { BookId, ContentVariant, FinishedBook, ISODate, Library, ReaderId } from '@core/domain';
import { and, asc, eq, max, min, sql } from 'drizzle-orm';

import { books, readingStates, shelfEntries, type ShelfVariant } from '../schema';
import { RepoError } from '../../rpc/errors';
import type { Executor } from './streak';

/** Refuses a book the Catalogue does not hold. */
export async function requireBook(q: Executor, bookId: BookId): Promise<{ pages: number }> {
  const [row] = await q.select({ pages: books.pages }).from(books).where(eq(books.id, bookId));
  if (row === undefined) throw new RepoError('not_found', `Book "${bookId}" was not found`);
  return row;
}

export async function loadLibrary(q: Executor, reader: ReaderId, variant: ContentVariant): Promise<Library> {
  const rows = await q
    .select({ bookId: shelfEntries.bookId, shelf: shelfEntries.shelf, variant: shelfEntries.variant, finishedOn: readingStates.finishedOn })
    .from(shelfEntries)
    .leftJoin(readingStates, and(eq(readingStates.reader, shelfEntries.reader), eq(readingStates.bookId, shelfEntries.bookId)))
    .where(eq(shelfEntries.reader, reader))
    .orderBy(asc(shelfEntries.position), asc(shelfEntries.addedAt), asc(shelfEntries.bookId));
  return {
    reading: rows.filter((r) => r.shelf === 'reading').map((r) => r.bookId),
    finished: rows.filter((r) => r.shelf === 'finished').map((r): FinishedBook => ({ bookId: r.bookId, finishedOn: r.finishedOn ?? '' })),
    upNext: rows.filter((r) => r.shelf === 'upNext' && r.variant === variant).map((r) => r.bookId),
  };
}

async function edge(
  q: Executor,
  reader: ReaderId,
  shelf: 'reading' | 'finished' | 'upNext',
  variant: ShelfVariant,
  end: 'first' | 'last',
): Promise<number> {
  const [row] = await q
    .select({ v: end === 'first' ? min(shelfEntries.position) : max(shelfEntries.position) })
    .from(shelfEntries)
    .where(and(eq(shelfEntries.reader, reader), eq(shelfEntries.shelf, shelf), eq(shelfEntries.variant, variant)));
  const v = row?.v ?? null;
  return v === null ? 0 : end === 'first' ? v - 1 : v + 1;
}

/** The reader's place in a book, made blank when they have none. */
export async function ensureReadingState(q: Executor, reader: ReaderId, bookId: BookId): Promise<void> {
  await q.insert(readingStates).values({ reader, bookId }).onConflictDoNothing();
}

/** Puts the book first on Reading (or moves it there), keeping any Finished entry; dates the borrow once. */
export async function putOnReading(q: Executor, reader: ReaderId, bookId: BookId, today: ISODate, now: number): Promise<void> {
  await ensureReadingState(q, reader, bookId);
  await q
    .update(readingStates)
    .set({ borrowedOn: sql`coalesce(${readingStates.borrowedOn}, ${today})` })
    .where(and(eq(readingStates.reader, reader), eq(readingStates.bookId, bookId)));
  await moveToFrontOfReading(q, reader, bookId, now, true);
  // a book started is no longer waiting: it leaves Up next, day and night (UI review, 30 Nov)
  await removeFromUpNext(q, reader, bookId);
}

/** Moves a book already on Reading to its front (the shelf is most recently read first, UI 27.6). */
export async function moveToFrontOfReading(q: Executor, reader: ReaderId, bookId: BookId, now: number, add = false): Promise<void> {
  const position = await edge(q, reader, 'reading', 'all', 'first');
  if (add) {
    await q
      .insert(shelfEntries)
      .values({ reader, bookId, shelf: 'reading', variant: 'all', position, addedAt: now })
      .onConflictDoUpdate({
        target: [shelfEntries.reader, shelfEntries.shelf, shelfEntries.variant, shelfEntries.bookId],
        set: { position },
      });
    return;
  }
  await q
    .update(shelfEntries)
    .set({ position })
    .where(and(eq(shelfEntries.reader, reader), eq(shelfEntries.shelf, 'reading'), eq(shelfEntries.bookId, bookId)));
}

export async function addToUpNext(q: Executor, reader: ReaderId, bookId: BookId, now: number): Promise<void> {
  for (const variant of ['day', 'night'] as const) {
    const position = await edge(q, reader, 'upNext', variant, 'last');
    await q.insert(shelfEntries).values({ reader, bookId, shelf: 'upNext', variant, position, addedAt: now }).onConflictDoNothing();
  }
}

export async function removeFromUpNext(q: Executor, reader: ReaderId, bookId: BookId): Promise<void> {
  await q
    .delete(shelfEntries)
    .where(and(eq(shelfEntries.reader, reader), eq(shelfEntries.shelf, 'upNext'), eq(shelfEntries.bookId, bookId)));
}

/** Moves the book off Reading and onto the end of Finished, dated today (UI 45.9). */
export async function markFinished(q: Executor, reader: ReaderId, bookId: BookId, today: ISODate, now: number): Promise<FinishedBook> {
  await q
    .delete(shelfEntries)
    .where(and(eq(shelfEntries.reader, reader), eq(shelfEntries.bookId, bookId), sql`${shelfEntries.shelf} in ('reading', 'finished')`));
  const position = await edge(q, reader, 'finished', 'all', 'last');
  await q.insert(shelfEntries).values({ reader, bookId, shelf: 'finished', variant: 'all', position, addedAt: now });
  await ensureReadingState(q, reader, bookId);
  await q
    .update(readingStates)
    .set({ finishedOn: today })
    .where(and(eq(readingStates.reader, reader), eq(readingStates.bookId, bookId)));
  return { bookId, finishedOn: today };
}
