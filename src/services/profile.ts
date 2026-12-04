/**
 * ProfileRepo (Requirements 6.7, UI Requirements 22, 26.8, 61). Ported from the Reference_Implementation
 * (`vendor/cread/src/data/mock/repos/profile.ts`): the Name_Check compares names ignoring letter case and
 * counts the reader's own name as free; saving the card is where onboarding is recorded done
 * (decision I22), so a second phone signs in to the same state.
 */
import type { MyProfile, NameCheckResult, ReaderCard, ReaderCardUpdate, ReaderId } from '@core/domain';
import { computeStreak } from '@core/engines/streak';
import { and, count, eq, lte, ne, sum } from 'drizzle-orm';

import type { Repositories } from '@core/data/repositories';
import { RepoError } from '../rpc/errors';
import { leagueStanding } from '../db/queries/league';
import { worldOf } from '../db/queries/readers';
import { friendService } from './friend';
import { friendIds } from '../db/queries/social';
import { loadStreakState, type Executor } from '../db/queries/streak';
import { checkpointAnswers, pageLog, readers, savedWords, shelfEntries } from '../db/schema';
import { lightTodayIfMet } from '../rules/dayClose';
import { releaseUpload } from './uploads';
import type { ServiceContext } from './context';
import { localDay, toWall } from './zone';

/** The shortest Trimmed_Name the Name_Check answers for (UI Requirement 22.3). */
export const MIN_NAME_LENGTH = 3;

const UNIQUE_VIOLATION = '23505';

function checkTrimmed(name: string): string {
  const trimmed = name.trim();
  if ([...trimmed].length < MIN_NAME_LENGTH)
    throw new RepoError('invalid_input', `A reader name needs ${MIN_NAME_LENGTH} or more characters`);
  return trimmed;
}

export function requireReader(ctx: Pick<ServiceContext, 'reader'>): ReaderId {
  if (ctx.reader === null) throw new RepoError('invalid_input', 'Sign in again');
  return ctx.reader;
}

/** True when another reader (deleted ones included, until their row goes) has the name. */
async function isTaken(q: Executor, trimmed: string, me: ReaderId | null): Promise<boolean> {
  const key = trimmed.toLowerCase();
  // names are unique within a world: a Demo_World has its own corvid_reads and sample readers
  const world = me === null ? '' : await worldOf(q, me);
  const [row] = await q
    .select({ id: readers.id })
    .from(readers)
    .where(
      me === null
        ? and(eq(readers.nameLower, key), eq(readers.world, world))
        : and(eq(readers.nameLower, key), eq(readers.world, world), ne(readers.id, me)),
    )
    .limit(1);
  return row !== undefined;
}

export async function readerCard(q: Executor, reader: ReaderId): Promise<ReaderCard> {
  const [row] = await q
    .select({
      name: readers.name,
      readerNo: readers.readerNo,
      memberSince: readers.memberSince,
      admitted: readers.admitted,
      face: readers.face,
    })
    .from(readers)
    .where(eq(readers.id, reader));
  if (row === undefined) throw new RepoError('not_found', 'The reader was not found');
  return row;
}

export function profileService(ctx: ServiceContext): Repositories['profile'] {
  return {
    async checkName(trimmed: string): Promise<NameCheckResult> {
      const name = checkTrimmed(trimmed);
      return { free: !(await isTaken(ctx.tx, name, ctx.reader)) };
    },

    async saveCard(card: ReaderCardUpdate): Promise<void> {
      const me = requireReader(ctx);
      const name = checkTrimmed(card.name);
      if (await isTaken(ctx.tx, name, me)) throw new RepoError('conflict', 'Another member has this name');
      try {
        await ctx.tx.update(readers).set({ name, nameLower: name.toLowerCase(), face: card.face }).where(eq(readers.id, me));
        // a colour face lets go of the photo Upload, and others see the name's letter again (decision I64)
        if (card.face.kind === 'colour') {
          const [row] = await ctx.tx.select({ avatar: readers.avatar }).from(readers).where(eq(readers.id, me));
          if (row?.avatar.kind === 'photo') {
            await releaseUpload(ctx.tx, row.avatar.photo, ctx.clock.now());
            await ctx.tx
              .update(readers)
              .set({ avatar: { kind: 'self' } })
              .where(eq(readers.id, me));
          }
        }
      } catch (error) {
        // two readers taking the same free name at once: the unique index decides
        if ((error as { code?: string }).code === UNIQUE_VIOLATION) throw new RepoError('conflict', 'Another member has this name');
        throw error;
      }
      ctx.events.invalidate([me], ['profile']);
      const friends = await friendIds(ctx.tx, me);
      if (friends.length > 0) ctx.events.invalidate(friends, ['friend', 'feed']);
    },

    async getCard(): Promise<ReaderCard> {
      return readerCard(ctx.tx, requireReader(ctx));
    },

    /** The end of onboarding, from the First_Book_Screen (decision I22): later sign-ins skip it. */
    async finishOnboarding(): Promise<void> {
      const me = requireReader(ctx);
      await ctx.tx.update(readers).set({ onboardingDone: true }).where(eq(readers.id, me));
    },

    async getMyProfile(): Promise<MyProfile> {
      const me = requireReader(ctx);
      const now = ctx.clock.now();
      const today = localDay(now, ctx.zone);
      await lightTodayIfMet(ctx.tx, me, now, ctx.zone, ctx.dailyGoal);
      const [card, league, streak, friends, finished, pages, checkpoints, due] = await Promise.all([
        readerCard(ctx.tx, me),
        leagueStanding(ctx.tx, me, now),
        loadStreakState(ctx.tx, me),
        friendIds(ctx.tx, me),
        ctx.tx
          .select({ n: count() })
          .from(shelfEntries)
          .where(and(eq(shelfEntries.reader, me), eq(shelfEntries.shelf, 'finished'))),
        ctx.tx
          .select({ n: sum(pageLog.pages) })
          .from(pageLog)
          .where(eq(pageLog.reader, me)),
        ctx.tx
          .select({ met: count(), passed: count(checkpointAnswers.passedAt) })
          .from(checkpointAnswers)
          .where(eq(checkpointAnswers.reader, me)),
        ctx.tx
          .select({ n: count() })
          .from(savedWords)
          .where(and(eq(savedWords.reader, me), lte(savedWords.due, today))),
      ]);
      const met = checkpoints[0]?.met ?? 0;
      return {
        card,
        league,
        streak: computeStreak(streak, toWall(now, ctx.zone)).current,
        booksFinished: finished[0]?.n ?? 0,
        pagesRead: Number(pages[0]?.n ?? 0),
        checkpointsPassedPct: met === 0 ? 0 : Math.round((100 * (checkpoints[0]?.passed ?? 0)) / met),
        friends: friends.length,
        wordsDueToday: due[0]?.n ?? 0,
        suggestions: (await friendService(ctx).suggestions()).length,
      };
    },
  };
}
