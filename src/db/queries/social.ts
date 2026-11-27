/** Who a reader can see: friends, blocks and deleted readers (Requirements 7.4, 20.3), shared by services. */
import type { ReaderId } from '@core/domain';
import { and, eq, isNull, or } from 'drizzle-orm';

import { blocks, friendships, readers } from '../schema';
import type { Executor } from './streak';

/** Readers blocked by `reader` or blocking them: hidden both ways. */
export async function blockedBetween(q: Executor, reader: ReaderId): Promise<Set<ReaderId>> {
  const rows = await q
    .select({ blocker: blocks.blocker, blocked: blocks.blocked })
    .from(blocks)
    .where(or(eq(blocks.blocker, reader), eq(blocks.blocked, reader)));
  return new Set(rows.map((r) => (r.blocker === reader ? r.blocked : r.blocker)));
}

/** The reader's friends: not blocked either way and not deleted. */
export async function friendIds(q: Executor, reader: ReaderId): Promise<ReaderId[]> {
  const rows = await q
    .select({ a: friendships.a, b: friendships.b, deletedAt: readers.deletedAt })
    .from(friendships)
    .innerJoin(
      readers,
      or(and(eq(friendships.a, reader), eq(readers.id, friendships.b)), and(eq(friendships.b, reader), eq(readers.id, friendships.a))),
    )
    .where(and(or(eq(friendships.a, reader), eq(friendships.b, reader)), isNull(readers.deletedAt)));
  const hidden = await blockedBetween(q, reader);
  return rows.map((r) => (r.a === reader ? r.b : r.a)).filter((id) => !hidden.has(id));
}
