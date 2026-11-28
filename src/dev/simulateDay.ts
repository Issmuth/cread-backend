/**
 * Staging's "Next day" (Requirement 37.3; decision I72): the sample readers live a day as the
 * Reference_Implementation's `liveADay` has them, so races, Checkpoints and swaps can be seen playing out
 * against the real backend. Sample readers are those without an account; real accounts are left alone.
 *
 * - Each reads 10 to 25 pages of the book they turned last, passes the Checkpoints they reach, and earns
 *   the pages' XP; their race standings follow from that.
 * - Sample readers invited to a waiting race join it, and it starts.
 * - In an open swap with a real account, once that reader has the sample reader's book, the sample reader
 *   confirms having theirs.
 *
 * The pages read are drawn from the day, so the same day lived again reads the same.
 */
import type { ReaderId } from '@core/domain';
import { addDays } from '@core/engines/calendarDay';
import { and, desc, eq, gt, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';

import type { Db } from '../db/client';
import { checkpointsFor } from '../db/queries/checkpoints';
import { FORMER_READER } from '../db/queries/former';
import { standingIn } from '../db/queries/checkpoints';
import { addXp, XP_PER_PAGE } from '../db/queries/xp';
import { books, checkpointAnswers, pageLog, raceReaders, races, readers, readingStates, swaps } from '../db/schema';
import { RepoError } from '../rpc/errors';
import { exchangeStep } from '../rules/exchange';
import { RACE_DAYS } from '../services/race';
import { localDay } from '../services/zone';

const MIN_PAGES = 10;
const MAX_PAGES = 25;

/** A small deterministic generator (mulberry32) seeded by the day. */
function rngOf(seed: string): () => number {
  let h = 2166136261;
  for (const ch of seed) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return () => {
    h = (h + 0x6d2b79f5) | 0;
    let t = Math.imul(h ^ (h >>> 15), 1 | h);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface LivedDay {
  readonly readers: readonly ReaderId[];
  readonly racesStarted: number;
  readonly handovers: number;
}

export async function simulateDay(db: Db, now: number): Promise<LivedDay> {
  return db.transaction(async (q) => {
    const sample = await q
      .select({ id: readers.id, zone: readers.timeZone })
      .from(readers)
      .where(and(isNull(readers.userId), isNull(readers.deletedAt), ne(readers.id, FORMER_READER)));
    const rng = rngOf(localDay(now, 'UTC'));
    const moved: ReaderId[] = [];

    // the sample readers read
    for (const reader of sample) {
      const [state] = await q
        .select({ bookId: readingStates.bookId, furthest: readingStates.furthestPage, pages: books.pages })
        .from(readingStates)
        .innerJoin(books, eq(books.id, readingStates.bookId))
        .where(and(eq(readingStates.reader, reader.id), isNull(readingStates.finishedOn), gt(readingStates.furthestPage, 0)))
        .orderBy(sql`${readingStates.lastTurnAt} desc nulls last`, desc(readingStates.bookId))
        .limit(1);
      const want = MIN_PAGES + Math.floor(rng() * (MAX_PAGES - MIN_PAGES + 1));
      if (state === undefined) continue;
      const read = Math.min(want, Math.max(0, state.pages - state.furthest));
      if (read === 0) continue;
      const furthest = state.furthest + read;
      const day = localDay(now, reader.zone);
      await q
        .update(readingStates)
        .set({ furthestPage: furthest, lastTurnAt: now })
        .where(and(eq(readingStates.reader, reader.id), eq(readingStates.bookId, state.bookId)));
      await q
        .insert(pageLog)
        .values({ reader: reader.id, day, bookId: state.bookId, pages: read })
        .onConflictDoUpdate({ target: [pageLog.reader, pageLog.day, pageLog.bookId], set: { pages: sql`${pageLog.pages} + ${read}` } });
      await addXp(q, reader.id as ReaderId, read * XP_PER_PAGE, 'pages', now, reader.zone);
      // they pass the Checkpoints they reach
      for (const c of await checkpointsFor(q, reader.id as ReaderId, state.bookId))
        if (c.page <= furthest)
          await q
            .insert(checkpointAnswers)
            .values({ checkpoint: c.id, reader: reader.id, passedAt: now })
            .onConflictDoUpdate({
              target: [checkpointAnswers.checkpoint, checkpointAnswers.reader],
              set: { passedAt: sql`coalesce(${checkpointAnswers.passedAt}, ${now})` },
            });
      moved.push(reader.id as ReaderId);
    }

    // invited sample readers join a waiting race
    const ids = sample.map((s) => s.id);
    let racesStarted = 0;
    const waiting =
      ids.length === 0
        ? []
        : await q
            .selectDistinct({ id: races.id, bookId: races.bookId, length: races.length })
            .from(races)
            .innerJoin(raceReaders, eq(raceReaders.race, races.id))
            .where(and(eq(races.state, 'waiting'), eq(raceReaders.joined, false), inArray(raceReaders.reader, ids)));
    const today = localDay(now, 'UTC');
    for (const race of waiting) {
      const invited = await q
        .select({ reader: raceReaders.reader })
        .from(raceReaders)
        .where(and(eq(raceReaders.race, race.id), eq(raceReaders.joined, false), inArray(raceReaders.reader, ids)));
      for (const { reader } of invited) {
        const standing = await standingIn(q, reader as ReaderId, race.bookId);
        await q
          .update(raceReaders)
          .set({ joined: true, joinedOn: today, startPage: standing.racePosition })
          .where(and(eq(raceReaders.race, race.id), eq(raceReaders.reader, reader)));
        moved.push(reader as ReaderId);
      }
      const days = RACE_DAYS[race.length];
      await q
        .update(races)
        .set({ state: 'running', startedOn: today, endsOn: days === undefined ? null : addDays(today, days) })
        .where(eq(races.id, race.id));
      racesStarted += 1;
    }

    // a sample reader confirms having the real reader's book once the real reader has theirs
    let handovers = 0;
    const open =
      ids.length === 0
        ? []
        : await q
            .select()
            .from(swaps)
            .where(and(eq(swaps.state, 'open'), or(inArray(swaps.a, ids), inArray(swaps.b, ids))));
    const real = new Set((await q.select({ id: readers.id }).from(readers).where(isNotNull(readers.userId))).map((r) => r.id));
    for (const swap of open) {
      const userIsA = real.has(swap.a) && ids.includes(swap.b);
      const userIsB = real.has(swap.b) && ids.includes(swap.a);
      if (!userIsA && !userIsB) continue;
      const user = (userIsA ? swap.a : swap.b) as ReaderId;
      const userGot = userIsA ? swap.handoverB : swap.handoverA;
      const theyGot = userIsA ? swap.handoverA : swap.handoverB;
      if (!userGot || theyGot) continue;
      try {
        await exchangeStep(q, [swap.a as ReaderId, swap.b as ReaderId], { type: 'handover', swapId: swap.id, giver: user }, now);
        handovers += 1;
        moved.push(user);
      } catch (error) {
        if (!(error instanceof RepoError)) throw error;
      }
    }
    return { readers: [...new Set(moved)], racesStarted, handovers };
  });
}
