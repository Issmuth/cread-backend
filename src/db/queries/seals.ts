/**
 * The 24 Wax_Seals and a reader's progress (Requirement 24; UI Requirement 62), computed from the reader's
 * data with the Reference_Implementation's rules where it has them (streak, books finished, clubs founded,
 * swaps done, books sent on) and from the tables that record the rest (decision I54). A seal is pressed
 * when its progress first reaches its target, and its date is recorded once.
 */
import type { BookId, ISODate, ReaderId, Seal, SealBadge } from '@core/domain';
import { LEAGUE_LADDER } from '@core/domain';
import { currentStreak } from '@core/engines/streak';
import { and, asc, count, eq, inArray, isNotNull, sql } from 'drizzle-orm';

import {
  checkpointAnswers,
  checkpoints,
  clubs,
  cohortMembers,
  cohorts,
  drawers,
  feedKudos,
  leagueResults,
  noteKudos,
  notes,
  raceReaders,
  raceResults,
  races,
  readAlongRead,
  savedWords,
  sealDefs,
  sealsPressed,
  shelfEntries,
  swaps,
} from '../schema';
import { loadStreakState, type Executor } from './streak';

/** The seal ids of the export (`vendor/cread/src/data/mock/seed/seals.ts`). */
export const SEAL = {
  days7: 'streak-7-days',
  days30: 'streak-30-days',
  days100: 'streak-100-days',
  year: 'streak-a-year',
  books5: 'books-5',
  gothic1: 'books-gothic-1',
  books10: 'books-10',
  books25: 'books-25',
  russian1: 'books-russian-novels-1',
  shortReads1: 'books-short-reads-1',
  firstRace: 'races-first-race',
  racesWon3: 'races-3-won',
  ghostRacer: 'races-ghost-racer',
  photoFinish: 'races-photo-finish',
  giltLeague: 'races-gilt-league',
  clubFounder: 'club-founder',
  firstNote: 'club-first-note',
  kindReader: 'club-kind-reader',
  byTheCalendar: 'club-by-the-calendar',
  words50: 'words-50',
  cleanRun: 'words-clean-run',
  questionSetter: 'words-question-setter',
  firstExchange: 'exchange-first',
  wellTravelled: 'exchange-well-travelled',
} as const;

/** The count seals a finish can press (UI 45.7): "5 books", "10 books", "25 books". */
export const FINISHED_COUNT_SEALS: readonly string[] = [SEAL.books5, SEAL.books10, SEAL.books25];

const n = (rows: { n: number }[]): number => rows[0]?.n ?? 0;

async function finishedIds(q: Executor, reader: ReaderId): Promise<BookId[]> {
  return (
    await q
      .select({ id: shelfEntries.bookId })
      .from(shelfEntries)
      .where(and(eq(shelfEntries.reader, reader), eq(shelfEntries.shelf, 'finished')))
  ).map((r) => r.id);
}

async function drawerBooks(q: Executor, id: 'gothic' | 'russian' | 'short'): Promise<Set<BookId>> {
  const rows = await q.select({ entries: drawers.entries }).from(drawers).where(eq(drawers.id, id));
  return new Set(
    rows.flatMap((r) =>
      r.entries.flatMap((e) => ('bookId' in e ? [e.bookId] : 'card' in e && e.card.bookId !== undefined ? [e.card.bookId] : [])),
    ),
  );
}

/** Done swaps in which the reader gave a book that reached them in an earlier swap (Reference_Implementation). */
async function booksSentOn(q: Executor, reader: ReaderId): Promise<number> {
  const done = await q
    .select()
    .from(swaps)
    .where(and(eq(swaps.state, 'done'), sql`(${swaps.a} = ${reader} or ${swaps.b} = ${reader})`))
    .orderBy(asc(swaps.doneAt));
  const received = new Set<string>();
  let sent = 0;
  for (const s of done) {
    const given = s.a === reader ? s.bookA : s.bookB;
    const got = s.a === reader ? s.bookB : s.bookA;
    if (received.has(given)) sent += 1;
    received.add(got);
  }
  return sent;
}

/** The longest run of Checkpoints passed in a row without a miss ("Clean run"). */
async function cleanRun(q: Executor, reader: ReaderId): Promise<number> {
  const rows = await q
    .select({ misses: checkpointAnswers.misses })
    .from(checkpointAnswers)
    .where(and(eq(checkpointAnswers.reader, reader), isNotNull(checkpointAnswers.passedAt)))
    .orderBy(asc(checkpointAnswers.passedAt));
  let best = 0;
  let run = 0;
  for (const r of rows) {
    run = r.misses === 0 ? run + 1 : 0;
    best = Math.max(best, run);
  }
  return best;
}

/** Races the reader won: place 1, with how they won. */
async function wins(q: Executor, reader: ReaderId) {
  return q
    .select({
      race: raceResults.race,
      ghost: sql<boolean>`(${races.rules}->>'ghostPace')::boolean`,
      startedOn: races.startedOn,
      joinedOn: raceReaders.joinedOn,
    })
    .from(raceResults)
    .innerJoin(races, eq(races.id, raceResults.race))
    .innerJoin(raceReaders, and(eq(raceReaders.race, raceResults.race), eq(raceReaders.reader, reader)))
    .where(and(eq(raceResults.reader, reader), eq(raceResults.place, 1)));
}

/** The progress of every seal the reader's data can give, by seal id. */
export async function sealProgress(q: Executor, reader: ReaderId, today: ISODate): Promise<Record<string, number>> {
  const streak = await loadStreakState(q, reader);
  const run = currentStreak(streak.lit, streak.frozen, today);
  const finished = await finishedIds(q, reader);
  const inDrawer = async (id: 'gothic' | 'russian' | 'short') => {
    const books = await drawerBooks(q, id);
    return finished.filter((b) => books.has(b)).length;
  };
  const won = await wins(q, reader);
  // a photo finish: a win with the runner-up finishing on the same day
  let photo = 0;
  for (const w of won) {
    const [mine] = await q
      .select({ on: raceReaders.finishedOn })
      .from(raceReaders)
      .where(and(eq(raceReaders.race, w.race), eq(raceReaders.reader, reader)));
    const [second] = await q
      .select({ on: raceReaders.finishedOn })
      .from(raceResults)
      .innerJoin(raceReaders, and(eq(raceReaders.race, raceResults.race), eq(raceReaders.reader, raceResults.reader)))
      .where(and(eq(raceResults.race, w.race), eq(raceResults.place, 2)));
    if (mine?.on != null && mine.on === second?.on) photo += 1;
  }
  // the highest league reached, as a step of the ladder (Paper 1 to Gilt 4)
  const leagues = [
    ...(await q.select({ l: leagueResults.to }).from(leagueResults).where(eq(leagueResults.reader, reader))).map((r) => r.l),
    ...(await q.select({ l: leagueResults.from }).from(leagueResults).where(eq(leagueResults.reader, reader))).map((r) => r.l),
    ...(
      await q
        .select({ l: cohorts.league })
        .from(cohortMembers)
        .innerJoin(cohorts, eq(cohorts.id, cohortMembers.cohort))
        .where(eq(cohortMembers.reader, reader))
    ).map((r) => r.l),
  ];
  const highest = Math.max(0, ...leagues.map((l) => LEAGUE_LADDER.indexOf(l) + 1));
  const kudos =
    n(await q.select({ n: count() }).from(noteKudos).where(eq(noteKudos.reader, reader))) +
    n(await q.select({ n: count() }).from(feedKudos).where(eq(feedKudos.reader, reader)));

  return {
    [SEAL.days7]: run,
    [SEAL.days30]: run,
    [SEAL.days100]: run,
    [SEAL.year]: run,
    [SEAL.books5]: finished.length,
    [SEAL.books10]: finished.length,
    [SEAL.books25]: finished.length,
    [SEAL.gothic1]: await inDrawer('gothic'),
    [SEAL.russian1]: await inDrawer('russian'),
    [SEAL.shortReads1]: await inDrawer('short'),
    [SEAL.firstRace]: n(await q.select({ n: count() }).from(raceResults).where(eq(raceResults.reader, reader))),
    [SEAL.racesWon3]: won.length,
    [SEAL.ghostRacer]: won.filter((w) => w.ghost && w.joinedOn !== null && w.startedOn !== null && w.joinedOn > w.startedOn).length,
    [SEAL.photoFinish]: photo,
    [SEAL.giltLeague]: highest,
    [SEAL.clubFounder]: n(await q.select({ n: count() }).from(clubs).where(eq(clubs.founder, reader))),
    [SEAL.firstNote]: n(await q.select({ n: count() }).from(notes).where(eq(notes.author, reader))),
    [SEAL.kindReader]: kudos,
    [SEAL.byTheCalendar]: Math.min(1, n(await q.select({ n: count() }).from(readAlongRead).where(eq(readAlongRead.reader, reader)))),
    [SEAL.words50]: n(await q.select({ n: count() }).from(savedWords).where(eq(savedWords.reader, reader))),
    [SEAL.cleanRun]: await cleanRun(q, reader),
    [SEAL.questionSetter]: n(
      await q
        .select({ n: count() })
        .from(checkpoints)
        .where(and(eq(checkpoints.setBy, reader), eq(checkpoints.automatic, false))),
    ),
    [SEAL.firstExchange]: n(
      await q
        .select({ n: count() })
        .from(swaps)
        .where(and(eq(swaps.state, 'done'), sql`(${swaps.a} = ${reader} or ${swaps.b} = ${reader})`)),
    ),
    [SEAL.wellTravelled]: await booksSentOn(q, reader),
  };
}

/**
 * The 24 seals with the reader's progress, pressing any that reached their target now (recorded once,
 * with today's date). Returns the seals and the ids pressed by this call.
 */
export async function computeSeals(q: Executor, reader: ReaderId, today: ISODate): Promise<{ seals: Seal[]; pressedNow: string[] }> {
  const defs = await q.select().from(sealDefs).orderBy(asc(sealDefs.position));
  const progress = await sealProgress(q, reader, today);
  const pressed = new Set(
    (await q.select({ seal: sealsPressed.seal }).from(sealsPressed).where(eq(sealsPressed.reader, reader))).map((r) => r.seal),
  );
  const pressedNow: string[] = [];
  const seals = defs.map((d): Seal => {
    const value = Math.min(progress[d.id] ?? 0, d.target);
    const isPressed = pressed.has(d.id) || value >= d.target;
    if (isPressed && !pressed.has(d.id)) pressedNow.push(d.id);
    // a pressed seal stays pressed; its progress is what the data says now, as the Reference_Implementation shows it
    return { id: d.id, family: d.family, emblem: d.emblem, tone: d.tone, progress: value, target: d.target, pressed: isPressed };
  });
  if (pressedNow.length > 0) {
    await q
      .insert(sealsPressed)
      .values(pressedNow.map((seal) => ({ reader, seal, pressedOn: today })))
      .onConflictDoNothing();
  }
  return { seals, pressedNow };
}

/** The seal a finish pressed: the count seal whose target is the finish's place on Finished (UI 45.7). */
export async function sealOfFinish(q: Executor, reader: ReaderId, place: number): Promise<SealBadge | undefined> {
  const rows = await q
    .select()
    .from(sealDefs)
    .where(and(inArray(sealDefs.id, [...FINISHED_COUNT_SEALS]), eq(sealDefs.target, place)));
  const d = rows[0];
  return d === undefined ? undefined : { id: d.id, emblem: d.emblem, tone: d.tone, pressed: true };
}
