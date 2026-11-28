/**
 * Place search (Requirement 23; UI Requirement 60.12) behind one interface, so the places service chosen
 * in open question 3 is one adapter. Until then the venues table answers, matching as the
 * Reference_Implementation does: the query, trimmed and ignoring case, in the place's name, street and type
 * joined by spaces; an empty query lists every place. Answers are kept 24 hours per query (decision I59).
 */
import type { PublicPlace } from '@core/domain';
import { asc, eq } from 'drizzle-orm';

import type { Executor } from '../db/queries/streak';
import { placeCache, venues } from '../db/schema';

export interface PlaceSearch {
  search(q: Executor, query: string): Promise<PublicPlace[]>;
}

/** How long a query's answer is kept. */
export const PLACE_CACHE_MS = 24 * 60 * 60 * 1000;

export const venueSearch: PlaceSearch = {
  async search(q, query) {
    const s = query.trim().toLowerCase();
    const rows = await q.select().from(venues).orderBy(asc(venues.name));
    return rows
      .filter((v) => s === '' || [v.name, v.street, v.type].join(' ').toLowerCase().includes(s))
      .map((v) => ({ name: v.name, street: v.street, type: v.type }));
  },
};

/** Keeps each query's answer for 24 hours in the place cache, asking the provider only when it is older. */
export function cachedPlaceSearch(provider: PlaceSearch, now: () => number): PlaceSearch {
  return {
    async search(q, query) {
      const key = query.trim().toLowerCase();
      const [hit] = await q.select().from(placeCache).where(eq(placeCache.query, key));
      if (hit !== undefined && now() - hit.at < PLACE_CACHE_MS) return hit.results;
      const results = await provider.search(q, key);
      await q
        .insert(placeCache)
        .values({ query: key, results, at: now() })
        .onConflictDoUpdate({ target: placeCache.query, set: { results, at: now() } });
      return results;
    },
  };
}
