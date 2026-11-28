/**
 * The feed writer (Requirement 20.2; decision I57): Feed_Items from real events, each written once by an
 * id that names the event:
 *
 * - a part of a book finished, when a page turn crosses the part's last page;
 * - a streak milestone (7, 14, 30, 50, 100, 200 or 365 days), when a lit day reaches it;
 * - rereading for a Checkpoint, on a miss, once a Local_Day per Checkpoint.
 *
 * Each item carries the actor's pages that day. Who sees an item is decided when the feed is read
 * (`feedAudience`): friends and club mates, without blocked or deleted readers, and nobody's whose
 * "Show my page to friends" is off.
 */
import type { BookId, FeedEvent, ISODate, ReaderId } from '@core/domain';
import { and, eq, inArray, sql } from 'drizzle-orm';

import { pagesOn } from '../db/queries/daily';
import { blockedBetween, friendIds } from '../db/queries/social';
import type { Executor } from '../db/queries/streak';
import { bookVersions, books, clubMembers, feedItems, readers, settings } from '../db/schema';

/** The streak lengths that make a Feed_Item. */
export const STREAK_MILESTONES: readonly number[] = [7, 14, 30, 50, 100, 200, 365];

async function addFeedItem(q: Executor, id: string, actor: ReaderId, event: FeedEvent, at: number, day: ISODate): Promise<boolean> {
  const rows = await q
    .insert(feedItems)
    .values({ id, actor, event, pagesToday: await pagesOn(q, actor, day), at })
    .onConflictDoNothing()
    .returning({ id: feedItems.id });
  return rows.length > 0;
}

/** The parts of the book whose last page the turn from `before` to `after` crossed. */
export async function partsFinished(q: Executor, bookId: BookId, before: number, after: number): Promise<number[]> {
  const [row] = await q
    .select({ parts: bookVersions.parts })
    .from(books)
    .innerJoin(bookVersions, and(eq(bookVersions.bookId, books.id), eq(bookVersions.hash, books.currentVersion)))
    .where(eq(books.id, bookId));
  // a contents page lists the parts as headings on one page: a part that spans no page is not one
  const real = (row?.parts ?? []).filter((p) => p.to > p.from);
  return real.flatMap((p, i) => (p.to > before && p.to <= after ? [i + 1] : []));
}

/** Writes the events of a page turn: parts finished and a streak milestone reached. Returns how many. */
export async function writeTurnEvents(
  q: Executor,
  actor: ReaderId,
  turn: { bookId: BookId; before: number; after: number; streakBefore: number; streakAfter: number; at: number; day: ISODate },
): Promise<number> {
  let written = 0;
  for (const part of await partsFinished(q, turn.bookId, turn.before, turn.after)) {
    if (
      await addFeedItem(
        q,
        `feed-part-${actor}-${turn.bookId}-${part}`,
        actor,
        { kind: 'finishedPart', part, bookId: turn.bookId },
        turn.at,
        turn.day,
      )
    )
      written += 1;
  }
  const milestone = STREAK_MILESTONES.find((m) => turn.streakBefore < m && turn.streakAfter >= m);
  if (
    milestone !== undefined &&
    (await addFeedItem(q, `feed-streak-${actor}-${milestone}-${turn.day}`, actor, { kind: 'streak', days: milestone }, turn.at, turn.day))
  ) {
    written += 1;
  }
  return written;
}

/** Writes "rereading for the Checkpoint at page …" on a miss, once a day per Checkpoint. */
export async function writeRereading(
  q: Executor,
  actor: ReaderId,
  checkpointId: string,
  checkpointPage: number,
  at: number,
  day: ISODate,
): Promise<boolean> {
  return addFeedItem(q, `feed-reread-${actor}-${checkpointId}-${day}`, actor, { kind: 'rereading', checkpointPage }, at, day);
}

/** The readers whose items `reader` sees: friends and club mates, visible both ways, sharing their reading. */
export async function feedAudience(q: Executor, reader: ReaderId): Promise<ReaderId[]> {
  const mates = await q
    .selectDistinct({ id: clubMembers.reader })
    .from(clubMembers)
    .where(sql`${clubMembers.club} in (select ${clubMembers.club} from ${clubMembers} where ${clubMembers.reader} = ${reader})`);
  const hidden = await blockedBetween(q, reader);
  const candidates = [...new Set([...(await friendIds(q, reader)), ...mates.map((m) => m.id)])].filter(
    (id) => id !== reader && !hidden.has(id),
  );
  if (candidates.length === 0) return [];
  const rows = await q
    .select({ id: readers.id, deletedAt: readers.deletedAt, privacy: settings.privacy })
    .from(readers)
    .leftJoin(settings, eq(settings.reader, readers.id))
    .where(inArray(readers.id, candidates));
  return rows.filter((r) => r.deletedAt === null && r.privacy?.showPageToFriends !== false).map((r) => r.id);
}
