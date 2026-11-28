/** The stored streak of a reader as the Shared_Core's `StreakState` (Requirement 13), shared by services. */
import type { ReaderId, StreakState } from '@core/domain';
import { and, asc, eq, inArray } from 'drizzle-orm';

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

/**
 * Writes the change from `before` to `after`: the stored numbers, and the Lit_Days and frozen days that
 * were added or dropped (the Streak_Engine returns whole states; only the difference is written).
 */
export async function saveStreakState(q: Executor, reader: ReaderId, before: StreakState, after: StreakState): Promise<void> {
  if (before === after) return;
  const numbers = { freezes: after.freezes, longest: after.longest, xpBalance: after.xpBalance, autoFrozen: after.autoFrozen ?? null };
  await q
    .insert(streaks)
    .values({ reader, ...numbers })
    .onConflictDoUpdate({ target: streaks.reader, set: numbers });
  const kind = (s: StreakState) =>
    new Map<string, 'lit' | 'frozen'>([...s.frozen.map((d) => [d, 'frozen'] as const), ...s.lit.map((d) => [d, 'lit'] as const)]);
  const was = kind(before);
  const now = kind(after);
  const gone = [...was.keys()].filter((d) => !now.has(d));
  if (gone.length > 0) await q.delete(streakDays).where(and(eq(streakDays.reader, reader), inArray(streakDays.day, gone)));
  for (const [day, k] of now) {
    if (was.get(day) === k) continue;
    await q
      .insert(streakDays)
      .values({ reader, day, kind: k })
      .onConflictDoUpdate({ target: [streakDays.reader, streakDays.day], set: { kind: k } });
  }
}
