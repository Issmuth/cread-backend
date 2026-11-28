/**
 * Book texts for the rules that read them (verifying a written Checkpoint, UI 44.4). The texts live on the
 * CDN under their Book_Version (decision I33); the API fetches the current version's file once and keeps
 * it, keyed by the version, so a re-ingest is picked up and nothing stale is read.
 */
import type { BookId, BundledBook } from '@core/domain';
import { and, eq, isNotNull } from 'drizzle-orm';

import type { Db, Tx } from '../db/client';
import { bookVersions, books } from '../db/schema';

export type BookTextLoader = (q: Db | Tx, bookId: BookId) => Promise<BundledBook | null>;

/** The current text's URL, or null for a book with no published text. */
async function currentTextUrl(q: Db | Tx, bookId: BookId): Promise<string | null> {
  const [row] = await q
    .select({ url: bookVersions.textUrl })
    .from(books)
    .innerJoin(bookVersions, and(eq(bookVersions.bookId, books.id), eq(bookVersions.hash, books.currentVersion)))
    .where(and(eq(books.id, bookId), isNotNull(bookVersions.textUrl)));
  return row?.url ?? null;
}

/** Fetches texts from the CDN, keeping the most recent `keep` versions in memory. */
export function cdnBookTexts(fetchText: (url: string) => Promise<unknown> = defaultFetch, keep = 12): BookTextLoader {
  const cache = new Map<string, BundledBook>();
  return async (q, bookId) => {
    const url = await currentTextUrl(q, bookId);
    if (url === null) return null;
    const hit = cache.get(url);
    if (hit !== undefined) return hit;
    const book = (await fetchText(url)) as BundledBook;
    cache.set(url, book);
    while (cache.size > keep) cache.delete(cache.keys().next().value as string);
    return book;
  };
}

async function defaultFetch(url: string): Promise<unknown> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`The book text at ${url} answered ${res.status}`);
  return res.json();
}
