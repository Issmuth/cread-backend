/**
 * FriendRepo (Requirements 20.1, 20.3, 20.5, 20.6, 31.1; UI Requirements 53, 55, 61, 65.5, 65.6, 80.5),
 * ported from the Reference_Implementation (`vendor/cread/src/data/mock/repos/friend.ts`). What the mock
 * keeps as seed records is derived here from the reader's data (decision I56):
 *
 * - a friend's row: their streak, or the days since they last read; their latest open book;
 * - a profile: league, streak and Friend_Streak stamps, races won between the two, books on both readers'
 *   shelves, what they read with the reader (races and clubs), their Paper_Shelf, their pressed seals;
 * - suggestions: club mates first, then the top readers of the reader's cohort, none a friend or blocked.
 *
 * Blocking hides the two readers from each other everywhere (Requirement 20.3); the friendship row stays,
 * so unblocking restores it, as in the Reference_Implementation.
 */
import { randomInt } from 'node:crypto';

import type { Repositories } from '@core/data/repositories';
import type {
  BlockedReader,
  FriendListItem,
  FriendProfile,
  FriendRequest,
  FriendRequestId,
  FriendStatus,
  ReaderId,
  ReaderStamp,
  ReaderSuggestion,
  ReaderSummary,
  ReadingNowItem,
} from '@core/domain';
import { daysBetween } from '@core/engines/calendarDay';
import { currentStreak, friendStreak } from '@core/engines/streak';
import { and, asc, desc, eq, gt, inArray, isNull, ne, or, sql } from 'drizzle-orm';

import { addInboxItem } from '../db/queries/inbox';
import { leagueView, weeklyRank } from '../db/queries/league';
import { weekEndAfter } from '../rules/weekClose';
import { LIST_CAPS } from '../db/queries/page';
import { readerSummaries, worldOf } from '../db/queries/readers';
import { readSettings } from '../db/queries/settings';
import { blockedBetween, friendIds } from '../db/queries/social';
import { loadStreakState, type Executor } from '../db/queries/streak';
import {
  blocks,
  bookVersions,
  books,
  clubMembers,
  clubs,
  friendRequests,
  friendships,
  inboxItems,
  inviteCodes,
  moderationQueue,
  paperBooks,
  raceReaders,
  raceResults,
  races,
  readers,
  readingStates,
  sealDefs,
  sealsPressed,
  shelfEntries,
  swapRequests,
  weeklyXp,
} from '../db/schema';
import { RepoError } from '../rpc/errors';
import { callOffSwapsBetween } from '../rules/chat';
import { newId } from '../shared/ids';
import type { ServiceContext } from './context';
import { requireReader } from './profile';
import { localDay, toWall } from './zone';

const INVITE_CODE_LENGTH = 8;
/** Friend requests a reader may send in a day (Requirement 31.2). */
export const FRIEND_REQUESTS_PER_DAY = 50;
/** Suggestions shown at most. */
const SUGGESTIONS = 6;

export const friendshipKey = (x: ReaderId, y: ReaderId) => (x < y ? { a: x, b: y } : { a: y, b: x });

/** A reader the caller may see: real, not deleted, not blocked either way. */
async function visibleReader(q: Executor, me: ReaderId, id: ReaderId): Promise<ReaderSummary> {
  if (id === me) throw new RepoError('invalid_input', 'That is the reader themself');
  const [row] = await q.select({ id: readers.id, deletedAt: readers.deletedAt }).from(readers).where(eq(readers.id, id));
  if (row === undefined || row.deletedAt !== null || (await blockedBetween(q, me)).has(id))
    throw new RepoError('not_found', `Reader "${id}" was not found`);
  const summary = (await readerSummaries(q, [id], me)).get(id);
  if (summary === undefined) throw new RepoError('not_found', `Reader "${id}" was not found`);
  return summary;
}

/** The reader's XP this week, 0 before they earn any. */
async function weeklyXpOf(q: Executor, reader: ReaderId, now: number): Promise<number> {
  const [row] = await q
    .select({ xp: weeklyXp.xp })
    .from(weeklyXp)
    .where(and(eq(weeklyXp.reader, reader), eq(weeklyXp.weekEnd, weekEndAfter(now))));
  return row?.xp ?? 0;
}

/** A friend's row status: their streak, or the days since they last read (Reference_Implementation `statusOf`). */
async function statusOf(q: Executor, id: ReaderId, today: string): Promise<FriendStatus> {
  const days = await loadStreakState(q, id);
  const streak = currentStreak(days.lit, days.frozen, today);
  if (streak > 0) return { kind: 'streak', days: streak };
  const last = [...days.lit].sort().pop();
  return { kind: 'quiet', days: last ? daysBetween(last, today) : 0 };
}

async function areFriends(q: Executor, x: ReaderId, y: ReaderId): Promise<boolean> {
  const key = friendshipKey(x, y);
  const [row] = await q
    .select({ a: friendships.a })
    .from(friendships)
    .where(and(eq(friendships.a, key.a), eq(friendships.b, key.b)));
  return row !== undefined;
}

/** Makes two readers friends (once). */
export async function befriend(q: Executor, x: ReaderId, y: ReaderId, at: number): Promise<void> {
  await q
    .insert(friendships)
    .values({ ...friendshipKey(x, y), since: at })
    .onConflictDoNothing();
}

export function friendService(ctx: ServiceContext): Repositories['friend'] {
  const q = ctx.tx;
  const today = () => localDay(ctx.clock.now(), ctx.zone);

  async function requestView(me: ReaderId, r: typeof friendRequests.$inferSelect): Promise<FriendRequest> {
    const people = await readerSummaries(q, [r.from], me);
    // a friend the two share, the first by id
    const mine = new Set(await friendIds(q, me));
    const mutual = (await friendIds(q, r.from)).filter((id) => mine.has(id)).sort()[0];
    const friendOf = mutual === undefined ? undefined : (await readerSummaries(q, [mutual], me)).get(mutual);
    const from = people.get(r.from);
    if (from === undefined) throw new RepoError('not_found', 'The reader of the request was not found');
    return {
      id: r.id,
      from,
      at: r.at,
      xp: await weeklyXpOf(q, r.from, ctx.clock.now()),
      ...(friendOf !== undefined ? { friendOf } : {}),
      ...(r.state !== 'open' ? { answer: r.state } : {}),
    };
  }

  return {
    async list(): Promise<FriendListItem[]> {
      const me = requireReader(ctx);
      const ids = (await friendIds(q, me)).sort();
      const people = await readerSummaries(q, ids, me);
      const out: FriendListItem[] = [];
      for (const id of ids) {
        const reader = people.get(id);
        if (reader === undefined) continue;
        // the latest book first, then how many others they have open (UI review)
        const open = await q
          .select({ bookId: readingStates.bookId })
          .from(readingStates)
          .where(and(eq(readingStates.reader, id), gt(readingStates.furthestPage, 0), isNull(readingStates.finishedOn)))
          .orderBy(desc(readingStates.lastTurnAt), asc(readingStates.bookId));
        out.push({
          reader,
          status: await statusOf(q, id, today()),
          ...(open[0] !== undefined ? { readingBookId: open[0].bookId } : {}),
          ...(open.length > 1 ? { otherBooks: open.length - 1 } : {}),
        });
      }
      return out;
    },

    async requests(): Promise<FriendRequest[]> {
      const me = requireReader(ctx);
      const hidden = await blockedBetween(q, me);
      // a request from a reader who asked to be deleted goes at once (Requirement 7.4)
      const rows = (
        await q
          .select({ request: friendRequests })
          .from(friendRequests)
          .innerJoin(readers, eq(readers.id, friendRequests.from))
          .where(and(eq(friendRequests.to, me), isNull(readers.deletedAt)))
          .orderBy(desc(friendRequests.at))
      ).map((r) => r.request);
      const out: FriendRequest[] = [];
      for (const r of rows) if (!hidden.has(r.from)) out.push(await requestView(me, r));
      return out;
    },

    async answerRequest(id: FriendRequestId, accept: boolean): Promise<FriendRequest> {
      const me = requireReader(ctx);
      const [request] = await q
        .select()
        .from(friendRequests)
        .where(and(eq(friendRequests.id, id), eq(friendRequests.to, me)))
        .for('update');
      if (request === undefined) throw new RepoError('not_found', `Friend request "${id}" was not found`);
      if (request.state !== 'open') throw new RepoError('conflict', 'The request is already answered');
      const answer = accept ? 'accepted' : 'declined';
      await q.update(friendRequests).set({ state: answer }).where(eq(friendRequests.id, id));
      if (accept) await befriend(q, me, request.from, ctx.clock.now());
      await q
        .update(inboxItems)
        .set({ action: { kind: 'answerFriend', requestId: id, answer } })
        .where(and(eq(inboxItems.reader, me), sql`${inboxItems.action}->>'requestId' = ${id}`));
      ctx.events.invalidate([me], ['friend', 'inbox', 'feed', 'profile']);
      if (accept) ctx.events.invalidate([request.from], ['friend', 'feed', 'profile']);
      return requestView(me, { ...request, state: answer });
    },

    async profile(readerId: ReaderId): Promise<FriendProfile> {
      const me = requireReader(ctx);
      const reader = await visibleReader(q, me, readerId);
      const [row] = await q
        .select({ readerNo: readers.readerNo, memberSince: readers.memberSince })
        .from(readers)
        .where(eq(readers.id, readerId));
      const wall = toWall(ctx.clock.now(), ctx.zone);
      const theirs = await loadStreakState(q, readerId);
      const streak = currentStreak(theirs.lit, theirs.frozen, today());
      const together = friendStreak(await loadStreakState(q, me), theirs, wall);
      // their place in this week's ranking, once they have XP this week
      const rank = await weeklyRank(q, readerId, ctx.clock.now());
      const stamps: ReaderStamp[] = [
        ...(rank !== null ? [{ kind: 'league' as const, rank }] : []),
        ...(streak > 0 ? [{ kind: 'streak' as const, days: streak }] : []),
        ...(together > 0 ? [{ kind: 'friendStreak' as const, days: together }] : []),
      ];

      // races both raced, and who won them
      const shared = await q
        .select({ race: raceReaders.race })
        .from(raceReaders)
        .where(
          and(
            eq(raceReaders.reader, me),
            eq(raceReaders.joined, true),
            sql`${raceReaders.race} in (select ${raceReaders.race} from ${raceReaders} where ${raceReaders.reader} = ${readerId} and ${raceReaders.joined})`,
          ),
        );
      const raceIds = shared.map((r) => r.race);
      const winners =
        raceIds.length === 0
          ? []
          : await q
              .select({ reader: raceResults.reader })
              .from(raceResults)
              .where(and(inArray(raceResults.race, raceIds), eq(raceResults.place, 1)));
      const racesWon = { you: winners.filter((w) => w.reader === me).length, them: winners.filter((w) => w.reader === readerId).length };

      const shelfOf = async (id: ReaderId) =>
        new Set((await q.select({ b: shelfEntries.bookId }).from(shelfEntries).where(eq(shelfEntries.reader, id))).map((r) => r.b));
      const mineShelf = await shelfOf(me);
      const booksInCommon = [...(await shelfOf(readerId))].filter((b) => mineShelf.has(b)).length;

      // what they read with the reader: running races, then clubs both are in
      const readingNow: ReadingNowItem[] = [];
      const page = async (id: ReaderId, bookId: string) =>
        (
          await q
            .select({ p: readingStates.furthestPage })
            .from(readingStates)
            .where(and(eq(readingStates.reader, id), eq(readingStates.bookId, bookId)))
        )[0]?.p ?? 0;
      if (raceIds.length > 0) {
        const running = await q
          .select({ id: races.id, bookId: races.bookId })
          .from(races)
          .where(and(inArray(races.id, raceIds), eq(races.state, 'running')));
        for (const r of running) {
          const [theirPage, myPage] = [await page(readerId, r.bookId), await page(me, r.bookId)];
          readingNow.push({
            bookId: r.bookId,
            via: { kind: 'race', raceId: r.id, page: theirPage },
            note: theirPage >= myPage ? { kind: 'ahead', pages: theirPage - myPage } : { kind: 'behind', pages: myPage - theirPage },
          });
        }
      }
      const sharedClubs = await q
        .select({ id: clubs.id, name: clubs.name, bookId: clubs.bookId })
        .from(clubMembers)
        .innerJoin(clubs, eq(clubs.id, clubMembers.club))
        .where(
          and(
            eq(clubMembers.reader, me),
            sql`${clubs.id} in (select ${clubMembers.club} from ${clubMembers} where ${clubMembers.reader} = ${readerId})`,
          ),
        );
      for (const c of sharedClubs) {
        const [version] = await q
          .select({ chapters: bookVersions.chapters })
          .from(books)
          .innerJoin(bookVersions, and(eq(bookVersions.bookId, books.id), eq(bookVersions.hash, books.currentVersion)))
          .where(eq(books.id, c.bookId));
        const theirPage = await page(readerId, c.bookId);
        const chapter = Math.max(1, (version?.chapters ?? []).filter((ch) => ch.from <= theirPage).length);
        readingNow.push({ bookId: c.bookId, via: { kind: 'club', clubId: c.id, chapter }, note: { kind: 'club', clubName: c.name } });
      }

      const settings = await readSettings(q, readerId);
      const [open] = settings.privacy.showPaperShelf
        ? await q
            .select({ n: sql<number>`count(*)::int` })
            .from(paperBooks)
            .where(and(eq(paperBooks.owner, readerId), eq(paperBooks.openToSwap, true)))
        : [{ n: 0 }];
      const [asked] = await q
        .select({ id: swapRequests.id })
        .from(swapRequests)
        .where(and(eq(swapRequests.from, me), eq(swapRequests.to, readerId), eq(swapRequests.state, 'open')))
        .limit(1);
      const [toYou] = await q
        .select({ id: swapRequests.id, book: swapRequests.book })
        .from(swapRequests)
        .where(and(eq(swapRequests.from, readerId), eq(swapRequests.to, me), eq(swapRequests.state, 'open')))
        .limit(1);
      const tag =
        toYou !== undefined
          ? { kind: 'asksForYours' as const, bookId: toYou.book }
          : asked !== undefined
            ? { kind: 'youAsked' as const }
            : undefined;

      const seals = await q
        .select({ id: sealDefs.id, emblem: sealDefs.emblem, tone: sealDefs.tone })
        .from(sealsPressed)
        .innerJoin(sealDefs, eq(sealDefs.id, sealsPressed.seal))
        .where(eq(sealsPressed.reader, readerId))
        .orderBy(asc(sealDefs.position));
      return {
        reader,
        readerNo: row?.readerNo ?? 0,
        memberSince: row?.memberSince ?? '',
        stamps,
        racesWon,
        booksInCommon,
        readingNow,
        paper: { openToSwap: open?.n ?? 0, ...(tag !== undefined ? { tag } : {}) },
        seals: seals.map((s) => ({ ...s, pressed: true })),
        sealsPressed: seals.length,
        requestToYou: toYou !== undefined,
      };
    },

    async suggestions(): Promise<ReaderSuggestion[]> {
      const me = requireReader(ctx);
      const friends = new Set(await friendIds(q, me));
      const hidden = await blockedBetween(q, me);
      const skip = (id: ReaderId) => id === me || friends.has(id) || hidden.has(id);
      const picked = new Map<ReaderId, ReaderSuggestion['reason']>();
      // club mates first, by club
      const mates = await q
        .select({ reader: clubMembers.reader, clubId: clubs.id, clubName: clubs.name })
        .from(clubMembers)
        .innerJoin(clubs, eq(clubs.id, clubMembers.club))
        .innerJoin(readers, eq(readers.id, clubMembers.reader))
        .where(
          and(
            isNull(readers.deletedAt),
            sql`${clubMembers.club} in (select ${clubMembers.club} from ${clubMembers} where ${clubMembers.reader} = ${me})`,
          ),
        )
        .orderBy(asc(clubs.name), asc(clubMembers.reader));
      for (const m of mates)
        if (!skip(m.reader) && !picked.has(m.reader)) picked.set(m.reader, { kind: 'club', clubId: m.clubId, clubName: m.clubName });
      // then the top of this week's ranking and the readers around the reader
      const league = await leagueView(q, me, ctx.clock.now());
      for (const row of league.rows)
        if (!skip(row.reader.id) && !picked.has(row.reader.id)) picked.set(row.reader.id, { kind: 'league', rank: row.rank });
      const chosen = [...picked].slice(0, SUGGESTIONS);
      const people = await readerSummaries(
        q,
        chosen.map(([id]) => id),
        me,
      );
      const asked = new Set(
        (
          await q
            .select({ to: friendRequests.to })
            .from(friendRequests)
            .where(and(eq(friendRequests.from, me), eq(friendRequests.state, 'open')))
        ).map((r) => r.to),
      );
      const out: ReaderSuggestion[] = [];
      for (const [id, reason] of chosen) {
        const reader = people.get(id);
        if (reader !== undefined) out.push({ reader, reason, xp: await weeklyXpOf(q, id, ctx.clock.now()), requested: asked.has(id) });
      }
      return out;
    },

    async searchReaders(query: string): Promise<ReaderSummary[]> {
      const me = requireReader(ctx);
      const term = query.trim().toLowerCase();
      if (term === '') return [];
      const hidden = await blockedBetween(q, me);
      const rows = await q
        .select({ id: readers.id })
        .from(readers)
        .where(
          and(
            ne(readers.id, me),
            isNull(readers.deletedAt),
            eq(readers.world, await worldOf(q, me)),
            sql`${readers.nameLower} like ${`%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`}`,
          ),
        )
        .orderBy(asc(readers.nameLower))
        .limit(LIST_CAPS.readerSearch);
      const ids = rows.map((r) => r.id).filter((id) => !hidden.has(id));
      const people = await readerSummaries(q, ids, me);
      return ids.flatMap((id) => {
        const p = people.get(id);
        return p === undefined ? [] : [p];
      });
    },

    async sendRequest(readerId: ReaderId): Promise<void> {
      const me = requireReader(ctx);
      const [blocked] = await q
        .select({ x: blocks.blocker })
        .from(blocks)
        .where(or(and(eq(blocks.blocker, me), eq(blocks.blocked, readerId)), and(eq(blocks.blocker, readerId), eq(blocks.blocked, me))));
      if (blocked !== undefined) throw new RepoError('conflict', 'The reader is blocked');
      await visibleReader(q, me, readerId);
      if (await areFriends(q, me, readerId)) return;
      const now = ctx.clock.now();
      // their request to the reader is answered by asking back
      const [theirs] = await q
        .select({ id: friendRequests.id })
        .from(friendRequests)
        .where(and(eq(friendRequests.from, readerId), eq(friendRequests.to, me), eq(friendRequests.state, 'open')));
      if (theirs !== undefined) {
        await q.update(friendRequests).set({ state: 'accepted' }).where(eq(friendRequests.id, theirs.id));
        await befriend(q, me, readerId, now);
        ctx.events.invalidate([me, readerId], ['friend', 'feed', 'profile']);
        return;
      }
      const [open] = await q
        .select({ id: friendRequests.id })
        .from(friendRequests)
        .where(and(eq(friendRequests.from, me), eq(friendRequests.to, readerId), eq(friendRequests.state, 'open')));
      if (open !== undefined) return;
      const [today] = await q
        .select({ n: sql<number>`count(*)::int` })
        .from(friendRequests)
        .where(and(eq(friendRequests.from, me), gt(friendRequests.at, now - 86_400_000)));
      if ((today?.n ?? 0) >= FRIEND_REQUESTS_PER_DAY) throw new RepoError('limit_reached', 'Too many friend requests today');
      const id = newId('fr');
      await q.insert(friendRequests).values({ id, from: me, to: readerId, at: now, state: 'open' });
      const name = (await readerSummaries(q, [me], null)).get(me)?.name ?? 'A reader';
      await addInboxItem(q, {
        id: `inbox-${id}`,
        reader: readerId,
        from: me,
        kind: 'friend_request',
        message: [{ text: name, bold: true }, { text: ' wants to be friends.' }],
        action: { kind: 'answerFriend', requestId: id },
        at: now,
      });
      ctx.jobs.enqueue({
        name: 'push-send',
        data: { reader: readerId, kind: 'friend_request', from: me, requestId: id },
        key: `push:friend_request:${id}`,
      });
      ctx.events.invalidate([readerId], ['inbox', 'friend']);
      ctx.events.invalidate([me], ['friend']);
    },

    async remove(readerId: ReaderId): Promise<void> {
      const me = requireReader(ctx);
      await visibleReader(q, me, readerId);
      const key = friendshipKey(me, readerId);
      await q.delete(friendships).where(and(eq(friendships.a, key.a), eq(friendships.b, key.b)));
      ctx.events.invalidate([me, readerId], ['friend', 'feed', 'profile']);
    },

    async report(readerId: ReaderId): Promise<void> {
      const me = requireReader(ctx);
      const reader = await visibleReader(q, me, readerId);
      // the subject as it is now, for the reviewers (Requirement 31.1)
      await q.insert(moderationQueue).values({
        id: newId('report'),
        reporter: me,
        subjectKind: 'reader',
        subjectId: readerId,
        snapshot: { name: reader.name, avatar: reader.avatar },
        at: ctx.clock.now(),
        state: 'open',
      });
    },

    async block(readerId: ReaderId): Promise<void> {
      const me = requireReader(ctx);
      if (readerId === me) throw new RepoError('invalid_input', 'That is the reader themself');
      const [row] = await q.select({ id: readers.id }).from(readers).where(eq(readers.id, readerId));
      if (row === undefined) throw new RepoError('not_found', `Reader "${readerId}" was not found`);
      await q.insert(blocks).values({ blocker: me, blocked: readerId, at: ctx.clock.now() }).onConflictDoNothing();
      // their open requests either way are put away
      await q
        .update(friendRequests)
        .set({ state: 'declined' })
        .where(
          and(
            eq(friendRequests.state, 'open'),
            or(
              and(eq(friendRequests.from, me), eq(friendRequests.to, readerId)),
              and(eq(friendRequests.from, readerId), eq(friendRequests.to, me)),
            ),
          ),
        );
      // any Swap between them is called off, books staying with their owners (Requirement 20.3)
      await callOffSwapsBetween(q, me, readerId, ctx.clock.now());
      ctx.events.invalidate([me, readerId], ['friend', 'feed', 'note', 'exchange', 'swap', 'chat', 'league', 'profile']);
    },

    async unblock(readerId: ReaderId): Promise<void> {
      const me = requireReader(ctx);
      await q.delete(blocks).where(and(eq(blocks.blocker, me), eq(blocks.blocked, readerId)));
      ctx.events.invalidate([me, readerId], ['friend', 'feed', 'note', 'exchange', 'profile']);
    },

    async blocked(): Promise<BlockedReader[]> {
      const me = requireReader(ctx);
      const rows = await q.select({ id: blocks.blocked }).from(blocks).where(eq(blocks.blocker, me)).orderBy(asc(blocks.at));
      const people = await readerSummaries(
        q,
        rows.map((r) => r.id),
        me,
      );
      return rows.flatMap((r) => {
        const p = people.get(r.id);
        return p === undefined ? [] : [p];
      });
    },

    async createInviteLink(): Promise<string> {
      const me = requireReader(ctx);
      const alphabet = '0123456789abcdefghijklmnopqrstuvwxyz';
      const code = Array.from({ length: INVITE_CODE_LENGTH }, () => alphabet[randomInt(alphabet.length)]).join('');
      await q.insert(inviteCodes).values({ code, reader: me, at: ctx.clock.now() });
      return `cread://invite/${code}`;
    },
  };
}
