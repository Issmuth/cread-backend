/** Readers as other screens show them (`ReaderSummary`), shared by services. */
import type { ReaderId, ReaderSummary } from '@core/domain';
import { inArray } from 'drizzle-orm';

import { readers } from '../schema';
import type { Executor } from './streak';

/** The summaries of `ids` that exist, keyed by id; the asking reader sees themself as `self`. */
export async function readerSummaries(q: Executor, ids: readonly ReaderId[], me: ReaderId | null): Promise<Map<ReaderId, ReaderSummary>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const rows = await q
    .select({ id: readers.id, name: readers.name, avatar: readers.avatar })
    .from(readers)
    .where(inArray(readers.id, unique));
  return new Map(rows.map((r) => [r.id, { id: r.id, name: r.name, avatar: r.id === me ? { kind: 'self' } : r.avatar }]));
}
