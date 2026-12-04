/**
 * ReadingRepo (Requirements 12.1 to 12.4, 8.3; UI Requirements 27, 37, 40.2, 45), ported from the
 * Reference_Implementation (`vendor/cread/src/data/mock/repos/reading.ts`).
 *
 * The first turn past a Canonical_Page raises the Furthest_Page and logs the new pages against the
 * reader's Local_Day, with the Reading_Pace in active minutes; once the day's pages reach the daily goal
 * the day is lit (Streak_Engine). Quests, race standings and the league read the log, so they follow
 * without writes of their own. A repeated turn adds no page: retries are harmless (decision I43).
 */
import type { Repositories } from '@core/data/repositories';
import type {
  BookId,
  ChapterDoneSummary,
  DailyPart,
  DailyQuestKind,
  FinishedSummary,
  Instant,
  ReaderId,
  ReaderPosition,
  ReadingState,
  TodaySummary,
} from '@core/domain';
import { daysBetween } from '@core/engines/calendarDay';
import { turnMoment } from '@core/engines/offlineReading';
import { currentStreak, recordPagesRead } from '@core/engines/streak';
import { and, asc, desc, eq, gt, inArray, isNotNull, ne, sql } from 'drizzle-orm';

import { bookCheckpoints, standingIn } from '../db/queries/checkpoints';
import { minutesOn, pagesOn, readingPace, xpBetween } from '../db/queries/daily';
import { dailyQuests, localDayBounds } from '../db/queries/quests';
import { addXp, XP_PER_PAGE } from '../db/queries/xp';
import { raceRivals } from '../db/queries/races';
import { readerSummaries } from '../db/queries/readers';
import { sealOfFinish } from '../db/queries/seals';
import { ensureReadingState, moveToFrontOfReading, requireBook } from '../db/queries/shelves';
import { friendIds } from '../db/queries/social';
import { loadStreakState, saveStreakState, type Executor } from '../db/queries/streak';
import {
  activeMinutes,
  bookVersions,
  books,
  notes,
  pageLog,
  raceReaders,
  races,
  readingStates,
  settings,
  shelfEntries,
} from '../db/schema';
import { RepoError } from '../rpc/errors';
import { writeTurnEvents } from '../rules/feed';
import type { ServiceContext } from './context';
import { requireReader } from './profile';
import { localDay, toWall } from './zone';

type StateRow = typeof readingStates.$inferSelect;

function toState(r: StateRow | undefined, bookId: BookId): ReadingState {
  if (r === undefined) return { bookId, furthestPage: 0, positionOffset: 0 };
  return {
    bookId: r.bookId,
    furthestPage: r.furthestPage,
    positionOffset: r.positionOffset,
    ...(r.lastTurnAt !== null ? { lastTurnAt: r.lastTurnAt } : {}),
    ...(r.finishedOn !== null ? { finishedOn: r.finishedOn } : {}),
    ...(r.dailyParts ? { dailyParts: true } : {}),
  };
}

async function stateRow(q: Executor, reader: ReaderId, bookId: BookId): Promise<StateRow | undefined> {
  const [row] = await q
    .select()
    .from(readingStates)
    .where(and(eq(readingStates.reader, reader), eq(readingStates.bookId, bookId)));
  return row;
}

/** The first and last Canonical_Page of chapter `n` (1-based) of the book's current text. */
async function chapterPages(q: Executor, bookId: BookId, n: number): Promise<{ from: number; to: number }> {
  const [row] = await q
    .select({ chapters: bookVersions.chapters })
    .from(books)
    .innerJoin(bookVersions, and(eq(bookVersions.bookId, books.id), eq(bookVersions.hash, books.currentVersion)))
    .where(eq(books.id, bookId));
  if (row?.chapters == null) throw new RepoError('not_found', `Book "${bookId}" has no chapters`);
  const chapter = row.chapters[n - 1];
  if (chapter === undefined) throw new RepoError('not_found', `Chapter ${n} of "${bookId}" was not found`);
  return chapter;
}

/** The joined readers of the reader's unfinished races of the book, with their standings. */
async function raceStandings(q: Executor, reader: ReaderId, bookId: BookId, unfinishedOnly: boolean) {
  const mine = await q
    .select({ race: races.id })
    .from(raceReaders)
    .innerJoin(races, eq(races.id, raceReaders.race))
    .where(
      and(
        eq(raceReaders.reader, reader),
        eq(raceReaders.joined, true),
        eq(races.bookId, bookId),
        ...(unfinishedOnly ? [ne(races.state, 'finished')] : []),
      ),
    )
    .orderBy(asc(races.createdAt))
    .limit(1);
  const race = mine[0]?.race;
  if (race === undefined) return undefined;
  const members = await q
    .select({ reader: raceReaders.reader })
    .from(raceReaders)
    .where(and(eq(raceReaders.race, race), eq(raceReaders.joined, true)));
  const standings = await Promise.all(members.map(async (m) => ({ reader: m.reader, gate: await standingIn(q, m.reader, bookId) })));
  return { race, standings };
}

export function readingService(ctx: ServiceContext): Repositories['reading'] {
  const q = ctx.tx;
  const today = () => localDay(ctx.clock.now(), ctx.zone);

  return {
    async recordPageTurn(bookId: BookId, canonicalPage: number, readAt?: Instant): Promise<ReadingState> {
      const me = requireReader(ctx);
      const book = await requireBook(q, bookId);
      if (!Number.isInteger(canonicalPage) || canonicalPage < 1 || canonicalPage > book.pages) {
        throw new RepoError('invalid_input', `Page ${canonicalPage} is outside "${bookId}"`);
      }
      const now = ctx.clock.now();
      // a turn kept on the phone while offline counts on the day it was read, within the last 7 days
      const at = turnMoment(readAt, now);
      const day = localDay(at, ctx.zone);
      await ensureReadingState(q, me, bookId);
      // the row is locked for the call, so two phones turning at once never both count a page
      const [locked] = await q
        .select({ furthest: readingStates.furthestPage })
        .from(readingStates)
        .where(and(eq(readingStates.reader, me), eq(readingStates.bookId, bookId)))
        .for('update');
      const added = Math.max(0, canonicalPage - (locked?.furthest ?? 0));
      if (added > 0) {
        const pace = await readingPace(q, me, day);
        await q
          .update(readingStates)
          .set({ furthestPage: canonicalPage, lastTurnAt: at })
          .where(and(eq(readingStates.reader, me), eq(readingStates.bookId, bookId)));
        await q
          .insert(pageLog)
          .values({ reader: me, day, bookId, pages: added })
          .onConflictDoUpdate({ target: [pageLog.reader, pageLog.day, pageLog.bookId], set: { pages: sql`${pageLog.pages} + ${added}` } });
        await q
          .insert(activeMinutes)
          .values({ reader: me, day, minutes: added * pace })
          .onConflictDoUpdate({
            target: [activeMinutes.reader, activeMinutes.day],
            set: { minutes: sql`${activeMinutes.minutes} + ${added * pace}` },
          });
        // pages earn league XP and the XP_Balance (Requirement 14.1, decision I46)
        await addXp(q, me, added * XP_PER_PAGE, 'pages', now, ctx.zone);
        const before = await loadStreakState(q, me);
        const after = recordPagesRead(before, await pagesOn(q, me, day), ctx.dailyGoal, toWall(at, ctx.zone));
        await saveStreakState(q, me, before, after);
        // parts finished and streak milestones go to friends' feeds (Requirement 20.2)
        const wrote = await writeTurnEvents(q, me, {
          bookId,
          before: locked?.furthest ?? 0,
          after: canonicalPage,
          streakBefore: currentStreak(before.lit, before.frozen, today()),
          streakAfter: currentStreak(after.lit, after.frozen, today()),
          at: now,
          day,
        });
        const friends = await friendIds(q, me);
        ctx.events.invalidate([me], ['reading', 'streak', 'quest', 'race', 'league', 'profile', 'seal']);
        if (friends.length > 0)
          ctx.events.invalidate(friends, ['reading', 'race', 'quest', 'friend', ...(wrote > 0 ? (['feed'] as const) : [])]);
        // racers who are not friends still see the track move (Requirement 28.2)
        const rivals = (await raceRivals(q, me, bookId)).filter((r) => !friends.includes(r));
        if (rivals.length > 0) ctx.events.invalidate(rivals, ['race']);
      } else {
        await q
          .update(readingStates)
          .set({ lastTurnAt: now })
          .where(and(eq(readingStates.reader, me), eq(readingStates.bookId, bookId)));
      }
      await moveToFrontOfReading(q, me, bookId, now);
      return toState(await stateRow(q, me, bookId), bookId);
    },

    async savePosition(bookId: BookId, positionOffset: number): Promise<ReadingState> {
      const me = requireReader(ctx);
      await requireBook(q, bookId);
      if (!Number.isInteger(positionOffset) || positionOffset < 0) throw new RepoError('invalid_input', 'The position is not valid');
      const now = ctx.clock.now();
      await ensureReadingState(q, me, bookId);
      // opening a book (or moving in it) makes it the current book at once, before a page counts
      // (user, 4 Dec): it is the latest book touched, first on Reading. No event: the phone that saved
      // it refetches its own Today, and a position save comes with every screen turned.
      await q
        .update(readingStates)
        .set({ positionOffset, lastTurnAt: now })
        .where(and(eq(readingStates.reader, me), eq(readingStates.bookId, bookId)));
      await moveToFrontOfReading(q, me, bookId, now);
      return toState(await stateRow(q, me, bookId), bookId);
    },

    async getState(bookId: BookId): Promise<ReadingState> {
      const me = requireReader(ctx);
      await requireBook(q, bookId);
      return toState(await stateRow(q, me, bookId), bookId);
    },

    async listStates(): Promise<ReadingState[]> {
      const me = requireReader(ctx);
      const rows = await q.select().from(readingStates).where(eq(readingStates.reader, me)).orderBy(asc(readingStates.bookId));
      return rows.map((r) => toState(r, r.bookId));
    },

    async todaySummary(): Promise<TodaySummary> {
      const me = requireReader(ctx);
      const now = ctx.clock.now();
      const day = today();
      const [current] = await q
        .select({ bookId: readingStates.bookId })
        .from(readingStates)
        .innerJoin(
          shelfEntries,
          and(
            eq(shelfEntries.reader, readingStates.reader),
            eq(shelfEntries.bookId, readingStates.bookId),
            eq(shelfEntries.shelf, 'reading'),
          ),
        )
        .where(and(eq(readingStates.reader, me), isNotNull(readingStates.lastTurnAt)))
        .orderBy(desc(readingStates.lastTurnAt))
        .limit(1);
      const [from, to] = localDayBounds(now, ctx.zone);
      return {
        date: day,
        pagesRead: await pagesOn(q, me, day),
        currentBookId: current?.bookId ?? null,
        activeMinutes: Math.round(await minutesOn(q, me, day)),
        xpEarned: await xpBetween(q, me, from, to),
        readingPace: await readingPace(q, me, day),
      };
    },

    async setDailyParts(bookId: BookId, on: boolean): Promise<ReadingState> {
      const me = requireReader(ctx);
      await requireBook(q, bookId);
      await ensureReadingState(q, me, bookId);
      await q
        .update(readingStates)
        .set({ dailyParts: on })
        .where(and(eq(readingStates.reader, me), eq(readingStates.bookId, bookId)));
      return toState(await stateRow(q, me, bookId), bookId);
    },

    async dailyPart(bookId: BookId): Promise<DailyPart | null> {
      const me = requireReader(ctx);
      const book = await requireBook(q, bookId);
      const state = await stateRow(q, me, bookId);
      if (state?.dailyParts !== true) return null;
      // the part starts where the reader stood when their day began: today's pages in this book come off
      const readToday = await pagesOn(q, me, today(), bookId);
      const start = Math.max(0, state.furthestPage - readToday);
      const from = Math.min(book.pages, start + 1);
      const to = Math.min(book.pages, start + Math.max(1, ctx.dailyGoal));
      const read = Math.max(0, Math.min(state.furthestPage, to) - start);
      return { bookId, from, to, read, done: state.furthestPage >= to };
    },

    async friendsInBook(bookId: BookId): Promise<ReaderPosition[]> {
      const me = requireReader(ctx);
      await requireBook(q, bookId);
      const friends = await friendIds(q, me);
      if (friends.length === 0) return [];
      const rows = await q
        .select({ reader: readingStates.reader, page: readingStates.furthestPage, privacy: settings.privacy })
        .from(readingStates)
        .leftJoin(settings, eq(settings.reader, readingStates.reader))
        .where(and(eq(readingStates.bookId, bookId), inArray(readingStates.reader, friends), gt(readingStates.furthestPage, 0)));
      // a friend who turned "Show my page to friends" off is left out (UI 63.2)
      const shown = rows.filter((r) => r.privacy?.showPageToFriends !== false);
      const people = await readerSummaries(
        q,
        shown.map((r) => r.reader),
        me,
      );
      return friends.flatMap((id) => {
        const row = shown.find((r) => r.reader === id);
        const reader = people.get(id);
        return row !== undefined && reader !== undefined ? [{ reader, page: row.page }] : [];
      });
    },

    async chapterDone(bookId: BookId, chapter: number): Promise<ChapterDoneSummary> {
      const me = requireReader(ctx);
      await requireBook(q, bookId);
      const now = ctx.clock.now();
      const day = today();
      const { from, to } = await chapterPages(q, bookId, chapter);
      const inChapter = (await bookCheckpoints(q, me, bookId)).filter((c) => c.checkpoint.page >= from && c.checkpoint.page <= to);
      const questsDone: DailyQuestKind[] = (await dailyQuests(q, me, now, ctx.zone, ctx.dailyGoal))
        .filter((quest) => quest.progress >= quest.target)
        .map((quest) => quest.kind);
      const [dayFrom, dayTo] = localDayBounds(now, ctx.zone);

      // the reader directly ahead in an unfinished race of the book, and the gap before today's pages
      let race: ChapterDoneSummary['race'];
      const standings = await raceStandings(q, me, bookId, true);
      const mine = standings?.standings.find((s) => s.reader === me);
      if (standings !== undefined && mine !== undefined) {
        const ahead = standings.standings
          .filter((s) => s.gate.racePosition > mine.gate.racePosition)
          .sort((a, b) => a.gate.racePosition - b.gate.racePosition)[0];
        if (ahead !== undefined) {
          const summary = (await readerSummaries(q, [ahead.reader], me)).get(ahead.reader);
          const before = Math.max(0, mine.gate.racePosition - (await pagesOn(q, me, day, bookId)));
          if (summary !== undefined) {
            race = {
              ahead: summary,
              behind: ahead.gate.racePosition - mine.gate.racePosition,
              behindBefore: ahead.gate.racePosition - before,
            };
          }
        }
      }
      return {
        bookId,
        chapter,
        pagesToday: await pagesOn(q, me, day),
        activeMinutes: Math.round(await minutesOn(q, me, day)),
        checkpointsPassed: inChapter.filter((c) => c.passed).length,
        checkpointsInChapter: inChapter.length,
        xpToday: await xpBetween(q, me, dayFrom, dayTo),
        questsDone,
        ...(race !== undefined ? { race } : {}),
      };
    },

    async finishedSummary(bookId: BookId): Promise<FinishedSummary> {
      const me = requireReader(ctx);
      const book = await requireBook(q, bookId);
      const [onShelf] = await q
        .select({ bookId: shelfEntries.bookId })
        .from(shelfEntries)
        .where(and(eq(shelfEntries.reader, me), eq(shelfEntries.bookId, bookId), eq(shelfEntries.shelf, 'finished')));
      const state = await stateRow(q, me, bookId);
      if (onShelf === undefined || state?.finishedOn == null) throw new RepoError('not_found', `A finish of "${bookId}" was not found`);
      const [first] = await q
        .select({ day: pageLog.day })
        .from(pageLog)
        .where(and(eq(pageLog.reader, me), eq(pageLog.bookId, bookId)))
        .orderBy(asc(pageLog.day))
        .limit(1);
      const borrowedOn = state.borrowedOn ?? first?.day ?? state.finishedOn;
      const checkpoints = await bookCheckpoints(q, me, bookId);
      const standings = await raceStandings(q, me, bookId, false);
      const mine = standings?.standings.find((s) => s.reader === me);
      // the count seal this finish pressed: the one whose target is the finish's place on Finished (UI 45.7)
      const shelf = await q
        .select({ bookId: shelfEntries.bookId })
        .from(shelfEntries)
        .where(and(eq(shelfEntries.reader, me), eq(shelfEntries.shelf, 'finished')))
        .orderBy(asc(shelfEntries.position), asc(shelfEntries.addedAt));
      const seal = await sealOfFinish(q, me, shelf.findIndex((s) => s.bookId === bookId) + 1);
      const [lastPage] = await q
        .select({ id: notes.id })
        .from(notes)
        .where(and(eq(notes.bookId, bookId), eq(notes.author, me), eq(notes.lastPage, true)))
        .limit(1);
      return {
        bookId,
        borrowedOn,
        finishedOn: state.finishedOn,
        pages: book.pages,
        // a book borrowed and finished on one day took 1 day, not 0 (Requirement 12.4)
        days: Math.max(1, daysBetween(borrowedOn, state.finishedOn)),
        checkpointsPassed: checkpoints.filter((c) => c.passed).length,
        checkpoints: checkpoints.length,
        ...(standings !== undefined && mine !== undefined
          ? { racePlace: 1 + standings.standings.filter((s) => s.gate.racePosition > mine.gate.racePosition).length }
          : {}),
        ...(seal !== undefined ? { seal } : {}),
        lastPageNoteLeft: lastPage !== undefined,
      };
    },
  };
}
