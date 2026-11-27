/** A reader's place in their current league cohort (Requirement 14), shared by services. */
import type { Instant, LeagueStanding, ReaderId } from '@core/domain';
import { and, desc, asc, eq, gt } from 'drizzle-orm';

import { cohortMembers, cohorts } from '../schema';
import type { Executor } from './streak';

/** The league a reader starts in before their first cohort. */
export const FIRST_LEAGUE = 'paper' as const;

/**
 * The reader's standing in the cohort whose week is running at `now`: ranked by weekly XP, highest first,
 * equal XP by reader id. A reader not yet placed in a cohort stands first of one in the first league.
 */
export async function leagueStanding(q: Executor, reader: ReaderId, now: Instant): Promise<LeagueStanding> {
  const [mine] = await q
    .select({ cohort: cohorts.id, league: cohorts.league })
    .from(cohortMembers)
    .innerJoin(cohorts, eq(cohorts.id, cohortMembers.cohort))
    .where(and(eq(cohortMembers.reader, reader), gt(cohorts.weekEndsAt, now)))
    .orderBy(asc(cohorts.weekEndsAt))
    .limit(1);
  if (mine === undefined) return { league: FIRST_LEAGUE, rank: 1, size: 1 };
  const rows = await q
    .select({ reader: cohortMembers.reader })
    .from(cohortMembers)
    .where(eq(cohortMembers.cohort, mine.cohort))
    .orderBy(desc(cohortMembers.xp), asc(cohortMembers.reader));
  return { league: mine.league, rank: rows.findIndex((r) => r.reader === reader) + 1, size: rows.length };
}
