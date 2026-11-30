/**
 * The day-close rule (Requirement 13.3, 8.5): a reader's days before today close once, after their local
 * midnight, by the Worker or by their first call of the new day. A missed day with a Freeze in store is
 * covered by itself (the Streak_Engine's `autoFreeze`); a miss left open is the Lapsed_Screen's state.
 */
import type { Instant, ReaderId } from '@core/domain';
import { addDays } from '@core/engines/calendarDay';
import { autoFreeze, recordPagesRead } from '@core/engines/streak';
import { eq } from 'drizzle-orm';

import { pagesOn } from '../db/queries/daily';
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

/**
 * Lights today when today's pages already reach the daily goal (Requirement 13.1, 28.1). A page turn lights
 * the day as it happens, but the goal the server holds can change after the pages were read: the phone
 * reports its goal with every call (decision I39), so a goal lowered in Settings, or a goal the server held
 * at its default before the phone first reported one, left a day of enough pages unlit. Reading the streak
 * settles it with the goal of the call. Never unlights a day. True when today was lit by this call.
 */
export async function lightTodayIfMet(q: Executor, reader: ReaderId, now: Instant, zone: string, dailyGoal: number): Promise<boolean> {
  const day = localDay(now, zone);
  const before = await loadStreakState(q, reader);
  if (before.lit.includes(day)) return false;
  const pages = await pagesOn(q, reader, day);
  if (pages < dailyGoal) return false;
  // the row is locked, so a page turn lighting the day at the same moment never earns a second Freeze
  await q.insert(streaks).values({ reader }).onConflictDoNothing();
  await q.select({ reader: streaks.reader }).from(streaks).where(eq(streaks.reader, reader)).for('update');
  const locked = await loadStreakState(q, reader);
  const after = recordPagesRead(locked, pages, dailyGoal, toWall(now, zone));
  if (after === locked) return false;
  await saveStreakState(q, reader, locked, after);
  return true;
}
