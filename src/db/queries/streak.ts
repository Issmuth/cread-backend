/** The stored streak of a reader as the Shared_Core's `StreakState` (Requirement 13), shared by services. */
import type { ReaderId, StreakState } from '@core/domain';
import { asc, eq } from 'drizzle-orm';

import type { Db, Tx } from '../client';
import { streakDays, streaks } from '../schema';

export type Executor = Db | Tx;

export async function loadStreakState(q: Executor, reader: ReaderId): Promise<StreakState> {
  const [row] = await q.select().from(streaks).where(eq(streaks.reader, reader));
  const days = await q
    .select({ day: streakDays.day, kind: streakDays.kind })
    .from(streakDays)
    .where(eq(streakDays.reader, reader))
    .orderBy(asc(streakDays.day));
  return {
    lit: days.filter((d) => d.kind === 'lit').map((d) => d.day),
    frozen: days.filter((d) => d.kind === 'frozen').map((d) => d.day),
    freezes: row?.freezes ?? 0,
    longest: row?.longest ?? 0,
    xpBalance: row?.xpBalance ?? 0,
    ...(row?.autoFrozen != null ? { autoFrozen: row.autoFrozen } : {}),
  };
}
