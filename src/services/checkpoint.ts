/**
 * CheckpointRepo (Requirements 15.1 to 15.3, 15.6; UI Requirements 41, 43, 44), ported from the
 * Reference_Implementation (`vendor/cread/src/data/mock/repos/checkpoint.ts`):
 *
 * - a reader sees a book's automatic Checkpoints and those written in their races, unless they turned
 *   "Friends can set checkpoints for me" off;
 * - a Checkpoint they have not passed is sent without its answer: right index 0, no explanation and no
 *   answer page (Requirement 15.2, decision I51); a miss names the answer page, a pass shows it whole;
 * - a first right answer passes it once and earns 30 XP; a miss costs nothing;
 * - passages are the latest 5-page runs the reader has read past every racer behind; a written question is
 *   verified against the passage's text with the Checkpoint_Engine before it is set.
 */
import { randomInt } from 'node:crypto';

import type { Repositories } from '@core/data/repositories';
import type {
  AnswerIndex,
  BookCheckpoint,
  BookId,
  Checkpoint,
  CheckpointDraft,
  CheckpointId,
  CheckpointOutcome,
  DraftQuestion,
  Passage,
  RaceId,
  ReaderId,
  VerifyResult,
} from '@core/domain';
import { PARAGRAPH_SEPARATOR } from '@core/domain';
import { verifyQuestion } from '@core/engines/checkpoints';
import { CHECKPOINT_XP, passCheckpoint } from '@core/engines/raceGating';
import { and, eq, sql } from 'drizzle-orm';

import { bookCheckpoints, CHECKPOINT_COLUMNS, checkpointsFor, passedIds, toCheckpoint } from '../db/queries/checkpoints';
import { raceEntries, raceRow, racers } from '../db/queries/races';
import { requireBook } from '../db/queries/shelves';
import { addXp } from '../db/queries/xp';
import { checkpointAnswers, checkpoints, readingStates } from '../db/schema';
import { RepoError } from '../rpc/errors';
import { writeRereading } from '../rules/feed';
import type { BookTextLoader } from '../storage/bookText';
import { newId } from '../shared/ids';
import type { ServiceContext } from './context';
import { requireReader } from './profile';
import { localDay } from './zone';

/** The longest passage the Write_Screen offers, in Canonical_Pages (UI 44.2). */
export const PASSAGE_PAGES = 5;
/** How many passages the Write_Screen offers. */
export const PASSAGE_COUNT = 3;

/** A Checkpoint as a reader who has not passed it may see it: no answer (decision I51). */
export function masked(c: Checkpoint): Checkpoint {
  return { ...c, rightIndex: 0, explanation: '', answerPage: 0 };
}

export interface CheckpointServiceDeps {
  readonly texts: BookTextLoader;
}

export function checkpointService(deps: CheckpointServiceDeps) {
  return (ctx: ServiceContext): Repositories['checkpoint'] => {
    const q = ctx.tx;

    const shown = (c: Checkpoint, passed: boolean, me: ReaderId): Checkpoint => (passed || c.setBy === me ? c : masked(c));

    /** The Checkpoint if the reader may see it: in their view of its book, or written by them. */
    async function visible(me: ReaderId, id: CheckpointId): Promise<Checkpoint> {
      const [row] = await q.select(CHECKPOINT_COLUMNS).from(checkpoints).where(eq(checkpoints.id, id));
      if (row === undefined) throw new RepoError('not_found', `Checkpoint "${id}" was not found`);
      const c = toCheckpoint(row);
      if (c.setBy === me) return c;
      if (!(await checkpointsFor(q, me, row.bookId)).some((x) => x.id === id))
        throw new RepoError('not_found', `Checkpoint "${id}" was not found`);
      return c;
    }

    async function myRace(me: ReaderId, raceId: RaceId) {
      const race = await raceRow(q, raceId);
      if (!(await raceEntries(q, raceId)).some((e) => e.reader === me && e.joined))
        throw new RepoError('not_found', `Race "${raceId}" was not found`);
      return race;
    }

    async function checkDraft(me: ReaderId, draft: CheckpointDraft) {
      const race = await myRace(me, draft.raceId);
      if (race.bookId !== draft.bookId) throw new RepoError('invalid_input', 'The book is not the race book');
      const { pages } = await requireBook(q, draft.bookId);
      const { from, to } = draft.passage;
      if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to > pages || from > to || to - from >= PASSAGE_PAGES) {
        throw new RepoError('invalid_input', 'The passage is not valid');
      }
      return race;
    }

    async function verifyIn(me: ReaderId, draft: CheckpointDraft): Promise<VerifyResult> {
      await checkDraft(me, draft);
      const book = await deps.texts(q, draft.bookId);
      if (book === null) return { found: false };
      return verifyQuestion(draft, draft.passage, {
        text: book.paragraphs.join(PARAGRAPH_SEPARATOR),
        canonicalOffsets: book.canonicalOffsets,
      });
    }

    const tellRacers = async (raceId: RaceId, me: ReaderId) => {
      const others = (await raceEntries(q, raceId)).map((e) => e.reader).filter((r) => r !== me);
      if (others.length > 0) ctx.events.invalidate(others, ['race', 'checkpoint']);
    };

    return {
      async get(id: CheckpointId): Promise<Checkpoint> {
        const me = requireReader(ctx);
        const c = await visible(me, id);
        return shown(c, (await passedIds(q, me, [id])).has(id), me);
      },

      async forBook(bookId: BookId): Promise<BookCheckpoint[]> {
        const me = requireReader(ctx);
        await requireBook(q, bookId);
        return (await bookCheckpoints(q, me, bookId)).map((b) => ({ checkpoint: shown(b.checkpoint, b.passed, me), passed: b.passed }));
      },

      async answer(id: CheckpointId, answer: AnswerIndex): Promise<CheckpointOutcome> {
        const me = requireReader(ctx);
        const c = await visible(me, id);
        await q.insert(checkpointAnswers).values({ checkpoint: id, reader: me }).onConflictDoNothing();
        // one outcome at a time per reader and Checkpoint, so a pass is counted once (Requirement 15.3)
        const [row] = await q
          .select({ passedAt: checkpointAnswers.passedAt })
          .from(checkpointAnswers)
          .where(and(eq(checkpointAnswers.checkpoint, id), eq(checkpointAnswers.reader, me)))
          .for('update');
        if (answer !== c.rightIndex) {
          if (row?.passedAt == null) {
            await q
              .update(checkpointAnswers)
              .set({ misses: sql`${checkpointAnswers.misses} + 1` })
              .where(and(eq(checkpointAnswers.checkpoint, id), eq(checkpointAnswers.reader, me)));
          }
          // a miss sends the reader back to reread, which their friends see (Requirement 20.2)
          await writeRereading(q, me, id, c.page, ctx.clock.now(), localDay(ctx.clock.now(), ctx.zone));
          return { right: false, answerPage: c.answerPage };
        }
        if (row?.passedAt != null) return { right: true, xp: 0 };
        const now = ctx.clock.now();
        const list = await checkpointsFor(q, me, c.bookId);
        const passedBefore = await passedIds(
          q,
          me,
          list.map((x) => x.id),
        );
        const [state] = await q
          .select({ furthest: readingStates.furthestPage })
          .from(readingStates)
          .where(and(eq(readingStates.reader, me), eq(readingStates.bookId, c.bookId)));
        const pass = passCheckpoint(
          state?.furthest ?? 0,
          list.map((x) => x.page),
          list.filter((x) => passedBefore.has(x.id)).map((x) => x.page),
          c.page,
        );
        const xp = pass.ok ? pass.xp : CHECKPOINT_XP;
        await q
          .update(checkpointAnswers)
          .set({ passedAt: now })
          .where(and(eq(checkpointAnswers.checkpoint, id), eq(checkpointAnswers.reader, me)));
        await addXp(q, me, xp, 'checkpoint', now, ctx.zone);
        ctx.events.invalidate([me], ['checkpoint', 'race', 'quest', 'league', 'streak', 'reading', 'profile', 'seal']);
        const raceIds = (await q.select({ race: checkpoints.race }).from(checkpoints).where(eq(checkpoints.id, id)))[0]?.race;
        if (raceIds != null) await tellRacers(raceIds, me);
        return { right: true, xp };
      },

      async passages(raceId: RaceId): Promise<Passage[]> {
        const me = requireReader(ctx);
        const race = await myRace(me, raceId);
        const { joined } = await racers(q, race, me);
        const mine = joined.find((r) => r.reader.id === me);
        if (mine === undefined) return [];
        const behind = joined.filter((r) => r.reader.id !== me && r.furthestPage < mine.furthestPage);
        if (behind.length === 0) return [];
        const lowest = Math.max(...behind.map((r) => r.furthestPage)) + 1;
        const out: Passage[] = [];
        for (let to = mine.furthestPage; to >= lowest && out.length < PASSAGE_COUNT; to -= PASSAGE_PAGES) {
          out.push({ from: Math.max(lowest, to - PASSAGE_PAGES + 1), to });
        }
        return out;
      },

      async draft(raceId: RaceId): Promise<DraftQuestion | null> {
        await myRace(requireReader(ctx), raceId);
        // no method saves a draft, so there is none to resume (decision I52)
        return null;
      },

      verify: (draft: CheckpointDraft) => verifyIn(requireReader(ctx), draft),

      async set(draft: CheckpointDraft): Promise<Checkpoint> {
        const me = requireReader(ctx);
        const result = await verifyIn(me, draft);
        if (!result.found) throw new RepoError('invalid_input', 'The question does not verify against its passage');
        const rightIndex = randomInt(3) as AnswerIndex;
        const answers = [...draft.wrongAnswers];
        answers.splice(rightIndex, 0, draft.rightAnswer);
        const row = {
          id: newId('cp'),
          bookId: draft.bookId,
          page: draft.passage.to,
          race: draft.raceId,
          setBy: me,
          question: draft.question,
          answers: [answers[0] ?? '', answers[1] ?? '', answers[2] ?? ''] as [string, string, string],
          rightIndex,
          // the Write_Screen asks for no explanation (UI 44.1)
          explanation: '',
          answerPage: result.page,
          createdAt: ctx.clock.now(),
        };
        await q.insert(checkpoints).values(row);
        await tellRacers(draft.raceId, me);
        // the racers it is for are told on their phones too, as their settings allow (Requirement 29.2)
        for (const e of await raceEntries(q, draft.raceId))
          if (e.reader !== me)
            ctx.jobs.enqueue({
              name: 'push-send',
              data: { reader: e.reader, kind: 'checkpoint_set', from: me, checkpointId: row.id, bookId: row.bookId },
              key: `push:checkpoint_set:${row.id}:${e.reader}`,
            });
        return {
          id: row.id,
          bookId: row.bookId,
          page: row.page,
          setBy: me,
          question: row.question,
          answers: row.answers,
          rightIndex,
          explanation: '',
          answerPage: row.answerPage,
        };
      },
    };
  };
}
