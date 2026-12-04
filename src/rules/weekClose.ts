/**
 * The weekly league and its close (Requirements 14.2 to 14.5, 8.4; UI Requirement 49), as one global
 * ranking (UI review: races are between friends and club members, the league is the whole library):
 *
 * - every reader's week ends at once, on Monday at 00:00 UTC, so everyone is ranked on the same week;
 * - readers are ranked by the XP they earned that week, highest first; of equal XP, the one who got there
 *   first ranks higher. A reader with no XP that week is not ranked;
 * - at the week's end every ranked reader's place is recorded with "The week is over" Inbox_Item, and XP
 *   starts from 0 (a new week is a new row). There are no tiers, so nobody moves up or down;
 * - a week closes once: by the Worker, or by a ranked reader's first league read after its end.
 */
import type { MessageParts, ReaderId } from '@core/domain';
import { ordinal } from '@core/engines/format';
import { and, asc, desc, eq, gt, isNull, lte, notExists, sql } from 'drizzle-orm';

import { addInboxItem } from '../db/queries/inbox';
import type { Executor } from '../db/queries/streak';
import { leagueResults, rankingWeeks, readers, weeklyXp } from '../db/schema';

export const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
/** Monday 00:00 UTC, 5 January 1970: weeks are counted from it. */
const FIRST_MONDAY = Date.UTC(1970, 0, 5);

/** The first Monday 00:00 UTC after `now`: when the week holding `now` ends (UI 49.6). */
export function weekEndAfter(now: number): number {
  return FIRST_MONDAY + (Math.floor((now - FIRST_MONDAY) / WEEK_MS) + 1) * WEEK_MS;
}

/** The Inbox line of a closed week. */
export function weekOverMessage(rank: number, size: number): MessageParts {
  return [
    { text: 'The week is over. You came ' },
    { text: ordinal(rank), bold: true },
    { text: ` of ${size} ${size === 1 ? 'reader' : 'readers'}.` },
  ];
}

/** The order of a week's ranking: XP, then who got there first. */
export const RANKING_ORDER = [desc(weeklyXp.xp), asc(weeklyXp.reachedAt), asc(weeklyXp.reader)] as const;

/**
 * Every reader ranked in the week ending `weekEnd`, in order, with their world (each world ranks on its
 * own); readers who asked to be deleted are left out.
 */
export async function rankedWeek(q: Executor, weekEnd: number): Promise<{ reader: ReaderId; xp: number; world: string }[]> {
  return q
    .select({ reader: weeklyXp.reader, xp: weeklyXp.xp, world: readers.world })
    .from(weeklyXp)
    .innerJoin(readers, eq(readers.id, weeklyXp.reader))
    .where(and(eq(weeklyXp.weekEnd, weekEnd), gt(weeklyXp.xp, 0), isNull(readers.deletedAt)))
    .orderBy(...RANKING_ORDER);
}

/** Adds XP to the reader's week (negative to spend it, never below 0); `now` decides the week. */
export async function addWeeklyXp(q: Executor, reader: ReaderId, amount: number, now: number): Promise<void> {
  if (amount === 0) return;
  const weekEnd = weekEndAfter(now);
  if (amount > 0) {
    await q
      .insert(weeklyXp)
      .values({ reader, weekEnd, xp: amount, reachedAt: now })
      .onConflictDoUpdate({ target: [weeklyXp.reader, weeklyXp.weekEnd], set: { xp: sql`${weeklyXp.xp} + ${amount}`, reachedAt: now } });
    return;
  }
  await q
    .update(weeklyXp)
    .set({ xp: sql`greatest(0, ${weeklyXp.xp} + ${amount})` })
    .where(and(eq(weeklyXp.reader, reader), eq(weeklyXp.weekEnd, weekEnd)));
}

export interface WeekCloseReport {
  /** The readers whose week closed, to be told. */
  readonly members: readonly ReaderId[];
}

/** Closes the week ending `weekEnd`: each ranked reader's place and Inbox line. Once only. */
export async function closeWeek(q: Executor, weekEnd: number, now: number): Promise<WeekCloseReport> {
  // the row is the lock: a second closer (the Worker beside a reader's call) waits, then finds it taken
  const [mine] = await q.insert(rankingWeeks).values({ weekEnd, closedAt: now }).onConflictDoNothing().returning();
  if (mine === undefined) return { members: [] };
  const ranked = await rankedWeek(q, weekEnd);
  // places and sizes within each world (a Demo_World ranks only its own readers)
  const sizes = new Map<string, number>();
  for (const m of ranked) sizes.set(m.world, (sizes.get(m.world) ?? 0) + 1);
  const seen = new Map<string, number>();
  for (const member of ranked) {
    const rank = (seen.get(member.world) ?? 0) + 1;
    seen.set(member.world, rank);
    const size = sizes.get(member.world) ?? rank;
    await q.insert(leagueResults).values({ reader: member.reader, weekEnd, rank, size }).onConflictDoNothing();
    await addInboxItem(q, {
      id: `inbox-league-week-${weekEnd}-${member.reader}`,
      reader: member.reader,
      kind: 'league_move',
      message: weekOverMessage(rank, size),
      action: { kind: 'open', style: 'icon', to: { screen: 'league' } },
      at: weekEnd,
    });
  }
  return { members: ranked.map((m) => m.reader) };
}

/** The ended weeks not closed yet, oldest first: what the Worker closes (design component 8). */
export async function dueWeekEnds(q: Executor, now: number): Promise<number[]> {
  const rows = await q
    .selectDistinct({ at: weeklyXp.weekEnd })
    .from(weeklyXp)
    .where(
      and(
        lte(weeklyXp.weekEnd, now),
        notExists(
          q
            .select({ one: sql`1` })
            .from(rankingWeeks)
            .where(eq(rankingWeeks.weekEnd, weeklyXp.weekEnd)),
        ),
      ),
    )
    .orderBy(asc(weeklyXp.weekEnd));
  return rows.map((r) => r.at);
}

/** Closes the ended weeks the reader was ranked in, as the first league read after the end does. */
export async function closeReadersWeek(q: Executor, reader: ReaderId, now: number): Promise<boolean> {
  const ended = await q
    .select({ at: weeklyXp.weekEnd })
    .from(weeklyXp)
    .where(
      and(
        eq(weeklyXp.reader, reader),
        lte(weeklyXp.weekEnd, now),
        notExists(
          q
            .select({ one: sql`1` })
            .from(rankingWeeks)
            .where(eq(rankingWeeks.weekEnd, weeklyXp.weekEnd)),
        ),
      ),
    )
    .orderBy(asc(weeklyXp.weekEnd));
  let closed = false;
  for (const { at } of ended) if ((await closeWeek(q, at, now)).members.length > 0) closed = true;
  return closed;
}
