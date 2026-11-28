/**
 * ChatRepo (Requirements 22.1 to 22.5; UI Requirement 60), ported from the Reference_Implementation
 * (`vendor/cread/src/data/mock/repos/chat.ts`) with both members real: only the two members of a Swap reach
 * its chat; messages of 1 to 240 characters, at most 30 a minute; proposals, agreements and "another time";
 * every change refused with `conflict` once the chat is closed (decision I61). Each change tells both
 * members' phones and pushes to the other member.
 */
import type { Repositories } from '@core/data/repositories';
import type { ChatEntry, ChatEntryId, MeetPlaceOption, MeetUpProposal, ReaderId, Swap, SwapChat, SwapId } from '@core/domain';
import { and, asc, count, eq, gte, isNotNull, sql } from 'drizzle-orm';

import { readerSummaries } from '../db/queries/readers';
import { chatEntries, clubMembers, clubs, savedPlaces } from '../db/schema';
import { RepoError } from '../rpc/errors';
import { addEntry, chatOpen, entriesOf, setMeetUp } from '../rules/chat';
import type { ServiceContext } from './context';
import { savePlace } from './place';
import { requireReader } from './profile';
import { mySwap } from './swap';
import { localDay } from './zone';

/** A message's length (UI 60.4). */
export const MAX_MESSAGE = 240;
/** Messages a member may send a minute (Requirement 22.5). */
export const MESSAGES_PER_MINUTE = 30;
/** "Another time" (Reference_Implementation `ANOTHER_TIME_MESSAGE`). */
export const ANOTHER_TIME_MESSAGE = 'That time does not work for me. I will suggest another.';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const CLOCK_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const PLACE_TYPES = ['café', 'library', 'bookshop', 'museum'];

export function chatService(ctx: ServiceContext): Repositories['chat'] {
  const q = ctx.tx;
  const now = () => ctx.clock.now();
  const otherOf = (swap: Swap, me: ReaderId) => (swap.a === me ? swap.b : swap.a);

  async function view(me: ReaderId, swap: Swap): Promise<SwapChat> {
    const open = await chatOpen(q, swap, me, now());
    const other = otherOf(swap, me);
    const reader = (await readerSummaries(q, [other], me)).get(other);
    if (reader === undefined) throw new RepoError('not_found', `The chat of swap "${swap.id}" was not found`);
    return { swapId: swap.id, with: reader, entries: await entriesOf(q, swap.id), typing: false, open };
  }

  /** Runs a change on an open chat: refused with conflict once closed; tells both members. */
  async function change(swapId: SwapId, recipe: (me: ReaderId, swap: Swap) => Promise<void>, push: string): Promise<SwapChat> {
    const me = requireReader(ctx);
    const swap = await mySwap(q, me, swapId, now());
    if (!(await chatOpen(q, swap, me, now()))) throw new RepoError('conflict', 'The chat is closed');
    await recipe(me, swap);
    const other = otherOf(swap, me);
    ctx.events.invalidate([me, other], ['chat', 'swap']);
    ctx.jobs.enqueue({ name: 'push-send', data: { reader: other, kind: push, from: me, swapId }, key: `push:${push}:${swapId}:${now()}` });
    return view(me, await mySwap(q, me, swapId, now()));
  }

  async function proposalToMe(me: ReaderId, swapId: SwapId, proposalId: ChatEntryId): Promise<Extract<ChatEntry, { kind: 'proposal' }>> {
    const proposal = (await entriesOf(q, swapId)).find(
      (e): e is Extract<ChatEntry, { kind: 'proposal' }> => e.kind === 'proposal' && e.id === proposalId,
    );
    if (proposal === undefined) throw new RepoError('not_found', `Proposal "${proposalId}" was not found`);
    if (proposal.from === me) throw new RepoError('invalid_input', 'The proposal is the reader’s own');
    if (proposal.state !== 'open') throw new RepoError('conflict', 'The proposal is no longer open');
    return proposal;
  }

  return {
    async get(swapId: SwapId): Promise<SwapChat> {
      const me = requireReader(ctx);
      return view(me, await mySwap(q, me, swapId, now()));
    },

    async send(swapId: SwapId, text: string): Promise<SwapChat> {
      const message = text.trim();
      if (message.length === 0 || text.length > MAX_MESSAGE)
        throw new RepoError('invalid_input', `A message of 1 to ${MAX_MESSAGE} characters`);
      return change(
        swapId,
        async (me) => {
          const [recent] = await q
            .select({ n: count() })
            .from(chatEntries)
            .where(and(eq(chatEntries.author, me), gte(chatEntries.at, now() - 60_000), sql`${chatEntries.entry}->>'kind' = 'message'`));
          if ((recent?.n ?? 0) >= MESSAGES_PER_MINUTE) throw new RepoError('limit_reached', 'Too many messages this minute');
          await addEntry(q, swapId, { kind: 'message', from: me, text: message, at: now() });
        },
        'chat_message',
      );
    },

    async propose(swapId: SwapId, proposal: MeetUpProposal): Promise<SwapChat> {
      if (!ISO_DATE.test(proposal.day)) throw new RepoError('invalid_input', 'The day is a date');
      if (!CLOCK_TIME.test(proposal.time)) throw new RepoError('invalid_input', 'The time is HH:MM');
      if (proposal.place.name.trim().length === 0 || !PLACE_TYPES.includes(proposal.place.type))
        throw new RepoError('invalid_input', 'Only a named public place can be proposed');
      if (proposal.day < localDay(now(), ctx.zone)) throw new RepoError('invalid_input', 'The day has passed');
      return change(
        swapId,
        async (me) => {
          if (proposal.saveToMyPlaces) await savePlace(q, me, proposal.place, now(), ctx.zone);
          const meetUp = { day: proposal.day, time: proposal.time, place: { ...proposal.place } };
          await addEntry(q, swapId, { kind: 'proposal', from: me, meetUp, state: 'open', at: now() });
        },
        'chat_proposal',
      );
    },

    async agree(swapId: SwapId, proposalId: ChatEntryId): Promise<SwapChat> {
      return change(
        swapId,
        async (me) => {
          const proposal = await proposalToMe(me, swapId, proposalId);
          await setMeetUp(q, swapId, proposal.id, proposal.meetUp, now());
        },
        'chat_agreed',
      );
    },

    async declineProposal(swapId: SwapId, proposalId: ChatEntryId): Promise<SwapChat> {
      return change(
        swapId,
        async (me) => {
          const proposal = await proposalToMe(me, swapId, proposalId);
          await q
            .update(chatEntries)
            .set({ entry: { ...proposal, state: 'past' } })
            .where(eq(chatEntries.id, proposal.id));
          await addEntry(q, swapId, { kind: 'message', from: me, text: ANOTHER_TIME_MESSAGE, at: now() });
        },
        'chat_message',
      );
    },

    async meetPlaces(swapId: SwapId): Promise<MeetPlaceOption[]> {
      const me = requireReader(ctx);
      const swap = await mySwap(q, me, swapId, now());
      const other = otherOf(swap, me);
      // the meeting places of clubs both members are in, then the reader's saved places (UI 60.10)
      const shared = await q
        .select({ name: clubs.name, meeting: clubs.meeting })
        .from(clubMembers)
        .innerJoin(clubs, eq(clubs.id, clubMembers.club))
        .where(
          and(
            eq(clubMembers.reader, me),
            isNotNull(clubs.meeting),
            sql`${clubs.id} in (select ${clubMembers.club} from ${clubMembers} where ${clubMembers.reader} = ${other})`,
          ),
        )
        .orderBy(asc(clubMembers.joinedAt));
      const fromClubs: MeetPlaceOption[] = shared.flatMap((c) =>
        c.meeting === null ? [] : [{ source: 'club' as const, place: { ...c.meeting.place }, clubName: c.name }],
      );
      const saved = await q
        .select({ place: savedPlaces.place })
        .from(savedPlaces)
        .where(eq(savedPlaces.reader, me))
        .orderBy(asc(savedPlaces.savedAt));
      return [...fromClubs, ...saved.map((s) => ({ source: 'saved' as const, place: { ...s.place } }))];
    },
  };
}
