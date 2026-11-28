/**
 * The day-close rule (Requirement 13.3, 8.5): a reader's days before today close once, after their local
 * midnight, by the Worker or by their first call of the new day. A missed day with a Freeze in store is
 * covered by itself (the Streak_Engine's `autoFreeze`); a miss left open is the Lapsed_Screen's state.
 */
import type { Instant, ReaderId } from '@core/domain';
import { addDays } from '@core/engines/calendarDay';
import { autoFreeze } from '@core/engines/streak';
import { eq } from 'drizzle-orm';

import { loadStreakState, saveStreakState, type Executor } from '../db/queries/streak';
import { streaks } from '../db/schema';
import { localDay, toWall } from '../services/zone';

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
