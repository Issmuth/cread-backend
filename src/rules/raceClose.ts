/**
 * Moving a running race on to today, and closing it (Requirements 15.5, 30.4; UI Requirement 49), shared
 * by the Worker's `race-close` job and the RaceRepo; ported from the Reference_Implementation's `settle`:
 *
 * - a racer finishes on covering the distance with every Checkpoint other racers wrote passed;
 * - the first to finish wins at once;
 * - the end date closes the race, ranking the rest by race pages; a race with no deadline closes when all
 *   have finished or 30 days after the winner;
 * - closing records each racer's result: place, days, XP (30 a Checkpoint passed, 100 for the win, as the
 *   Reference_Implementation reports them) and the questions they set.
 */
import type { ISODate, RaceId, RaceReader, ReaderId } from '@core/domain';
import { daysBetween } from '@core/engines/calendarDay';
import { CHECKPOINT_XP } from '@core/engines/raceGating';
import { and, count, eq, inArray, isNotNull, ne } from 'drizzle-orm';

import { passedIds } from '../db/queries/checkpoints';
import { bookPages, distanceOf, placing, racePagesOf, racers, raceRow } from '../db/queries/races';
import type { Executor } from '../db/queries/streak';
import { checkpoints, raceReaders, raceResults, races } from '../db/schema';

/** Days after the winner that a race with no deadline stays open for the others. */
export const NO_DEADLINE_GRACE_DAYS = 30;
/** XP the winner's result reports, on top of 30 a Checkpoint passed. */
export const WIN_XP = 100;

/** Whether the racer has passed every Checkpoint the other racers wrote in this race. */
async function writtenPassed(q: Executor, raceId: RaceId, reader: ReaderId): Promise<boolean> {
  const written = await q
    .select({ id: checkpoints.id })
    .from(checkpoints)
    .where(and(eq(checkpoints.race, raceId), isNotNull(checkpoints.setBy), ne(checkpoints.setBy, reader)));
  if (written.length === 0) return true;
  const passed = await passedIds(
    q,
    reader,
    written.map((c) => c.id),
  );
  return passed.size === written.length;
}

export interface Settled {
  readonly changed: boolean;
  readonly closed: boolean;
}

/** Settles one race as of `today` (the race row is locked for it). */
export async function settleRace(q: Executor, raceId: RaceId, today: ISODate): Promise<Settled> {
  await q.select({ id: races.id }).from(races).where(eq(races.id, raceId)).for('update');
  const race = await raceRow(q, raceId);
  if (race.state !== 'running') return { changed: false, closed: false };
  let changed = false;
  const { joined } = await racers(q, race, null);
  const distance = distanceOf(race, await bookPages(q, race.bookId), joined);
  for (const r of joined) {
    if (r.finishedOn === undefined && racePagesOf(race, r) >= distance && (await writtenPassed(q, race.id, r.reader.id))) {
      await q
        .update(raceReaders)
        .set({ finishedOn: today })
        .where(and(eq(raceReaders.race, race.id), eq(raceReaders.reader, r.reader.id)));
      r.finishedOn = today;
      changed = true;
    }
  }
  const first = placing(race, joined)[0];
  let winner = race.winner;
  if (winner === null && first?.finishedOn !== undefined) {
    winner = first.reader.id;
    await q.update(races).set({ winner }).where(eq(races.id, race.id));
    changed = true;
  }
  const winnerDone = joined.find((r) => r.reader.id === winner)?.finishedOn;
  const closes =
    race.endsOn !== null
      ? today > race.endsOn
      : joined.every((r) => r.finishedOn !== undefined) ||
        (winnerDone !== undefined && daysBetween(winnerDone, today) >= NO_DEADLINE_GRACE_DAYS);
  if (!closes) return { changed, closed: false };
  const endedOn = race.endsOn !== null && race.endsOn < today ? race.endsOn : today;
  await q.update(races).set({ state: 'finished', endedOn }).where(eq(races.id, race.id));
  await recordResults(q, race.id, race.startedOn, placing(race, joined));
  return { changed: true, closed: true };
}

async function recordResults(q: Executor, raceId: RaceId, startedOn: ISODate | null, order: readonly RaceReader[]): Promise<void> {
  for (const [i, r] of order.entries()) {
    const place = i + 1;
    const [set] = await q
      .select({ n: count() })
      .from(checkpoints)
      .where(and(eq(checkpoints.race, raceId), eq(checkpoints.setBy, r.reader.id)));
    await q
      .insert(raceResults)
      .values({
        race: raceId,
        reader: r.reader.id,
        place,
        daysFirstToLast: r.finishedOn !== undefined && startedOn !== null ? daysBetween(startedOn, r.finishedOn) : 0,
        xpEarned: CHECKPOINT_XP * r.checkpointsPassed + (place === 1 ? WIN_XP : 0),
        checkpointsPassed: r.checkpointsPassed,
        questionsSet: set?.n ?? 0,
      })
      .onConflictDoNothing();
  }
}

/** The running races a reader is in, settled to today: what a race read does first. */
export async function settleReadersRaces(q: Executor, reader: ReaderId, today: ISODate): Promise<boolean> {
  const mine = await q
    .select({ id: races.id })
    .from(raceReaders)
    .innerJoin(races, eq(races.id, raceReaders.race))
    .where(and(eq(raceReaders.reader, reader), eq(races.state, 'running')));
  let changed = false;
  for (const r of mine) changed = (await settleRace(q, r.id, today)).changed || changed;
  return changed;
}

/** Every running race, settled to each one's today in UTC: what the Worker runs every 15 minutes. */
export async function settleAllRaces(q: Executor, today: ISODate): Promise<number> {
  const running = await q
    .select({ id: races.id })
    .from(races)
    .where(inArray(races.state, ['running']));
  let closed = 0;
  for (const r of running) if ((await settleRace(q, r.id, today)).closed) closed += 1;
  return closed;
}
