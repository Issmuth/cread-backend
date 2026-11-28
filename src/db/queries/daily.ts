/**
 * A reader's day in numbers (UI Requirements 27, 28.1, 29.1, 45): pages and active minutes by Local_Day,
 * the Reading_Pace, and XP and Checkpoints passed between two instants. Shared by the reading, streak,
 * quest and profile services; ported from the Reference_Implementation's `derive.ts`.
 */
import type { BookId, ISODate, ReaderId } from '@core/domain';
import { addDays } from '@core/engines/calendarDay';
import { and, eq, gte, inArray, isNotNull, lt, sum, count } from 'drizzle-orm';

import { activeMinutes, checkpointAnswers, pageLog, xpLog } from '../schema';
import type { Executor } from './streak';

/** Active minutes a page when no page was read in the last week (Glossary). */
export const DEFAULT_READING_PACE = 1.5;
/** The days Reading_Pace looks back over, today included. */
export const PACE_DAYS = 7;

export async function pagesOn(q: Executor, reader: ReaderId, day: ISODate, bookId?: BookId): Promise<number> {
  const [row] = await q
    .select({ n: sum(pageLog.pages) })
    .from(pageLog)
    .where(and(eq(pageLog.reader, reader), eq(pageLog.day, day), ...(bookId === undefined ? [] : [eq(pageLog.bookId, bookId)])));
  return Number(row?.n ?? 0);
}

export async function minutesOn(q: Executor, reader: ReaderId, day: ISODate): Promise<number> {
  const [row] = await q
    .select({ n: sum(activeMinutes.minutes) })
    .from(activeMinutes)
    .where(and(eq(activeMinutes.reader, reader), eq(activeMinutes.day, day)));
  return Number(row?.n ?? 0);
}

/** Active minutes a page over the last 7 days, rounded to thousandths, or 1.5 when no page was read. */
export async function readingPace(q: Executor, reader: ReaderId, today: ISODate): Promise<number> {
  const days = Array.from({ length: PACE_DAYS }, (_, i) => addDays(today, -i));
  const [pages] = await q
    .select({ n: sum(pageLog.pages) })
    .from(pageLog)
    .where(and(eq(pageLog.reader, reader), inArray(pageLog.day, days)));
  const p = Number(pages?.n ?? 0);
  if (p === 0) return DEFAULT_READING_PACE;
  const [minutes] = await q
    .select({ n: sum(activeMinutes.minutes) })
    .from(activeMinutes)
    .where(and(eq(activeMinutes.reader, reader), inArray(activeMinutes.day, days)));
  return Math.round((Number(minutes?.n ?? 0) / p) * 1000) / 1000;
}

/** XP earned in `[from, to)`. */
export async function xpBetween(q: Executor, reader: ReaderId, from: number, to: number): Promise<number> {
  const [row] = await q
    .select({ n: sum(xpLog.amount) })
    .from(xpLog)
    .where(and(eq(xpLog.reader, reader), gte(xpLog.at, from), lt(xpLog.at, to)));
  return Number(row?.n ?? 0);
}

/** Checkpoints passed in `[from, to)`. */
export async function checkpointsPassedBetween(q: Executor, reader: ReaderId, from: number, to: number): Promise<number> {
  const [row] = await q
    .select({ n: count() })
    .from(checkpointAnswers)
    .where(
      and(
        eq(checkpointAnswers.reader, reader),
        isNotNull(checkpointAnswers.passedAt),
        gte(checkpointAnswers.passedAt, from),
        lt(checkpointAnswers.passedAt, to),
      ),
    );
  return row?.n ?? 0;
}
