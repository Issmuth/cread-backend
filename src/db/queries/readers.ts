/** Readers as other screens show them (`ReaderSummary`), shared by services. */
import type { ReaderAvatar, ReaderId, ReaderSummary } from '@core/domain';
import { eq, inArray } from 'drizzle-orm';

import { readers } from '../schema';
import type { Executor } from './streak';

/** The reader's world (`readers.world`): `''`, or the tag of the Demo_World they live in. */
export async function worldOf(q: Executor, reader: ReaderId): Promise<string> {
  const [row] = await q.select({ world: readers.world }).from(readers).where(eq(readers.id, reader));
  return row?.world ?? '';
}

/**
 * How another reader sees `avatar`: a stored `self` (a reader with no photo Upload, whose colour face only
 * their own phone draws) shows as the first letter of their name.
 */
export function shownAvatar(name: string, avatar: ReaderAvatar): ReaderAvatar {
  return avatar.kind === 'self' ? { kind: 'letter', letter: (name.trim()[0] ?? '?').toUpperCase() } : avatar;
}

/** The summaries of `ids` that exist, keyed by id; the asking reader sees themself as `self`. */
export async function readerSummaries(q: Executor, ids: readonly ReaderId[], me: ReaderId | null): Promise<Map<ReaderId, ReaderSummary>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const rows = await q
    .select({ id: readers.id, name: readers.name, avatar: readers.avatar })
    .from(readers)
    .where(inArray(readers.id, unique));
  return new Map(
    rows.map((r) => [r.id, { id: r.id, name: r.name, avatar: r.id === me ? { kind: 'self' } : shownAvatar(r.name, r.avatar) }]),
  );
}
