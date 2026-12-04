/**
 * A reader's view of this week's global ranking (Requirements 14.2, 14.4; UI 27.1, 49.5), shared by the
 * league, profile and friend services. Ranks are every reader's true place by weekly XP (`RANKING_ORDER`);
 * the Leaderboard gets the top ten, the two readers either side of the reader, and the reader's friends.
 * A reader who turned "Appear in the league" off keeps their place but their row is not sent to others
 * (decision I50, revised for one global league). A reader with no XP this week stands last, after
 * everyone ranked, and counts in the size.
 */
import type { Instant, League, LeagueRow, LeagueStanding, ReaderId } from '@core/domain';
import { and, desc, eq, sql } from 'drizzle-orm';

import { weekEndAfter } from '../../rules/weekClose';
import { leagueResults, settings } from '../schema';
import { readerSummaries, worldOf } from './readers';
import { friendIds } from './social';
import type { Executor } from './streak';

/** The ranks always shown. */
export const LEAGUE_TOP = 10;
/** Readers shown either side of the reader. */
export const LEAGUE_AROUND = 2;

interface Ranked {
  readonly reader: ReaderId;
  readonly xp: number;
  readonly rank: number;
}

/**
 * The week's ranked readers of `world` who match `where` (a SQL condition on `reader` and `rank`), with
 * their places. Each world ranks on its own: a Demo_World's readers never meet anyone else's.
 */
async function rankedWhere(q: Executor, weekEnd: number, world: string, where: ReturnType<typeof sql>): Promise<Ranked[]> {
  const { rows } = (await q.execute(sql`
    select reader, xp, rank from (
      select w.reader, w.xp, row_number() over (order by w.xp desc, w.reached_at asc, w.reader asc) as rank
      from weekly_xp w join readers r on r.id = w.reader
      where w.week_end = ${weekEnd} and w.xp > 0 and r.deleted_at is null and r.world = ${world}
    ) ranked
    where ${where}
    order by rank`)) as unknown as { rows: { reader: string; xp: number | string; rank: number | string }[] };
  return rows.map((r) => ({ reader: r.reader, xp: Number(r.xp), rank: Number(r.rank) }));
}

/** The reader's place and the size of this week's ranking. */
async function placeOf(q: Executor, reader: ReaderId, weekEnd: number): Promise<{ rank: number; size: number; xp: number }> {
  const world = await worldOf(q, reader);
  const [mine] = await rankedWhere(q, weekEnd, world, sql`reader = ${reader}`);
  const { rows } = (await q.execute(sql`
    select count(*) as n from weekly_xp w join readers r on r.id = w.reader
    where w.week_end = ${weekEnd} and w.xp > 0 and r.deleted_at is null and r.world = ${world}`)) as unknown as { rows: { n: string | number }[] };
  const ranked = Number(rows[0]?.n ?? 0);
  // no XP yet this week: last, counted in
  return mine === undefined ? { rank: ranked + 1, size: ranked + 1, xp: 0 } : { rank: mine.rank, size: ranked, xp: mine.xp };
}

export async function leagueView(q: Executor, reader: ReaderId, now: Instant): Promise<League> {
  const weekEnd = weekEndAfter(now);
  const [last] = await q
    .select({ rank: leagueResults.rank, size: leagueResults.size })
    .from(leagueResults)
    .where(and(eq(leagueResults.reader, reader), eq(leagueResults.dismissed, false)))
    .orderBy(desc(leagueResults.weekEnd))
    .limit(1);
  const lastWeek = last === undefined ? {} : { lastWeek: { rank: last.rank, size: last.size } };

  const me = await placeOf(q, reader, weekEnd);
  const friends = await friendIds(q, reader);
  const friendSet = new Set(friends);
  const from = me.rank - LEAGUE_AROUND;
  const to = me.rank + LEAGUE_AROUND;
  const friendList =
    friends.length > 0
      ? sql`or reader in (${sql.join(
          friends.map((f) => sql`${f}`),
          sql`, `,
        )})`
      : sql``;
  const shown = await rankedWhere(q, weekEnd, await worldOf(q, reader), sql`(rank <= ${LEAGUE_TOP} or rank between ${from} and ${to} ${friendList})`);

  // others who hide from the league keep their place, unseen
  const others = shown.filter((r) => r.reader !== reader).map((r) => r.reader);
  const hidden = new Set(
    others.length === 0
      ? []
      : (
          await q
            .select({ reader: settings.reader, privacy: settings.privacy })
            .from(settings)
            .where(
              sql`${settings.reader} in (${sql.join(
                others.map((o) => sql`${o}`),
                sql`, `,
              )})`,
            )
        )
          .filter((s) => s.privacy.appearInLeague === false)
          .map((s) => s.reader),
  );
  const visible = shown.filter((r) => !hidden.has(r.reader));
  if (!visible.some((r) => r.reader === reader)) visible.push({ reader, xp: me.xp, rank: me.rank });
  const people = await readerSummaries(
    q,
    visible.map((r) => r.reader),
    reader,
  );
  const rows = visible
    .sort((a, b) => a.rank - b.rank)
    .flatMap((r): LeagueRow[] => {
      const summary = people.get(r.reader);
      return summary === undefined
        ? []
        : [{ rank: r.rank, reader: summary, xp: r.xp, you: r.reader === reader, friend: friendSet.has(r.reader) }];
    });
  return { rows, size: me.size, weekEndsAt: weekEnd, ...lastWeek };
}

export async function leagueStanding(q: Executor, reader: ReaderId, now: Instant): Promise<LeagueStanding> {
  const { rank, size } = await placeOf(q, reader, weekEndAfter(now));
  return { rank, size };
}

/** A reader's place this week, or null while they have no XP this week (a Library_Card stamp). */
export async function weeklyRank(q: Executor, reader: ReaderId, now: Instant): Promise<number | null> {
  const [mine] = await rankedWhere(q, weekEndAfter(now), await worldOf(q, reader), sql`reader = ${reader}`);
  return mine?.rank ?? null;
}
