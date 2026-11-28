/**
 * StreakRepo and the day-close rule (Requirements 13, 8.5, 30.4; UI Requirement 28), on the Shared_Core's
 * Streak_Engine, ported from the Reference_Implementation (`vendor/cread/src/data/mock/repos/streak.ts`):
 *
 * - a Freeze is spent only on an Open_Missed_Day (`invalid_input` otherwise) and only from the store
 *   (`limit_reached` when it is empty);
 * - one costs 200 XP of the one XP_Balance and the same of the week's league XP, and is refused with
 *   `limit_reached` below 200 XP or with 2 in store;
 * - a reader's day is closed once after their local midnight, by the Worker or by their first call of the
 *   new day, whichever comes first (`closeReaderDay`): a Missed_Day with a Freeze in store is covered by
 *   itself, as the engine's `autoFreeze` does; a Missed_Day left open is what the Lapsed_Screen shows.
 */
import type { Repositories } from '@core/data/repositories';
import type { FreezePurchase, Instant, ReaderId, StreakInfo } from '@core/domain';
import { addDays } from '@core/engines/calendarDay';
import { autoFreeze, buyFreeze, computeStreak, FREEZE_COST_XP, friendStreak, spendFreeze } from '@core/engines/streak';
import { and, eq, gt, sql } from 'drizzle-orm';

import { loadStreakState, saveStreakState, type Executor } from '../db/queries/streak';
import { cohortMembers, cohorts, readers, streaks } from '../db/schema';
import { RepoError } from '../rpc/errors';
import type { ServiceContext } from './context';
import { requireReader } from './profile';
import { localDay, toWall } from './zone';

export interface DayClose {
  /** The Local_Day closed through, or null when the reader's day was already closed. */
  readonly closedThrough: string | null;
  /** True when a stored Freeze covered the missed day. */
  readonly autoFrozen: boolean;
}

/**
 * Closes the reader's days before today (Requirement 13.3): idempotent per Local_Day, so the Worker and
 * a reader's first call can both run it.
 */
export async function closeReaderDay(q: Executor, reader: ReaderId, now: Instant, zone: string): Promise<DayClose> {
  const yesterday = addDays(localDay(now, zone), -1);
  const [row] = await q.select({ closedThrough: streaks.closedThrough }).from(streaks).where(eq(streaks.reader, reader)).for('update');
  if (row?.closedThrough != null && row.closedThrough >= yesterday) return { closedThrough: null, autoFrozen: false };
  const before = await loadStreakState(q, reader);
  const after = autoFreeze(before, toWall(now, zone));
  await saveStreakState(q, reader, before, after);
  await q
    .insert(streaks)
    .values({ reader, closedThrough: yesterday })
    .onConflictDoUpdate({ target: streaks.reader, set: { closedThrough: yesterday } });
  return { closedThrough: yesterday, autoFrozen: after !== before };
}

export function streakService(ctx: ServiceContext): Repositories['streak'] {
  const q = ctx.tx;
  const wallNow = () => toWall(ctx.clock.now(), ctx.zone);

  return {
    async getStreak(): Promise<StreakInfo> {
      const me = requireReader(ctx);
      const closed = await closeReaderDay(q, me, ctx.clock.now(), ctx.zone);
      if (closed.autoFrozen) ctx.events.invalidate([me], ['streak']);
      return computeStreak(await loadStreakState(q, me), wallNow());
    },

    async spendFreeze(): Promise<StreakInfo> {
      const me = requireReader(ctx);
      const before = await loadStreakState(q, me);
      const result = spendFreeze(before, wallNow());
      if (!result.ok) {
        throw result.reason === 'no_open_missed_day'
          ? new RepoError('invalid_input', 'There is no Open_Missed_Day to freeze')
          : new RepoError('limit_reached', 'The store holds no Freeze');
      }
      await saveStreakState(q, me, before, result.state);
      ctx.events.invalidate([me], ['streak', 'profile']);
      return computeStreak(result.state, wallNow());
    },

    async buyFreeze(): Promise<FreezePurchase> {
      const me = requireReader(ctx);
      // the balance is read and spent under the row's lock, so two taps never buy with the same XP
      await q.insert(streaks).values({ reader: me }).onConflictDoNothing();
      await q.select({ reader: streaks.reader }).from(streaks).where(eq(streaks.reader, me)).for('update');
      const before = await loadStreakState(q, me);
      const result = buyFreeze(before);
      if (!result.ok)
        throw new RepoError('limit_reached', result.reason === 'store_full' ? 'The store is full' : 'The XP_Balance is below 200');
      await saveStreakState(q, me, before, result.state);
      // XP is one currency: the week's league XP pays too (UI review)
      await q
        .update(cohortMembers)
        .set({ xp: sql`greatest(0, ${cohortMembers.xp} - ${FREEZE_COST_XP})` })
        .where(
          and(
            eq(cohortMembers.reader, me),
            sql`${cohortMembers.cohort} in (select ${cohorts.id} from ${cohorts} where ${gt(cohorts.weekEndsAt, ctx.clock.now())})`,
          ),
        );
      ctx.events.invalidate([me], ['streak', 'league', 'profile']);
      return { freezes: result.state.freezes, xpBalance: result.state.xpBalance };
    },

    async friendStreak(readerId: ReaderId): Promise<number> {
      const me = requireReader(ctx);
      const [other] = await q.select({ id: readers.id }).from(readers).where(eq(readers.id, readerId));
      if (other === undefined) throw new RepoError('not_found', `Reader "${readerId}" was not found`);
      return friendStreak(await loadStreakState(q, me), await loadStreakState(q, readerId), wallNow());
    },
  };
}
