/**
 * A reader's view of their league cohort (Requirements 14.2, 14.4; UI 27.1, 49.4, 49.5), shared by the
 * league and profile services: rows ranked by weekly XP, equal XP in seat order. A reader who turned
 * "Appear in the league" off is left out of other readers' lists, and ranks are counted over the rows
 * shown (decision I50). A reader not yet placed stands first of one in the first league (decision I26).
 */
import type { Instant, League, LeagueRow, LeagueStanding, ReaderId } from '@core/domain';
import { and, asc, desc, eq, isNull } from 'drizzle-orm';

import { FIRST_LEAGUE, weekEndAfter } from '../../rules/weekClose';
import { cohortMembers, cohorts, leagueResults, readers, settings } from '../schema';
import { readerSummaries } from './readers';
import { friendIds } from './social';
import type { Executor } from './streak';

export { FIRST_LEAGUE };

export async function leagueView(q: Executor, reader: ReaderId, now: Instant, zone: string): Promise<League> {
  const [mine] = await q
    .select({ cohort: cohorts.id, league: cohorts.league, weekEndsAt: cohorts.weekEndsAt })
    .from(cohortMembers)
    .innerJoin(cohorts, eq(cohorts.id, cohortMembers.cohort))
    .where(eq(cohortMembers.reader, reader));
  const [last] = await q
    .select({ rank: leagueResults.rank, from: leagueResults.from, to: leagueResults.to })
    .from(leagueResults)
    .where(and(eq(leagueResults.reader, reader), eq(leagueResults.dismissed, false)))
    .orderBy(desc(leagueResults.weekEnd))
    .limit(1);
  const lastWeek = last === undefined ? {} : { lastWeek: last };
  const me = (await readerSummaries(q, [reader], reader)).get(reader);

  if (mine === undefined) {
    const rows: LeagueRow[] = me === undefined ? [] : [{ rank: 1, reader: me, xp: 0, you: true, friend: false }];
    // a reader placed in no cohort yet: the league they would join, and the week it runs to
    return { name: last?.to ?? FIRST_LEAGUE, rows, weekEndsAt: weekEndAfter(now, zone), ...lastWeek };
  }
  const members = await q
    .select({ reader: cohortMembers.reader, xp: cohortMembers.xp, privacy: settings.privacy })
    .from(cohortMembers)
    .innerJoin(readers, eq(readers.id, cohortMembers.reader))
    .leftJoin(settings, eq(settings.reader, cohortMembers.reader))
    // a reader who asked to be deleted leaves the list at once (Requirement 7.4)
    .where(and(eq(cohortMembers.cohort, mine.cohort), isNull(readers.deletedAt)))
    .orderBy(desc(cohortMembers.xp), asc(cohortMembers.seat), asc(cohortMembers.reader));
  const shown = members.filter((m) => m.reader === reader || m.privacy?.appearInLeague !== false);
  const people = await readerSummaries(
    q,
    shown.map((m) => m.reader),
    reader,
  );
  const friends = new Set(await friendIds(q, reader));
  const rows = shown.flatMap((m): LeagueRow[] => {
    const summary = people.get(m.reader);
    return summary === undefined ? [] : [{ rank: 0, reader: summary, xp: m.xp, you: m.reader === reader, friend: friends.has(m.reader) }];
  });
  rows.forEach((row, i) => (row.rank = i + 1));
  return { name: mine.league, rows, weekEndsAt: mine.weekEndsAt, ...lastWeek };
}

export async function leagueStanding(q: Executor, reader: ReaderId, now: Instant, zone = 'UTC'): Promise<LeagueStanding> {
  const view = await leagueView(q, reader, now, zone);
  return { league: view.name, rank: view.rows.find((r) => r.you)?.rank ?? 1, size: Math.max(1, view.rows.length) };
}
