/**
 * CatalogueRepo (Requirement 9; UI Requirements 25, 31, 33, 34, 57.2), ported from the Reference_Implementation
 * (`vendor/cread/src/data/mock/repos/catalogue.ts`) for its orders and answers:
 *
 * - books come from the Catalogue rows with their current Book_Version: covers as `url` refs on the CDN,
 *   Spines through the Shared_Core's `makeSpine` with a spine `url` or the version's Cover_Strip, and
 *   `bundled` when the version has a text (decision I32: before a book's first version, the app's own
 *   bundled cover);
 * - index cards are shortest first: fewest pages, then fewest minutes, ties in stored order;
 * - search and best match fold case and accents (Requirement 9.4).
 */
import type { Repositories } from '@core/data/repositories';
import type {
  BookDetail,
  BookId,
  BookShelfState,
  BorrowRecord,
  CatalogueBook,
  ContentVariant,
  DrawerId,
  FeaturedShelf,
  IndexCard,
  ReaderId,
} from '@core/domain';
import { makeSpine } from '@core/engines/bookArt';
import { daysBetween } from '@core/engines/calendarDay';
import { checkpointCount } from '@core/engines/checkpoints';
import { and, asc, desc, eq, inArray, isNotNull, like, lte, ne } from 'drizzle-orm';

import { LIST_CAPS } from '../db/queries/page';
import { readerSummaries } from '../db/queries/readers';
import { blockedBetween } from '../db/queries/social';
import type { Executor } from '../db/queries/streak';
import { bookVersions, books, drawers, featured, firstBooks, readers, readingStates, shelfEntries } from '../db/schema';
import { RepoError } from '../rpc/errors';
import type { ServiceContext } from './context';
import { localDay } from './zone';

/** Lower case without accents or outer spaces: how titles, authors and queries are compared. */
export function fold(s: string): string {
  return s.normalize('NFD').replace(/\p{M}/gu, '').replace(/\s+/g, ' ').trim().toLowerCase();
}

/** The `books.search_text` of a title and author: never matched across the two by a query. */
export function searchTextOf(title: string, author: string): string {
  return `${fold(title)}\n${fold(author)}`;
}

/** Shortest first: fewest pages, then fewest minutes; equal cards keep their order (UI 33.1, 31.8). */
export function shortestFirst(cards: readonly IndexCard[]): IndexCard[] {
  return cards
    .map((card, i) => ({ card, i }))
    .sort((a, b) => a.card.pages - b.card.pages || a.card.readMinutes - b.card.readMinutes || a.i - b.i)
    .map(({ card }) => card);
}

export function indexCard(b: Pick<CatalogueBook, 'id' | 'title' | 'author' | 'year' | 'pages' | 'readMinutes'>): IndexCard {
  return {
    title: b.title,
    author: b.author,
    year: b.year,
    pages: b.pages,
    readMinutes: b.readMinutes,
    checkpoints: checkpointCount(b.pages),
    bookId: b.id,
  };
}

const BOOK_COLUMNS = {
  id: books.id,
  title: books.title,
  author: books.author,
  surname: books.surname,
  spineTitle: books.spineTitle,
  year: books.year,
  pages: books.pages,
  readMinutes: books.readMinutes,
  description: books.description,
  chapters: books.chapters,
  spineHeight: books.spineHeight,
  cloth: books.cloth,
  titleColour: books.titleColour,
  coverUrl: bookVersions.coverUrl,
  spineUrl: bookVersions.spineUrl,
  strip: bookVersions.strip,
  textUrl: bookVersions.textUrl,
};

type BookRow = {
  [K in keyof typeof BOOK_COLUMNS]:
    (typeof BOOK_COLUMNS)[K]['_']['data'] | (K extends 'coverUrl' | 'spineUrl' | 'strip' | 'textUrl' ? null : never);
};

function toCatalogueBook(r: BookRow): CatalogueBook {
  const cover: CatalogueBook['cover'] =
    r.coverUrl !== null ? { kind: 'url', uri: r.coverUrl } : { kind: 'catalogue', key: r.id, ext: 'jpg' };
  return {
    id: r.id,
    title: r.title,
    author: r.author,
    surname: r.surname,
    year: r.year,
    pages: r.pages,
    readMinutes: r.readMinutes,
    cover,
    spine: makeSpine({
      title: r.spineTitle,
      pages: r.pages,
      h: r.spineHeight,
      colours: [r.cloth, r.titleColour],
      ...(r.spineUrl !== null ? { spine: { kind: 'url', uri: r.spineUrl } } : {}),
      cover,
      ...(r.strip !== null ? { strip: r.strip } : {}),
    }),
    bundled: r.textUrl !== null,
    description: r.description,
    ...(r.chapters !== null ? { chapters: r.chapters } : {}),
  };
}

function bookQuery(q: Executor) {
  return q
    .select(BOOK_COLUMNS)
    .from(books)
    .leftJoin(bookVersions, and(eq(bookVersions.bookId, books.id), eq(bookVersions.hash, books.currentVersion)));
}

/** The Catalogue_Books with these ids, in the order given; `not_found` names the first unknown one. */
export async function loadBooks(q: Executor, ids: readonly BookId[]): Promise<CatalogueBook[]> {
  if (ids.length === 0) return [];
  const rows = await bookQuery(q).where(inArray(books.id, [...new Set(ids)]));
  const byId = new Map(rows.map((r) => [r.id, toCatalogueBook(r as BookRow)]));
  return ids.map((id) => {
    const book = byId.get(id);
    if (book === undefined) throw new RepoError('not_found', `Book "${id}" was not found`);
    return book;
  });
}

async function shelfState(q: Executor, reader: ReaderId, id: BookId): Promise<BookShelfState> {
  const shelves = new Set(
    (
      await q
        .select({ shelf: shelfEntries.shelf })
        .from(shelfEntries)
        .where(and(eq(shelfEntries.reader, reader), eq(shelfEntries.bookId, id)))
    ).map((r) => r.shelf),
  );
  const [state] = await q
    .select({ furthestPage: readingStates.furthestPage, finishedOn: readingStates.finishedOn })
    .from(readingStates)
    .where(and(eq(readingStates.reader, reader), eq(readingStates.bookId, id)));
  // Reading first, then Finished, then Up next, as the Reference_Implementation decides
  if (shelves.has('reading')) return { kind: 'reading', page: state?.furthestPage ?? 0 };
  if (shelves.has('finished')) return { kind: 'finished', finishedOn: state?.finishedOn ?? '' };
  if (shelves.has('upNext')) return { kind: 'upNext' };
  return { kind: 'catalogue' };
}

/** "Borrowed before you" (UI 34.10; decision I34): other readers who borrowed the book, oldest first. */
async function borrowHistory(q: Executor, me: ReaderId, id: BookId, today: string): Promise<BorrowRecord[]> {
  const rows = await q
    .select({
      reader: readingStates.reader,
      borrowedOn: readingStates.borrowedOn,
      finishedOn: readingStates.finishedOn,
      page: readingStates.furthestPage,
      shelf: shelfEntries.shelf,
    })
    .from(readingStates)
    .innerJoin(readers, eq(readers.id, readingStates.reader))
    .leftJoin(shelfEntries, and(eq(shelfEntries.reader, readingStates.reader), eq(shelfEntries.bookId, readingStates.bookId)))
    .where(
      and(
        eq(readingStates.bookId, id),
        ne(readingStates.reader, me),
        isNotNull(readingStates.borrowedOn),
        lte(readingStates.borrowedOn, today),
      ),
    )
    .orderBy(asc(readingStates.borrowedOn), asc(readingStates.reader))
    .limit(10 + 50);
  const hidden = await blockedBetween(q, me);
  const visible = rows.filter((r) => !hidden.has(r.reader)).slice(0, 10);
  const people = await readerSummaries(
    q,
    visible.map((r) => r.reader),
    me,
  );
  return visible.flatMap((r) => {
    const reader = people.get(r.reader);
    if (reader === undefined || r.borrowedOn === null) return [];
    const outcome: BorrowRecord['outcome'] =
      r.finishedOn !== null
        ? { kind: 'finished', days: Math.max(1, daysBetween(r.borrowedOn, r.finishedOn)) }
        : r.shelf === 'reading'
          ? { kind: 'reading', page: r.page }
          : { kind: 'stopped', page: r.page };
    return [{ reader, date: r.borrowedOn, outcome }];
  });
}

export function catalogueService(ctx: ServiceContext): Repositories['catalogue'] {
  const q = ctx.tx;
  return {
    async getBook(id: BookId): Promise<CatalogueBook> {
      const [book] = await loadBooks(q, [id]);
      if (book === undefined) throw new RepoError('not_found', `Book "${id}" was not found`);
      return book;
    },

    getBooks: (ids: readonly BookId[]) => loadBooks(q, ids),

    async getBookDetail(id: BookId): Promise<BookDetail> {
      const [book] = await loadBooks(q, [id]);
      if (book === undefined) throw new RepoError('not_found', `Book "${id}" was not found`);
      if (ctx.reader === null) return { book, state: { kind: 'catalogue' }, borrowHistory: [] };
      const today = localDay(ctx.clock.now(), ctx.zone);
      return { book, state: await shelfState(q, ctx.reader, id), borrowHistory: await borrowHistory(q, ctx.reader, id, today) };
    },

    async firstBookOptions(variant: ContentVariant): Promise<CatalogueBook[]> {
      const [row] = await q.select({ ids: firstBooks.bookIds }).from(firstBooks).where(eq(firstBooks.variant, variant));
      return loadBooks(q, row?.ids ?? []);
    },

    async featured(variant: ContentVariant): Promise<FeaturedShelf> {
      const today = localDay(ctx.clock.now(), ctx.zone);
      // the week's shelf: the latest one that has started
      const [row] = await q
        .select({ theme: featured.theme, ids: featured.bookIds })
        .from(featured)
        .where(and(eq(featured.variant, variant), lte(featured.week, today)))
        .orderBy(desc(featured.week))
        .limit(1);
      return { theme: row?.theme ?? '', books: await loadBooks(q, row?.ids ?? []) };
    },

    async drawer(id: DrawerId, variant: ContentVariant): Promise<IndexCard[]> {
      const [row] = await q
        .select({ entries: drawers.entries })
        .from(drawers)
        .where(and(eq(drawers.id, id), eq(drawers.variant, variant)));
      const entries = row?.entries ?? [];
      const ids = entries.flatMap((e) => ('bookId' in e ? [e.bookId] : []));
      const found = new Map((await loadBooks(q, ids)).map((b) => [b.id, indexCard(b)]));
      return shortestFirst(entries.flatMap((e) => ('card' in e ? [e.card] : [found.get(e.bookId)].filter((c) => c !== undefined))));
    },

    async search(query: string): Promise<IndexCard[]> {
      const folded = fold(query);
      if (folded === '') throw new RepoError('invalid_input', 'The search is empty');
      const pattern = `%${folded.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      const rows = await bookQuery(q)
        .where(like(books.searchText, pattern))
        .orderBy(asc(books.pages), asc(books.readMinutes), asc(books.id))
        .limit(LIST_CAPS.search);
      return shortestFirst(rows.map((r) => indexCard(toCatalogueBook(r as BookRow))));
    },

    async listAll(): Promise<CatalogueBook[]> {
      // every book, oldest published first: the "All books" shelf searches and sorts it on the phone
      const rows = await bookQuery(q).orderBy(asc(books.year), asc(books.title), asc(books.id)).limit(LIST_CAPS.catalogue);
      return rows.map((r) => toCatalogueBook(r as BookRow));
    },

    async bestMatch(query: string): Promise<CatalogueBook | null> {
      const folded = fold(query);
      if (folded === '') return null;
      const pattern = `%${folded.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      const rows = (await bookQuery(q).where(like(books.searchText, pattern)).orderBy(asc(books.id)).limit(200)).map((r) => r as BookRow);
      // the Catalogue holds no ISBNs, so a match is on the title, then the author (Reference_Implementation)
      const pick =
        rows.find((b) => fold(b.title) === folded) ??
        rows.find((b) => fold(b.title).startsWith(folded)) ??
        rows.find((b) => fold(b.title).includes(folded)) ??
        rows.find((b) => fold(b.author).includes(folded));
      return pick === undefined ? null : toCatalogueBook(pick);
    },
  };
}
