/**
 * Book texts for the rules that read them (verifying a written Checkpoint, UI 44.4). The texts live on the
 * CDN under their Book_Version (decision I33); the API fetches the current version's file once and keeps
 * it, keyed by the version, so a re-ingest is picked up and nothing stale is read. Calls that need the same
 * text at once share one fetch, and a failed fetch is not tried again for 30 seconds, so a cold start or a
 * CDN outage does not send every request to the CDN (decision I75).
 */
import type { BookId, BundledBook } from '@core/domain';
import { and, eq, isNotNull } from 'drizzle-orm';

import type { Db, Tx } from '../db/client';
import { bookVersions, books } from '../db/schema';
import { systemClock } from '../services/clock';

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

export const RETRY_FAILED_TEXT_MS = 30_000;

/**
 * A text by its URL: kept once fetched (the most recent `keep`), one fetch shared by calls that ask at
 * once, and a failure answered again without a fetch for 30 seconds.
 */
export function sharedTextFetcher(
  fetchText: (url: string) => Promise<unknown>,
  keep = 12,
  now: () => number = () => systemClock.now(),
): (url: string) => Promise<BundledBook> {
  const cache = new Map<string, BundledBook>();
  const inFlight = new Map<string, Promise<BundledBook>>();
  const failed = new Map<string, { at: number; error: unknown }>();
  return async (url) => {
    const hit = cache.get(url);
    if (hit !== undefined) return hit;
    const failure = failed.get(url);
    if (failure !== undefined && now() - failure.at < RETRY_FAILED_TEXT_MS) throw failure.error;
    let pending = inFlight.get(url);
    if (pending === undefined) {
      pending = (async () => (await fetchText(url)) as BundledBook)();
      inFlight.set(url, pending);
      pending
        .then((book) => {
          cache.set(url, book);
          failed.delete(url);
          while (cache.size > keep) cache.delete(cache.keys().next().value as string);
        })
        .catch((error: unknown) => void failed.set(url, { at: now(), error }))
        .finally(() => inFlight.delete(url));
    }
    return pending;
  };
}

/** Fetches texts from the CDN, keeping the most recent `keep` versions in memory. */
export function cdnBookTexts(fetchText: (url: string) => Promise<unknown> = defaultFetch, keep = 12): BookTextLoader {
  const get = sharedTextFetcher(fetchText, keep);
  return async (q, bookId) => {
    const url = await currentTextUrl(q, bookId);
    return url === null ? null : get(url);
  };
}

async function defaultFetch(url: string): Promise<unknown> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`The book text at ${url} answered ${res.status}`);
  return res.json();
}
