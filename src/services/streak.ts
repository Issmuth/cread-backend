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
import type { FreezePurchase, ReaderId, StreakInfo } from '@core/domain';
import { buyFreeze, computeStreak, FREEZE_COST_XP, friendStreak, spendFreeze } from '@core/engines/streak';
import { and, eq, gt, sql } from 'drizzle-orm';

import { loadStreakState, saveStreakState } from '../db/queries/streak';
import { cohortMembers, cohorts, readers, streaks } from '../db/schema';
import { RepoError } from '../rpc/errors';
import type { ServiceContext } from './context';
import { closeReaderDay, lightTodayIfMet } from '../rules/dayClose';
import { requireReader } from './profile';
import { toWall } from './zone';

export { closeReaderDay };

export function streakService(ctx: ServiceContext): Repositories['streak'] {
  const q = ctx.tx;
  const wallNow = () => toWall(ctx.clock.now(), ctx.zone);

  return {
    async getStreak(): Promise<StreakInfo> {
      const me = requireReader(ctx);
      const closed = await closeReaderDay(q, me, ctx.clock.now(), ctx.zone);
      if (closed.autoFrozen) ctx.events.invalidate([me], ['streak']);
      if (await lightTodayIfMet(q, me, ctx.clock.now(), ctx.zone, ctx.dailyGoal)) ctx.events.invalidate([me], ['profile', 'quest', 'seal']);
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
