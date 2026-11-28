/**
 * The Exchange_Rules on the Database (Requirements 21.1 to 21.5; decision I60). Every exchange step runs
 * through the Shared_Core's `exchangeRules`: the slice of the exchange the step touches is loaded under row
 * locks, the engine's `apply` decides, and the difference is written back, so the rules and their refusals
 * are the engine's own:
 *
 * - a shelf whose owner turned "Show my Paper_Shelf" off is closed to swaps, and readers blocked either way
 *   are not connected (as the Reference_Implementation's `rulesState` has it);
 * - lapsing is the engine's clock step (`lapseExchange`), shared by the Worker and the reads: a request 7
 *   days old lapses with the Reference_Implementation's Inbox_Item to its maker; a Swap untouched 7 days
 *   after it was agreed lapses.
 */
import type { ExchangeBook, ExchangeState, ReaderId, RepoErrorCode, Swap, SwapRequest } from '@core/domain';
import { apply, LAPSE_MS, type ExchangeAction, type ExchangeRefusal } from '@core/engines/exchangeRules';
import { and, eq, inArray, lte, or, sql } from 'drizzle-orm';

import { addInboxItem } from '../db/queries/inbox';
import { readerSummaries } from '../db/queries/readers';
import type { Executor } from '../db/queries/streak';
import { blocks, clubMembers, friendships, paperBooks, settings, swapRequests, swaps } from '../db/schema';
import { RepoError } from '../rpc/errors';

/** The engine's refusals as the Reference_Implementation reports them (`REFUSAL_CODES`). */
export const REFUSAL_CODES: Readonly<Record<ExchangeRefusal, RepoErrorCode>> = {
  duplicate_id: 'conflict',
  unknown_book: 'not_found',
  own_book: 'invalid_input',
  closed_to_swaps: 'conflict',
  not_connected: 'conflict',
  already_asked: 'conflict',
  limit_reached: 'limit_reached',
  unknown_request: 'not_found',
  not_yours: 'invalid_input',
  book_unavailable: 'conflict',
  not_theirs: 'conflict',
  book_in_swap: 'conflict',
  unknown_swap: 'not_found',
  swap_closed: 'conflict',
  not_in_swap: 'not_found',
};

type SwapRow = typeof swaps.$inferSelect;

const toSwap = (r: SwapRow): Swap => ({
  id: r.id,
  no: r.no,
  a: r.a,
  b: r.b,
  bookA: r.bookA,
  bookB: r.bookB,
  agreedAt: r.agreedAt,
  ...(r.meetUp !== null ? { meetUp: r.meetUp } : {}),
  handover: { a: r.handoverA, b: r.handoverB },
  state: r.state,
  ...(r.doneAt !== null ? { doneAt: r.doneAt } : {}),
});

export { toSwap };

/** True when two readers are friends or share a club, and neither blocked the other (UI 58.11). */
export async function connectedReaders(q: Executor, x: ReaderId, y: ReaderId): Promise<boolean> {
  const state = await loadExchange(q, [x, y]);
  const friends = state.friends.some(([a, b]) => (a === x && b === y) || (a === y && b === x));
  return friends || state.clubs.some((c) => c.includes(x) && c.includes(y));
}

/** The exchange as the engine sees it, for the readers a step involves; their rows locked for the step. */
export async function loadExchange(q: Executor, people: readonly ReaderId[]): Promise<ExchangeState<ExchangeBook>> {
  const ids = [...new Set(people)];
  const requestRows = await q
    .select()
    .from(swapRequests)
    .where(and(eq(swapRequests.state, 'open'), or(inArray(swapRequests.from, ids), inArray(swapRequests.to, ids))))
    .for('update');
  const swapRows = await q
    .select()
    .from(swaps)
    .where(or(inArray(swaps.a, ids), inArray(swaps.b, ids)))
    .for('update');
  // the books the step can touch: the readers' own, and those their requests and swaps name
  const bookIds = [...requestRows.map((r) => r.book), ...swapRows.flatMap((s) => [s.bookA, s.bookB])];
  const bookRows = await q
    .select({ id: paperBooks.id, owner: paperBooks.owner, openToSwap: paperBooks.openToSwap, shown: settings.privacy })
    .from(paperBooks)
    .leftJoin(settings, eq(settings.reader, paperBooks.owner))
    .where(or(inArray(paperBooks.owner, ids), bookIds.length > 0 ? inArray(paperBooks.id, bookIds) : sql`false`))
    .for('update', { of: paperBooks });
  const blocked = await q
    .select({ a: blocks.blocker, b: blocks.blocked })
    .from(blocks)
    .where(or(inArray(blocks.blocker, ids), inArray(blocks.blocked, ids)));
  const apart = (x: ReaderId, y: ReaderId) => blocked.some((p) => (p.a === x && p.b === y) || (p.a === y && p.b === x));
  const friendRows = await q
    .select({ a: friendships.a, b: friendships.b })
    .from(friendships)
    .where(or(inArray(friendships.a, ids), inArray(friendships.b, ids)));
  const clubRows = await q
    .select({ club: clubMembers.club, reader: clubMembers.reader })
    .from(clubMembers)
    .where(sql`${clubMembers.club} in (select ${clubMembers.club} from ${clubMembers} where ${inArray(clubMembers.reader, ids)})`);
  const byClub = new Map<string, ReaderId[]>();
  for (const r of clubRows) byClub.set(r.club, [...(byClub.get(r.club) ?? []), r.reader]);
  return {
    // a hidden shelf takes no asks (Reference_Implementation `rulesState`)
    books: bookRows.map((b) => ({ id: b.id, owner: b.owner, openToSwap: b.openToSwap && b.shown?.showPaperShelf !== false })),
    requests: requestRows.map((r): SwapRequest => ({ id: r.id, from: r.from, to: r.to, book: r.book, madeAt: r.madeAt })),
    swaps: swapRows.map(toSwap),
    friends: friendRows.filter((f) => !apart(f.a, f.b)).map((f) => [f.a, f.b] as const),
    // readers blocked either way are not connected through a club they share
    clubs: [...byClub.values()].map((members) => members.filter((m) => !members.some((o) => o !== m && apart(m, o)))),
  };
}

/**
 * Writes the step's outcome back: requests gone are marked with how they went (the step's `ended` state, or
 * lapsed for those the clock step took), new requests inserted, swaps inserted or updated, and books that
 * changed hands moved to their new owners, closed to swaps.
 */
async function writeBack(
  q: Executor,
  before: ExchangeState<ExchangeBook>,
  after: ExchangeState<ExchangeBook>,
  ended: 'withdrawn' | 'declined' | 'agreed' | null,
  lapsedIds: ReadonlySet<string>,
): Promise<void> {
  const kept = new Set(after.requests.map((r) => r.id));
  for (const r of before.requests) {
    if (kept.has(r.id)) continue;
    await q
      .update(swapRequests)
      .set({ state: lapsedIds.has(r.id) ? 'lapsed' : (ended ?? 'withdrawn') })
      .where(eq(swapRequests.id, r.id));
  }
  const had = new Set(before.requests.map((r) => r.id));
  for (const r of after.requests) {
    if (!had.has(r.id)) await q.insert(swapRequests).values({ ...r, state: 'open' });
  }
  const beforeSwaps = new Map(before.swaps.map((s) => [s.id, s]));
  for (const s of after.swaps) {
    const row = {
      no: s.no,
      a: s.a,
      b: s.b,
      bookA: s.bookA,
      bookB: s.bookB,
      agreedAt: s.agreedAt,
      handoverA: s.handover.a,
      handoverB: s.handover.b,
      state: s.state,
      doneAt: s.doneAt ?? null,
    };
    const was = beforeSwaps.get(s.id);
    if (was === undefined) await q.insert(swaps).values({ id: s.id, ...row });
    else if (JSON.stringify(was) !== JSON.stringify(s)) await q.update(swaps).set(row).where(eq(swaps.id, s.id));
  }
  const beforeBooks = new Map(before.books.map((b) => [b.id, b]));
  for (const b of after.books) {
    const was = beforeBooks.get(b.id);
    // only a change of hands is the engine's to write; openToSwap is masked by privacy in the slice
    if (was !== undefined && was.owner !== b.owner)
      await q.update(paperBooks).set({ owner: b.owner, openToSwap: b.openToSwap }).where(eq(paperBooks.id, b.id));
  }
}

/** Runs one exchange step for `people` through the engine; a refusal is a RepoError with the engine's code. */
export async function exchangeStep(
  q: Executor,
  people: readonly ReaderId[],
  action: ExchangeAction,
  now: number,
): Promise<ExchangeState<ExchangeBook>> {
  const before = await loadExchange(q, people);
  const result = apply(before, action, now);
  const lapsed = new Set(result.events.flatMap((e) => (e.type === 'request_lapsed' ? [e.request.id] : [])));
  if (!result.ok) {
    // the clock step still stands: lapses are written even when the action is refused
    await writeBack(q, before, result.state, null, lapsed);
    await recordLapses(
      q,
      result.events.flatMap((e) => (e.type === 'request_lapsed' ? [e] : [])),
    );
    throw new RepoError(REFUSAL_CODES[result.reason], `The Exchange_Rules refused: ${result.reason}`);
  }
  const ended =
    action.type === 'withdraw'
      ? 'withdrawn'
      : action.type === 'answer'
        ? action.accept
          ? 'agreed'
          : 'declined'
        : action.type === 'ask'
          ? 'withdrawn'
          : null;
  await writeBack(q, before, result.state, ended, lapsed);
  await recordLapses(
    q,
    result.events.flatMap((e) => (e.type === 'request_lapsed' ? [e] : [])),
  );
  return result.state;
}

type Lapse = { request: SwapRequest; at: number };

/** "{owner} did not answer your request for {title} in 7 days." (Reference_Implementation `lapsedItem`). */
async function recordLapses(q: Executor, lapses: readonly Lapse[]): Promise<ReaderId[]> {
  const told: ReaderId[] = [];
  for (const { request, at } of lapses) {
    const [book] = await q.select({ title: paperBooks.title }).from(paperBooks).where(eq(paperBooks.id, request.book));
    const owner = (await readerSummaries(q, [request.to], null)).get(request.to);
    if (book === undefined || owner === undefined) continue;
    await addInboxItem(q, {
      id: `inbox-lapsed-${request.id}`,
      reader: request.from,
      from: request.to,
      kind: 'request_lapsed',
      message: [{ text: owner.name, bold: true }, { text: ` did not answer your request for ${book.title} in 7 days.` }],
      detail: 'Your request place is free again',
      action: { kind: 'open', style: 'icon', to: { screen: 'exchange' } },
      at,
    });
    told.push(request.from);
  }
  return told;
}

/**
 * The clock step for everyone, or only the readers given: requests open 7 days and swaps untouched 7 days
 * after they were agreed lapse (Requirement 21.4). Returns the readers told and the swaps that lapsed.
 */
export async function lapseExchange(q: Executor, now: number, only?: readonly ReaderId[]): Promise<{ told: ReaderId[]; swaps: string[] }> {
  const cutoff = now - LAPSE_MS;
  const scope = only === undefined ? sql`true` : or(inArray(swapRequests.from, [...only]), inArray(swapRequests.to, [...only]));
  const old = await q
    .update(swapRequests)
    .set({ state: 'lapsed' })
    .where(and(eq(swapRequests.state, 'open'), lte(swapRequests.madeAt, cutoff), scope))
    .returning();
  const told = await recordLapses(
    q,
    old.map((r) => ({ request: { id: r.id, from: r.from, to: r.to, book: r.book, madeAt: r.madeAt }, at: r.madeAt + LAPSE_MS })),
  );
  const swapScope = only === undefined ? sql`true` : or(inArray(swaps.a, [...only]), inArray(swaps.b, [...only]));
  const lapsed = await q
    .update(swaps)
    .set({ state: 'lapsed' })
    .where(and(eq(swaps.state, 'open'), eq(swaps.handoverA, false), eq(swaps.handoverB, false), lte(swaps.agreedAt, cutoff), swapScope))
    .returning({ id: swaps.id });
  return { told, swaps: lapsed.map((s) => s.id) };
}
