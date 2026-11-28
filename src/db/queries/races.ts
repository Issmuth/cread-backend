/**
 * Races as readers see them (UI Requirements 41.8, 47 to 49), shared by the race and checkpoint services
 * and the race-close rule; ported from the Reference_Implementation's `repos/race.ts`:
 *
 * - each joined racer's standing is `raceGate` over their Furthest_Page and Checkpoints (decision I44);
 * - with Even start a racer's race pages count from the page they joined on, and the distance is the
 *   pages left for whoever started furthest back; otherwise race pages are the Race_Position;
 * - the markers are the book's automatic Checkpoints and the ones written in this race;
 * - Ghost pace shows a late joiner where the leader was after as many days.
 */
import type { BookId, ISODate, Race, RaceId, RaceReader, ReaderId, TrackMarker } from '@core/domain';
import { daysBetween } from '@core/engines/calendarDay';
import { and, asc, eq, isNull, ne, or } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import { RepoError } from '../../rpc/errors';
import { books, checkpoints, raceReaders, races, readers } from '../schema';
import { standingIn } from './checkpoints';
import { FORMER_READER } from './former';
import { readerSummaries } from './readers';
import type { Executor } from './streak';

export type RaceRow = typeof races.$inferSelect;
type Entry = typeof raceReaders.$inferSelect;

export async function raceRow(q: Executor, id: RaceId): Promise<RaceRow> {
  const [row] = await q.select().from(races).where(eq(races.id, id));
  if (row === undefined) throw new RepoError('not_found', `Race "${id}" was not found`);
  return row;
}

/** The race's readers, leaving out a reader who asked to be deleted (Requirement 7.4). */
export async function raceEntries(q: Executor, id: RaceId): Promise<Entry[]> {
  const rows = await q
    .select({ entry: raceReaders })
    .from(raceReaders)
    .innerJoin(readers, eq(readers.id, raceReaders.reader))
    .where(and(eq(raceReaders.race, id), isNull(readers.deletedAt)))
    .orderBy(asc(raceReaders.joinedOn), asc(raceReaders.reader));
  return rows.map((r) => r.entry);
}

/** A racer's race pages: from their own start page with Even start, else their Race_Position. */
export function racePagesOf(race: Pick<RaceRow, 'rules'>, r: Pick<RaceReader, 'racePosition' | 'startPage'>): number {
  return race.rules.evenStart ? Math.max(0, r.racePosition - (r.startPage ?? 0)) : r.racePosition;
}

/** The race pages every racer must cover. */
export function distanceOf(race: Pick<RaceRow, 'rules'>, pages: number, racers: readonly Pick<RaceReader, 'startPage'>[]): number {
  if (!race.rules.evenStart || racers.length === 0) return pages;
  return pages - Math.min(...racers.map((r) => r.startPage ?? 0));
}

/** Finishers in finishing order, then the rest by race pages: the places. */
export function placing(race: Pick<RaceRow, 'rules'>, racers: readonly RaceReader[]): RaceReader[] {
  const done = racers
    .filter((r) => r.finishedOn !== undefined)
    .sort((a, b) => ((a.finishedOn ?? '') < (b.finishedOn ?? '') ? -1 : (a.finishedOn ?? '') > (b.finishedOn ?? '') ? 1 : 0));
  const rest = racers.filter((r) => r.finishedOn === undefined).sort((a, b) => racePagesOf(race, b) - racePagesOf(race, a));
  return [...done, ...rest];
}

/** The race's markers: the book's automatic Checkpoints and the ones written in this race. */
export async function raceMarkers(q: Executor, race: Pick<RaceRow, 'id' | 'bookId'>): Promise<TrackMarker[]> {
  const rows = await q
    .select({ page: checkpoints.page, setBy: checkpoints.setBy, automatic: checkpoints.automatic, setterGone: readers.deletedAt })
    .from(checkpoints)
    .leftJoin(readers, eq(readers.id, checkpoints.setBy))
    .where(and(eq(checkpoints.bookId, race.bookId), or(eq(checkpoints.automatic, true), eq(checkpoints.race, race.id))))
    .orderBy(asc(checkpoints.page));
  const byPage = new Map<number, TrackMarker>();
  for (const r of rows) {
    // a setter who asked to be deleted is no longer named (Requirement 7.4)
    const marker: TrackMarker =
      r.automatic || r.setBy === null || r.setterGone !== null ? { page: r.page } : { page: r.page, setBy: r.setBy };
    // a written question stands for the automatic one at its page
    if (!byPage.has(r.page) || marker.setBy !== undefined) byPage.set(r.page, marker);
  }
  return [...byPage.values()];
}

export async function bookPages(q: Executor, bookId: BookId): Promise<number> {
  const [row] = await q.select({ pages: books.pages }).from(books).where(eq(books.id, bookId));
  return row?.pages ?? 0;
}

/** The joined racers with their standings, and the invited readers. */
export async function racers(
  q: Executor,
  race: RaceRow,
  viewer: ReaderId | null,
): Promise<{ joined: RaceReader[]; invited: Race['invited'] }> {
  const entries = await raceEntries(q, race.id);
  const people = await readerSummaries(
    q,
    entries.map((e) => e.reader),
    viewer,
  );
  const joined: RaceReader[] = [];
  for (const e of entries.filter((x) => x.joined)) {
    const reader = people.get(e.reader);
    if (reader === undefined) continue;
    const gate = await standingIn(q, e.reader, race.bookId);
    joined.push({
      reader,
      furthestPage: gate.furthestPage,
      racePosition: gate.racePosition,
      checkpointsPassed: gate.checkpointsPassed,
      checkpointsMet: gate.checkpointsMet,
      ...(gate.heldAt !== undefined ? { heldAt: gate.heldAt } : {}),
      ...(e.finishedOn !== null ? { finishedOn: e.finishedOn } : {}),
      ...(e.startPage !== null ? { startPage: e.startPage } : {}),
      ...(e.joinedOn !== null ? { joinedOn: e.joinedOn } : {}),
    });
  }
  const invited = entries
    .filter((x) => !x.joined)
    .flatMap((e) => {
      const p = people.get(e.reader);
      return p === undefined ? [] : [p];
    });
  return { joined, invited };
}

/** The race as the screens see it: its readers, distance, markers and, for a late-joining viewer, the ghost. */
export async function raceView(q: Executor, race: RaceRow, viewer: ReaderId | null, today: ISODate): Promise<Race> {
  const { joined, invited } = await racers(q, race, viewer);
  const distance = distanceOf(race, await bookPages(q, race.bookId), joined);
  const [starter] = await q.select({ gone: readers.deletedAt }).from(readers).where(eq(readers.id, race.startedBy));
  const out: Race = {
    id: race.id,
    bookId: race.bookId,
    // a starter who asked to be deleted is the former reader from then on (Requirement 7.4)
    startedBy: starter === undefined || starter.gone !== null ? FORMER_READER : race.startedBy,
    length: race.length,
    rules: race.rules,
    state: race.state,
    ...(race.startedOn !== null ? { startedOn: race.startedOn } : {}),
    ...(race.endsOn !== null ? { endsOn: race.endsOn } : {}),
    ...(race.endedOn !== null ? { endedOn: race.endedOn } : {}),
    readers: joined,
    invited,
    markers: await raceMarkers(q, race),
    distance,
    ...(race.winner !== null ? { winner: race.winner } : {}),
  };
  const me = joined.find((r) => r.reader.id === viewer);
  if (
    race.rules.ghostPace &&
    race.state === 'running' &&
    me?.joinedOn !== undefined &&
    race.startedOn !== null &&
    me.joinedOn > race.startedOn
  ) {
    const leader = placing(race, joined)[0];
    const leaderDays = Math.max(1, daysBetween(race.startedOn, today));
    const myDays = daysBetween(me.joinedOn, today);
    // the leader's pace so far, laid over the viewer's days in the race
    if (leader !== undefined && leader.reader.id !== viewer) out.ghost = Math.round((racePagesOf(race, leader) / leaderDays) * myDays);
  }
  return out;
}

/** The other joined readers of the reader's unfinished races on a book, whose tracks move as they read. */
export async function raceRivals(q: Executor, me: ReaderId, bookId: BookId): Promise<ReaderId[]> {
  const mine = alias(raceReaders, 'mine');
  const rows = await q
    .selectDistinct({ reader: raceReaders.reader })
    .from(mine)
    .innerJoin(races, eq(races.id, mine.race))
    .innerJoin(raceReaders, eq(raceReaders.race, mine.race))
    .where(
      and(
        eq(mine.reader, me),
        eq(mine.joined, true),
        eq(races.bookId, bookId),
        ne(races.state, 'finished'),
        eq(raceReaders.joined, true),
        ne(raceReaders.reader, me),
      ),
    );
  return rows.map((r) => r.reader as ReaderId);
}
