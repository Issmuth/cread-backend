/**
 * A reader's Checkpoints in a book and their race standings (UI Requirements 41.1 to 41.9), shared by the
 * reading, checkpoint, race and quest services; ported from the Reference_Implementation's
 * `checkpointsOf.ts`:
 *
 * - a book's automatic Checkpoints (written at publish, decision I40), and the ones other readers set
 *   in races the reader is in, unless the reader has turned "Friends can set checkpoints for me" off;
 * - a written Checkpoint replaces the automatic one at its page (UI 41.6);
 * - a standing is `raceGate` over the Furthest_Page, those Checkpoints and the ones passed (UI 41.8).
 */
import type { BookCheckpoint, BookId, Checkpoint, ReaderId } from '@core/domain';
import { raceGate, type RaceGate } from '@core/engines/raceGating';
import { and, asc, eq, inArray, isNotNull, ne, or } from 'drizzle-orm';

import { checkpointAnswers, checkpoints, raceReaders, readingStates, settings } from '../schema';
import type { Executor } from './streak';

export const CHECKPOINT_COLUMNS = {
  id: checkpoints.id,
  bookId: checkpoints.bookId,
  page: checkpoints.page,
  setBy: checkpoints.setBy,
  automatic: checkpoints.automatic,
  question: checkpoints.question,
  answers: checkpoints.answers,
  rightIndex: checkpoints.rightIndex,
  explanation: checkpoints.explanation,
  answerPage: checkpoints.answerPage,
};

export type CheckpointRow = Awaited<ReturnType<typeof selectCheckpoints>>[number];

function selectCheckpoints(q: Executor) {
  return q.select(CHECKPOINT_COLUMNS).from(checkpoints);
}

export function toCheckpoint(r: CheckpointRow): Checkpoint {
  return {
    id: r.id,
    bookId: r.bookId,
    page: r.page,
    ...(r.setBy !== null && !r.automatic ? { setBy: r.setBy } : {}),
    question: r.question,
    answers: r.answers,
    rightIndex: r.rightIndex,
    explanation: r.explanation,
    answerPage: r.answerPage,
  };
}

/** "Friends can set checkpoints for me" (UI 63.2); on until the reader turns it off. */
async function friendsMaySet(q: Executor, reader: ReaderId): Promise<boolean> {
  const [row] = await q.select({ privacy: settings.privacy }).from(settings).where(eq(settings.reader, reader));
  return row?.privacy.friendsSetCheckpoints ?? true;
}

/** The book's Checkpoints for the reader, in page order (UI 41.6). */
export async function checkpointsFor(q: Executor, reader: ReaderId, bookId: BookId): Promise<Checkpoint[]> {
  const mine = await q.select({ race: raceReaders.race }).from(raceReaders).where(eq(raceReaders.reader, reader));
  const races = mine.map((r) => r.race);
  const written = races.length > 0 && (await friendsMaySet(q, reader));
  const rows = await selectCheckpoints(q)
    .where(
      and(
        eq(checkpoints.bookId, bookId),
        written
          ? or(
              eq(checkpoints.automatic, true),
              and(inArray(checkpoints.race, races), isNotNull(checkpoints.setBy), ne(checkpoints.setBy, reader)),
            )
          : eq(checkpoints.automatic, true),
      ),
    )
    .orderBy(asc(checkpoints.page), asc(checkpoints.createdAt), asc(checkpoints.id));
  const byPage = new Map<number, CheckpointRow>();
  for (const r of rows) {
    const there = byPage.get(r.page);
    // a written question stands in for the automatic one; the first written one keeps its page
    if (there === undefined || (there.automatic && !r.automatic)) byPage.set(r.page, r);
  }
  return [...byPage.values()].sort((a, b) => a.page - b.page).map(toCheckpoint);
}

/** The ids of the Checkpoints the reader has passed. */
export async function passedIds(q: Executor, reader: ReaderId, ids: readonly string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await q
    .select({ id: checkpointAnswers.checkpoint })
    .from(checkpointAnswers)
    .where(
      and(eq(checkpointAnswers.reader, reader), inArray(checkpointAnswers.checkpoint, [...ids]), isNotNull(checkpointAnswers.passedAt)),
    );
  return new Set(rows.map((r) => r.id));
}

export async function bookCheckpoints(q: Executor, reader: ReaderId, bookId: BookId): Promise<BookCheckpoint[]> {
  const list = await checkpointsFor(q, reader, bookId);
  const passed = await passedIds(
    q,
    reader,
    list.map((c) => c.id),
  );
  return list.map((checkpoint) => ({ checkpoint, passed: passed.has(checkpoint.id) }));
}

/** The reader's standing in a book: Race_Position and Checkpoints met and passed (UI 41.8, 41.9). */
export async function standingIn(q: Executor, reader: ReaderId, bookId: BookId): Promise<RaceGate> {
  const [state] = await q
    .select({ furthest: readingStates.furthestPage })
    .from(readingStates)
    .where(and(eq(readingStates.reader, reader), eq(readingStates.bookId, bookId)));
  const list = await bookCheckpoints(q, reader, bookId);
  return raceGate(
    state?.furthest ?? 0,
    list.map((c) => c.checkpoint.page),
    list.filter((c) => c.passed).map((c) => c.checkpoint.page),
  );
}
