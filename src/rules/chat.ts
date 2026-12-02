/**
 * The swap chat (Requirements 22.1, 22.4; UI Requirement 60; decision I61), ported from the
 * Reference_Implementation's `chatSim.ts` without its simulated other member: both members are real.
 *
 * - a chat opens with its intro line when the Swap is agreed;
 * - it stays open while the Swap is open, and for 7 days after it is done; it closes at once when the
 *   Swap lapses or is called off, or when either member blocks the other; the "closed" line is written once;
 * - it stays readable to its two members after it closes.
 */
import type { ChatEntry, ISODate, MeetUp, ReaderId, Swap } from '@core/domain';
import { LAPSE_MS } from '@core/engines/exchangeRules';
import { and, asc, count, eq, or } from 'drizzle-orm';

import { blockedBetween } from '../db/queries/social';
import type { Executor } from '../db/queries/streak';
import { chatEntries, swaps } from '../db/schema';
import { nextWeekday, type SwapOpening } from '../seed/demoOpenings';
import { localDay } from '../services/zone';

type WithoutId<T> = T extends unknown ? Omit<T, 'id'> : never;

/** Adds an entry to the swap's chat, numbered after the last (`{swap}-{n}`, as the Reference_Implementation). */
export async function addEntry(q: Executor, swapId: string, entry: WithoutId<ChatEntry>): Promise<ChatEntry> {
  // one numbering at a time per chat
  await q.select({ id: swaps.id }).from(swaps).where(eq(swaps.id, swapId)).for('update');
  const [row] = await q.select({ n: count() }).from(chatEntries).where(eq(chatEntries.swap, swapId));
  const full = { ...entry, id: `${swapId}-${(row?.n ?? 0) + 1}` } as ChatEntry;
  await q.insert(chatEntries).values({ id: full.id, swap: swapId, author: 'from' in full ? full.from : null, entry: full, at: full.at });
  return full;
}

const MINUTE = 60_000;

/**
 * Opens the chat of a Swap just agreed, with its intro line and the scripted opening of a demo swap, if
 * any (`demoOpenings.ts`); `agreedOn` is the agreeing reader's Local_Day, from which the meet-up is dated.
 */
export async function openChat(q: Executor, swap: Swap, opening?: SwapOpening, agreedOn?: ISODate): Promise<void> {
  await addEntry(q, swap.id, { kind: 'system', event: { kind: 'intro' }, at: swap.agreedAt });
  for (const e of opening?.entries ?? []) {
    const at = swap.agreedAt + e.afterMin * MINUTE;
    if (e.kind === 'message') await addEntry(q, swap.id, { kind: 'message', from: e.from, text: e.text, at });
    else {
      const day = nextWeekday(agreedOn ?? localDay(swap.agreedAt, 'UTC'), e.weekday);
      const meetUp: MeetUp = { day, time: e.time, place: { ...e.place } };
      await addEntry(q, swap.id, { kind: 'proposal', from: e.from, meetUp, state: 'open', at });
    }
  }
}

/** When a chat closes, or null while it is open (UI 60.17, 60.18). */
export function closesAt(swap: Pick<Swap, 'state' | 'doneAt' | 'agreedAt'>, now: number, calledOffAt?: number): number | null {
  if (swap.state === 'open') return null;
  if (swap.state === 'done') {
    const at = (swap.doneAt ?? now) + LAPSE_MS;
    return now < at ? null : at;
  }
  if (swap.state === 'lapsed') return swap.agreedAt + LAPSE_MS;
  return calledOffAt ?? now;
}

export async function entriesOf(q: Executor, swapId: string): Promise<ChatEntry[]> {
  return (
    await q
      .select({ entry: chatEntries.entry })
      .from(chatEntries)
      .where(eq(chatEntries.swap, swapId))
      .orderBy(asc(chatEntries.at), asc(chatEntries.id))
  ).map((r) => r.entry);
}

/** Whether the chat is open now; a closed chat gets its "closed" line once. */
export async function chatOpen(q: Executor, swap: Swap, me: ReaderId, now: number): Promise<boolean> {
  const other = swap.a === me ? swap.b : swap.a;
  const blocked = (await blockedBetween(q, me)).has(other);
  const entries = await entriesOf(q, swap.id);
  const calledOff = entries.find((e) => e.kind === 'system' && e.event.kind === 'closed');
  const at = blocked ? now : closesAt(swap, now);
  if (at === null) return true;
  if (calledOff === undefined) await addEntry(q, swap.id, { kind: 'system', event: { kind: 'closed' }, at });
  return false;
}

/** Sets the Meet_Up from an agreed proposal: other open proposals turn past, and the system line follows. */
export async function setMeetUp(q: Executor, swapId: string, proposalId: string, meetUp: MeetUp, at: number): Promise<void> {
  for (const e of await entriesOf(q, swapId)) {
    if (e.kind !== 'proposal') continue;
    const state = e.id === proposalId ? 'agreed' : e.state === 'open' ? 'past' : e.state;
    if (state !== e.state)
      await q
        .update(chatEntries)
        .set({ entry: { ...e, state } })
        .where(eq(chatEntries.id, e.id));
  }
  await q.update(swaps).set({ meetUp }).where(eq(swaps.id, swapId));
  await addEntry(q, swapId, { kind: 'system', event: { kind: 'meetUpSet', meetUp }, at });
}

/** Calls off the reader's open Swaps with another (a block, UI 55.6), books staying with their owners. */
export async function callOffSwapsBetween(q: Executor, x: ReaderId, y: ReaderId, at: number): Promise<string[]> {
  const open = await q
    .update(swaps)
    .set({ state: 'called_off' })
    .where(and(eq(swaps.state, 'open'), or(and(eq(swaps.a, x), eq(swaps.b, y)), and(eq(swaps.a, y), eq(swaps.b, x)))))
    .returning({ id: swaps.id });
  for (const s of open) await addEntry(q, s.id, { kind: 'system', event: { kind: 'closed' }, at });
  return open.map((s) => s.id);
}
