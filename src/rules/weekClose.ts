/**
 * League cohorts and the week close (Requirements 14.2 to 14.5, 8.4; UI Requirement 49), ported from the
 * Reference_Implementation's `closeWeeks`:
 *
 * - a week ends on Monday at 09:00 in the cohort's zone;
 * - at its end the top 10 move up a league if they earned XP that week, ranks 26 and below move down,
 *   each reader's last week is recorded with the "The week is over" Inbox_Item, and XP starts from 0;
 * - every cohort whose week ends at the same instant closes in one transaction with its readers
 *   re-formed: by league, sorted by zone so a zone stays together where it can, in balanced cohorts of
 *   up to 30, and a reader is never in two (decision I49).
 */
import { LEAGUE_LADDER, type LeagueName, type MessageParts, type ReaderId } from '@core/domain';
import { ordinal } from '@core/engines/format';
import { and, asc, desc, eq, inArray, lte, sql } from 'drizzle-orm';

import { addInboxItem } from '../db/queries/inbox';
import type { Executor } from '../db/queries/streak';
import { cohortMembers, cohorts, leagueResults, readers } from '../db/schema';
import { fromWall, toWall } from '../services/zone';
import { newId } from '../shared/ids';

/** The most readers a cohort holds. */
export const COHORT_SIZE = 30;
/** Ranks 1 to 10 move up; 26 and below move down (UI 49.7). */
export const MOVE_UP = 10;
export const DROP_FROM = 26;
/** The league a new reader starts in. */
export const FIRST_LEAGUE: LeagueName = 'paper';

/** The first Monday 09:00 in `zone` after `now` (UI 49.6). */
export function weekEndAfter(now: number, zone: string): number {
  const wall = new Date(toWall(now, zone));
  const day = wall.getUTCDay(); // 0 Sunday … 1 Monday
  let ahead = (8 - day) % 7;
  const mondayNine = Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth(), wall.getUTCDate() + ahead, 9, 0);
  let end = fromWall(mondayNine, zone);
  if (end <= now) {
    ahead += 7;
    end = fromWall(Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth(), wall.getUTCDate() + ahead, 9, 0), zone);
  }
  return end;
}

/** The league after a week: up from the top 10 with XP, down from rank 26 (Reference_Implementation). */
export function moved(name: LeagueName, rank: number, xp: number): LeagueName {
  const at = LEAGUE_LADDER.indexOf(name);
  // a week with no XP earns no move up, wherever ties leave the reader
  if (rank <= MOVE_UP && xp > 0) return LEAGUE_LADDER[Math.min(LEAGUE_LADDER.length - 1, at + 1)] ?? name;
  if (rank >= DROP_FROM) return LEAGUE_LADDER[Math.max(0, at - 1)] ?? name;
  return name;
}

const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** The Inbox line of a closed week, word for word as the Reference_Implementation writes it. */
export function weekOverMessage(from: LeagueName, to: LeagueName, rank: number): MessageParts {
  if (to === from)
    return [{ text: 'The week is over. You stay in ' }, { text: `${cap(to)} League`, bold: true }, { text: `, ${ordinal(rank)}.` }];
  const way = LEAGUE_LADDER.indexOf(to) > LEAGUE_LADDER.indexOf(from) ? 'up' : 'down';
  return [{ text: `The week is over. You move ${way} to ` }, { text: `${cap(to)} League`, bold: true }, { text: '.' }];
}

/** Members ranked by weekly XP, highest first; equal XP keeps the seat order (UI 49.5). */
export async function rankedMembers(q: Executor, cohort: string): Promise<{ reader: ReaderId; xp: number }[]> {
  return q
    .select({ reader: cohortMembers.reader, xp: cohortMembers.xp })
    .from(cohortMembers)
    .where(eq(cohortMembers.cohort, cohort))
    .orderBy(desc(cohortMembers.xp), asc(cohortMembers.seat), asc(cohortMembers.reader));
}

/**
 * Puts the reader in a cohort of the first league for the running week, if they are in none: one of
 * their zone with room, else a new one (decision I48).
 */
export async function ensureInCohort(q: Executor, reader: ReaderId, zone: string, now: number): Promise<string> {
  const [mine] = await q.select({ cohort: cohortMembers.cohort }).from(cohortMembers).where(eq(cohortMembers.reader, reader));
  if (mine !== undefined) return mine.cohort;
  const [open] = await q
    .select({ id: cohorts.id, seats: sql<number>`count(${cohortMembers.reader})::int` })
    .from(cohorts)
    .leftJoin(cohortMembers, eq(cohortMembers.cohort, cohorts.id))
    .where(and(eq(cohorts.league, FIRST_LEAGUE), eq(cohorts.zone, zone), sql`${cohorts.weekEndsAt} > ${now}`))
    .groupBy(cohorts.id)
    .having(sql`count(${cohortMembers.reader}) < ${COHORT_SIZE}`)
    .orderBy(asc(cohorts.id))
    .limit(1);
  let id = open?.id;
  if (id === undefined) {
    id = newId('cohort');
    await q.insert(cohorts).values({ id, league: FIRST_LEAGUE, zone, weekEndsAt: weekEndAfter(now, zone) });
  }
  await q
    .insert(cohortMembers)
    .values({ cohort: id, reader, seat: open?.seats ?? 0 })
    .onConflictDoNothing();
  return id;
}

/** Sizes of `groups` cohorts for `n` readers, as even as can be (30, 30, 29 rather than 30, 30, 29…). */
export function balancedSizes(n: number): number[] {
  if (n === 0) return [];
  const groups = Math.ceil(n / COHORT_SIZE);
  const base = Math.floor(n / groups);
  return Array.from({ length: groups }, (_, i) => base + (i < n % groups ? 1 : 0));
}

export interface WeekCloseReport {
  readonly closedCohorts: number;
  readonly readers: number;
  readonly formedCohorts: number;
  /** The readers whose week closed, to be told. */
  readonly members: readonly ReaderId[];
}

/** Closes every cohort whose week ends at `weekEndsAt`, re-forming their readers (one transaction). */
export async function closeWeekBatch(q: Executor, weekEndsAt: number): Promise<WeekCloseReport> {
  // the batch is locked, so a second closer (the Worker beside a reader's call) finds nothing left
  const batch = await q.select().from(cohorts).where(eq(cohorts.weekEndsAt, weekEndsAt)).orderBy(asc(cohorts.id)).for('update');
  if (batch.length === 0) return { closedCohorts: 0, readers: 0, formedCohorts: 0, members: [] };

  const next: { reader: ReaderId; league: LeagueName; zone: string }[] = [];
  for (const cohort of batch) {
    const ranked = await rankedMembers(q, cohort.id);
    for (const [i, member] of ranked.entries()) {
      const rank = i + 1;
      const to = moved(cohort.league, rank, member.xp);
      await q
        .insert(leagueResults)
        .values({ reader: member.reader, weekEnd: weekEndsAt, rank, from: cohort.league, to })
        .onConflictDoNothing();
      await addInboxItem(q, {
        id: `inbox-league-week-${weekEndsAt}-${member.reader}`,
        reader: member.reader,
        kind: 'league_move',
        message: weekOverMessage(cohort.league, to, rank),
        action: { kind: 'open', style: 'icon', to: { screen: 'league' } },
        at: weekEndsAt,
      });
      next.push({ reader: member.reader, league: to, zone: cohort.zone });
    }
  }
  const ids = batch.map((c) => c.id);
  await q.delete(cohortMembers).where(inArray(cohortMembers.cohort, ids));
  await q.delete(cohorts).where(inArray(cohorts.id, ids));

  // each reader's own zone now, so a reader who moved is grouped where they are
  const zones = new Map(
    (
      await q
        .select({ id: readers.id, zone: readers.timeZone })
        .from(readers)
        .where(
          inArray(
            readers.id,
            next.map((r) => r.reader),
          ),
        )
    ).map((r) => [r.id, r.zone]),
  );
  let formed = 0;
  for (const league of LEAGUE_LADDER) {
    const members = next
      .filter((r) => r.league === league)
      .map((r) => ({ ...r, zone: zones.get(r.reader) ?? r.zone }))
      .sort((a, b) => a.zone.localeCompare(b.zone) || a.reader.localeCompare(b.reader));
    let at = 0;
    for (const size of balancedSizes(members.length)) {
      const group = members.slice(at, at + size);
      at += size;
      // the zone most of the cohort lives in closes its week
      const counts = new Map<string, number>();
      for (const m of group) counts.set(m.zone, (counts.get(m.zone) ?? 0) + 1);
      const zone = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? 'UTC';
      const id = newId('cohort');
      await q.insert(cohorts).values({ id, league, zone, weekEndsAt: weekEndAfter(weekEndsAt, zone) });
      await q.insert(cohortMembers).values(group.map((m, seat) => ({ cohort: id, reader: m.reader, seat })));
      formed += 1;
    }
  }
  return { closedCohorts: batch.length, readers: next.length, formedCohorts: formed, members: next.map((r) => r.reader) };
}

/** The week ends that have passed by `now`, oldest first: what the Worker closes (design component 8). */
export async function dueWeekEnds(q: Executor, now: number): Promise<number[]> {
  const rows = await q
    .selectDistinct({ at: cohorts.weekEndsAt })
    .from(cohorts)
    .where(lte(cohorts.weekEndsAt, now))
    .orderBy(asc(cohorts.weekEndsAt));
  return rows.map((r) => r.at);
}

/** Closes the reader's own cohort if its week has ended, as the first league read after the end does. */
export async function closeReadersWeek(q: Executor, reader: ReaderId, now: number): Promise<boolean> {
  const [mine] = await q
    .select({ at: cohorts.weekEndsAt })
    .from(cohortMembers)
    .innerJoin(cohorts, eq(cohorts.id, cohortMembers.cohort))
    .where(and(eq(cohortMembers.reader, reader), lte(cohorts.weekEndsAt, now)));
  if (mine === undefined) return false;
  await closeWeekBatch(q, mine.at);
  return true;
}
