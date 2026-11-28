/**
 * The weekly hunt (Requirement 16.3; UI Requirement 29.2, 29.6). Hunts are curated with their clues and
 * imported with the catalogue; a week with none carries the latest one forward, once, so every reader
 * sees the same hunt that week (decision I55). Line ids are scoped to their week, so finds never carry
 * into the next week.
 */
import type { HuntLine, ISODate, ReaderId, WeeklyHunt } from '@core/domain';
import { addDays } from '@core/engines/calendarDay';
import { and, desc, eq, inArray, lte } from 'drizzle-orm';

import { huntFound, hunts } from '../schema';
import type { Executor } from './streak';

/** A Hunt_Line's id in a week: `{week}:{line}`. */
export const huntLineId = (week: ISODate, line: string): string => `${week}:${line.slice(line.lastIndexOf(':') + 1)}`;

/** The Monday that starts the week holding `day` (hunts run Monday to Sunday). */
export function weekOf(day: ISODate): ISODate {
  const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
  return addDays(day, -((weekday + 6) % 7));
}

/** The week's lines, carrying the latest earlier hunt forward when the week has none yet. */
export async function weekHunt(q: Executor, week: ISODate): Promise<Omit<HuntLine, 'found'>[]> {
  const [here] = await q.select({ lines: hunts.lines }).from(hunts).where(eq(hunts.week, week));
  if (here !== undefined) return here.lines;
  const [latest] = await q.select({ lines: hunts.lines }).from(hunts).where(lte(hunts.week, week)).orderBy(desc(hunts.week)).limit(1);
  if (latest === undefined) return [];
  const lines = latest.lines.map((l) => ({ ...l, id: huntLineId(week, l.id) }));
  await q.insert(hunts).values({ week, lines }).onConflictDoNothing();
  const [kept] = await q.select({ lines: hunts.lines }).from(hunts).where(eq(hunts.week, week));
  return kept?.lines ?? lines;
}

/**
 * The reader's view of the week's hunt: each line found or not, and the Current_Hunt_Line: the first
 * line not found before the reader's day began, so a line found today stays current, found, until
 * tomorrow (the Reference_Implementation keeps a found line current).
 */
export async function huntView(q: Executor, reader: ReaderId, week: ISODate, dayStart: number): Promise<WeeklyHunt> {
  const lines = await weekHunt(q, week);
  const ids = lines.map((l) => l.id);
  const rows =
    ids.length === 0
      ? []
      : await q
          .select({ line: huntFound.line, at: huntFound.at })
          .from(huntFound)
          .where(and(eq(huntFound.reader, reader), inArray(huntFound.line, ids)));
  const foundAt = new Map(rows.map((r) => [r.line, r.at]));
  const withFound: HuntLine[] = lines.map((l) => ({ ...l, found: foundAt.has(l.id) }));
  const current = withFound.find((l) => (foundAt.get(l.id) ?? Infinity) >= dayStart) ?? withFound.at(-1);
  return { lines: withFound, currentId: current?.id ?? '' };
}
