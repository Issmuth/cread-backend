/**
 * XP (Requirement 14.1): one XP_Balance per reader, spent on Freezes, and the week's league XP, earned
 * together and logged, so the day's and week's sums read the log. A reader joins a league cohort when
 * they first earn XP (decision I48).
 */
import type { ReaderId } from '@core/domain';
import { eq, sql } from 'drizzle-orm';

import { closeReadersWeek, ensureInCohort } from '../../rules/weekClose';
import { newId } from '../../shared/ids';
import { cohortMembers, streaks, xpLog } from '../schema';
import type { Executor } from './streak';

/** XP for each newly read page (decision I46). */
export const XP_PER_PAGE = 2;
/** XP for a first right answer to a Checkpoint (UI 41.9). */
export const XP_PER_CHECKPOINT = 30;

export type XpSource = 'pages' | 'checkpoint' | 'race';

export async function addXp(q: Executor, reader: ReaderId, amount: number, source: XpSource, now: number, zone: string): Promise<void> {
  if (amount <= 0) return;
  await q
    .insert(streaks)
    .values({ reader, xpBalance: amount })
    .onConflictDoUpdate({ target: streaks.reader, set: { xpBalance: sql`${streaks.xpBalance} + ${amount}` } });
  // XP earned after a week's end belongs to the next week: close the ended one first
  await closeReadersWeek(q, reader, now);
  await ensureInCohort(q, reader, zone, now);
  await q
    .update(cohortMembers)
    .set({ xp: sql`${cohortMembers.xp} + ${amount}` })
    .where(eq(cohortMembers.reader, reader));
  await q.insert(xpLog).values({ id: newId('xp'), reader, at: now, amount, source });
}
