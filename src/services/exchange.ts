/**
 * ExchangeRepo (Requirements 21.1 to 21.3, 21.5, 26.2; UI Requirements 56 to 59, 63.7), ported from the
 * Reference_Implementation (`vendor/cread/src/data/mock/repos/exchange.ts`). Every request step runs
 * through the Shared_Core's Exchange_Rules (`exchangeStep`), after the clock step lapses what is old:
 *
 * - a Paper_Shelf shows only to its owner's friends and club mates, and not at all once the owner turns
 *   "Show my Paper_Shelf" off;
 * - an ask goes to the owner as an Inbox_Item and a push, with the 3-request and one-per-owner limits;
 * - agreeing makes the Swap with the next swap number; the second handover moves both books.
 */
import type { Repositories } from '@core/data/repositories';
import type {
  HandoverWho,
  NewPaperBook,
  PaperBook,
  PaperBookId,
  PaperBookUpdate,
  PaperShelfOwner,
  PaperShelfTag,
  ReaderId,
  RequestId,
  SpineSpec,
  Swap,
  SwapAnswer,
  SwapId,
  SwapRequest,
  SwapRequestView,
  TheirShelf,
} from '@core/domain';
import { PAPER_CONDITIONS } from '@core/domain';
import { and, asc, count, desc, eq, isNull, max, or, sql } from 'drizzle-orm';

import { addInboxItem } from '../db/queries/inbox';
import { readerSummaries } from '../db/queries/readers';
import { readSettings } from '../db/queries/settings';
import { blockedBetween, friendIds } from '../db/queries/social';
import type { Executor } from '../db/queries/streak';
import { clubMembers, inboxItems, paperBooks, readers, shelfEntries, swapRequests, swaps } from '../db/schema';
import { RepoError } from '../rpc/errors';
import { addEntry, openChat } from '../rules/chat';
import { exchangeStep, lapseExchange, toSwap } from '../rules/exchange';
import { newId } from '../shared/ids';
import { loadBooks } from './catalogue';
import { releaseUpload, useUpload } from './uploads';
import { isUploadRef } from '../storage/uploads';
import type { ServiceContext } from './context';
import { requireReader } from './profile';
import { openingFor } from '../seed/demoOpenings';
import { localDay } from './zone';

/** The Add_Own_Screen's field limits (UI 57.6). */
const MAX_TITLE = 60;
const MAX_AUTHOR = 40;
/** The Add_Own_Screen's Spine without a picture (UI 57.9). */
const OWN_SPINE = { w: 32, h: 146, cloth: '#4f3f31', title: '#eadcbf' } as const;

type BookRow = typeof paperBooks.$inferSelect;

export const asPaperBook = (r: BookRow): PaperBook => ({
  id: r.id,
  owner: r.owner,
  openToSwap: r.openToSwap,
  ...(r.catalogueId !== null ? { catalogueId: r.catalogueId } : {}),
  title: r.title,
  author: r.author,
  ...(r.year !== null ? { year: r.year } : {}),
  condition: r.condition,
  ...(r.edition !== null ? { edition: r.edition } : {}),
  spine: r.spine,
  ...(r.cover !== null ? { cover: r.cover } : {}),
  addedOn: r.addedOn,
});

/** How the reader reaches a member's Paper_Shelf, or null when it is not theirs to see (UI 56.9; Requirement 21.2). */
export async function relationTo(q: Executor, me: ReaderId, id: ReaderId): Promise<PaperShelfOwner['relation'] | null> {
  if (id === me || (await blockedBetween(q, me)).has(id)) return null;
  const [row] = await q.select({ deletedAt: readers.deletedAt }).from(readers).where(eq(readers.id, id));
  if (row === undefined || row.deletedAt !== null) return null;
  if (!(await readSettings(q, id)).privacy.showPaperShelf) return null;
  if ((await friendIds(q, me)).includes(id)) return 'friend';
  const [shared] = await q
    .select({ c: clubMembers.club })
    .from(clubMembers)
    .where(
      and(
        eq(clubMembers.reader, id),
        sql`${clubMembers.club} in (select ${clubMembers.club} from ${clubMembers} where ${clubMembers.reader} = ${me})`,
      ),
    )
    .limit(1);
  return shared === undefined ? null : 'club';
}

export function exchangeService(ctx: ServiceContext): Repositories['exchange'] {
  const q = ctx.tx;
  const now = () => ctx.clock.now();

  /** The clock step for the reader: what is 7 days old lapses before a read (Reference_Implementation `settled`). */
  async function settled(me: ReaderId): Promise<void> {
    const { told, swaps: lapsed } = await lapseExchange(q, now(), [me]);
    if (told.length > 0) ctx.events.invalidate(told, ['inbox', 'exchange']);
    if (lapsed.length > 0) ctx.events.invalidate([me], ['swap', 'chat', 'exchange']);
  }

  async function myBook(me: ReaderId, id: PaperBookId): Promise<BookRow> {
    const [row] = await q
      .select()
      .from(paperBooks)
      .where(and(eq(paperBooks.id, id), eq(paperBooks.owner, me)));
    if (row === undefined) throw new RepoError('not_found', `Paper book "${id}" is not on the reader's shelf`);
    return row;
  }

  async function tagFor(me: ReaderId, id: ReaderId, books: readonly BookRow[]): Promise<PaperShelfTag | undefined> {
    const open = await q
      .select({ from: swapRequests.from, to: swapRequests.to, book: swapRequests.book })
      .from(swapRequests)
      .where(
        and(
          eq(swapRequests.state, 'open'),
          or(and(eq(swapRequests.from, id), eq(swapRequests.to, me)), and(eq(swapRequests.from, me), eq(swapRequests.to, id))),
        ),
      );
    const toMe = open.find((r) => r.from === id);
    if (toMe !== undefined) return { kind: 'asksForYours', bookId: toMe.book };
    if (open.some((r) => r.from === me)) return { kind: 'youAsked' };
    const upNext = new Set(
      (
        await q
          .select({ b: shelfEntries.bookId })
          .from(shelfEntries)
          .where(and(eq(shelfEntries.reader, me), eq(shelfEntries.shelf, 'upNext')))
      ).map((r) => r.b),
    );
    const n = books.filter((b) => b.catalogueId !== null && upNext.has(b.catalogueId)).length;
    return n > 0 ? { kind: 'onYourUpNext', count: n } : undefined;
  }

  async function ownerView(me: ReaderId, id: ReaderId): Promise<{ owner: PaperShelfOwner; books: BookRow[] } | null> {
    const relation = await relationTo(q, me, id);
    if (relation === null) return null;
    const books = await q.select().from(paperBooks).where(eq(paperBooks.owner, id)).orderBy(asc(paperBooks.addedOn), asc(paperBooks.id));
    const reader = (await readerSummaries(q, [id], me)).get(id);
    if (reader === undefined) return null;
    const [done] = await q
      .select({ n: count() })
      .from(swaps)
      .where(and(eq(swaps.state, 'done'), or(eq(swaps.a, id), eq(swaps.b, id))));
    const tag = await tagFor(me, id, books);
    return {
      owner: {
        reader,
        relation,
        onPaper: books.length,
        openToSwap: books.filter((b) => b.openToSwap).length,
        swapsDone: done?.n ?? 0,
        ...(tag !== undefined ? { tag } : {}),
      },
      books,
    };
  }

  async function requestView(me: ReaderId, r: typeof swapRequests.$inferSelect): Promise<SwapRequestView> {
    const people = await readerSummaries(q, [r.from, r.to], me);
    const [book] = await q.select().from(paperBooks).where(eq(paperBooks.id, r.book));
    const from = people.get(r.from);
    const to = people.get(r.to);
    if (from === undefined || to === undefined || book === undefined) throw new RepoError('not_found', `Request "${r.id}" was not found`);
    return { request: { id: r.id, from: r.from, to: r.to, book: r.book, madeAt: r.madeAt }, from, to, book: asPaperBook(book) };
  }

  async function nextSwapNo(): Promise<string> {
    const [row] = await q.select({ no: max(swaps.no) }).from(swaps);
    return String((Number(row?.no ?? '0') || 0) + 1).padStart(4, '0');
  }

  /** The scripted swap's own number while it is free (each Demo_World plays the same script), else the next. */
  async function swapNoFor(opening: { readonly no: string } | undefined): Promise<string> {
    if (opening !== undefined) {
      const [taken] = await q.select({ id: swaps.id }).from(swaps).where(eq(swaps.no, opening.no)).limit(1);
      if (taken === undefined) return opening.no;
    }
    return nextSwapNo();
  }

  const markInbox = async (me: ReaderId, id: RequestId, outcome: { agreed: SwapId } | { declined: true }) => {
    await q
      .update(inboxItems)
      .set({ action: { kind: 'answerSwap', requestId: id, outcome } })
      .where(
        and(eq(inboxItems.reader, me), sql`${inboxItems.action}->>'kind' = 'answerSwap'`, sql`${inboxItems.action}->>'requestId' = ${id}`),
      );
  };

  return {
    async myShelf(): Promise<PaperBook[]> {
      const me = requireReader(ctx);
      await settled(me);
      return (await q.select().from(paperBooks).where(eq(paperBooks.owner, me)).orderBy(asc(paperBooks.addedOn), asc(paperBooks.id))).map(
        asPaperBook,
      );
    },

    async addPaperBook(book: NewPaperBook): Promise<PaperBook> {
      const me = requireReader(ctx);
      const title = book.title.trim();
      const author = book.author.trim();
      if (title.length === 0 || title.length > MAX_TITLE) throw new RepoError('invalid_input', `A title of 1 to ${MAX_TITLE} characters`);
      if (author.length === 0 || author.length > MAX_AUTHOR)
        throw new RepoError('invalid_input', `An author of 1 to ${MAX_AUTHOR} characters`);
      if (!PAPER_CONDITIONS.includes(book.condition)) throw new RepoError('invalid_input', 'Unknown condition');
      // an own book is added once: the same title and author again is the same book (UI 57.10)
      if (book.catalogueId === undefined) {
        const [same] = await q
          .select()
          .from(paperBooks)
          .where(
            and(
              eq(paperBooks.owner, me),
              isNull(paperBooks.catalogueId),
              sql`lower(${paperBooks.title}) = ${title.toLowerCase()}`,
              sql`lower(${paperBooks.author}) = ${author.toLowerCase()}`,
            ),
          );
        if (same !== undefined) return asPaperBook(same);
      }
      const edition = book.edition?.trim() ? book.edition.trim() : null;
      let row: BookRow;
      const base = {
        id: newId('paper'),
        owner: me,
        title,
        author,
        condition: book.condition,
        openToSwap: book.openToSwap,
        edition,
        addedOn: localDay(now(), ctx.zone),
      };
      if (book.catalogueId !== undefined) {
        const [cat] = await loadBooks(q, [book.catalogueId]);
        if (cat === undefined) throw new RepoError('not_found', `Book "${book.catalogueId}" was not found`);
        row = { ...base, catalogueId: cat.id, year: cat.year, spine: { ...cat.spine }, cover: { ...cat.cover } };
      } else {
        const spine: SpineSpec = {
          w: OWN_SPINE.w,
          h: OWN_SPINE.h,
          title,
          cloth: book.spineColours?.cloth ?? OWN_SPINE.cloth,
          titleColour: book.spineColours?.title ?? OWN_SPINE.title,
        };
        // a photo the reader uploaded is taken into use; a phone-only URI is kept as it came (decision I64)
        if (book.coverUri !== undefined && isUploadRef(book.coverUri)) await useUpload(q, me, book.coverUri, ['ownCover', 'paperPhoto']);
        row = { ...base, catalogueId: null, year: null, spine, cover: book.coverUri ? { kind: 'photo', uri: book.coverUri } : null };
      }
      await q.insert(paperBooks).values(row);
      ctx.events.invalidate([me], ['exchange']);
      return asPaperBook(row);
    },

    async updatePaperBook(id: PaperBookId, update: PaperBookUpdate): Promise<PaperBook> {
      const me = requireReader(ctx);
      if (update.condition !== undefined && !PAPER_CONDITIONS.includes(update.condition))
        throw new RepoError('invalid_input', 'Unknown condition');
      const row = await myBook(me, id);
      const next = {
        ...row,
        ...(update.condition !== undefined ? { condition: update.condition } : {}),
        ...(update.openToSwap !== undefined ? { openToSwap: update.openToSwap } : {}),
      };
      await q.update(paperBooks).set({ condition: next.condition, openToSwap: next.openToSwap }).where(eq(paperBooks.id, id));
      ctx.events.invalidate([me, ...(await friendIds(q, me))], ['exchange']);
      return asPaperBook(next);
    },

    async removePaperBook(id: PaperBookId): Promise<void> {
      const me = requireReader(ctx);
      await settled(me);
      await myBook(me, id);
      const [inSwap] = await q
        .select({ id: swaps.id })
        .from(swaps)
        .where(and(eq(swaps.state, 'open'), or(eq(swaps.bookA, id), eq(swaps.bookB, id))));
      if (inSwap !== undefined) throw new RepoError('conflict', 'The book is in a swap');
      await q
        .update(swapRequests)
        .set({ state: 'withdrawn' })
        .where(and(eq(swapRequests.book, id), eq(swapRequests.state, 'open')));
      const [gone] = await q.delete(paperBooks).where(eq(paperBooks.id, id)).returning({ cover: paperBooks.cover });
      if (gone?.cover?.kind === 'photo') await releaseUpload(q, gone.cover.uri, now());
      ctx.events.invalidate([me], ['exchange']);
    },

    async shelvesToBrowse(): Promise<PaperShelfOwner[]> {
      const me = requireReader(ctx);
      await settled(me);
      const mates = await q
        .selectDistinct({ id: clubMembers.reader })
        .from(clubMembers)
        .where(sql`${clubMembers.club} in (select ${clubMembers.club} from ${clubMembers} where ${clubMembers.reader} = ${me})`);
      const owners = (await q.selectDistinct({ owner: paperBooks.owner }).from(paperBooks)).map((r) => r.owner);
      const candidates = [...new Set([...(await friendIds(q, me)), ...mates.map((m) => m.id)])]
        .filter((id) => id !== me && owners.includes(id))
        .sort();
      const out: PaperShelfOwner[] = [];
      for (const id of candidates) {
        const view = await ownerView(me, id);
        if (view !== null) out.push(view.owner);
      }
      return out;
    },

    async theirShelf(ownerId: ReaderId): Promise<TheirShelf> {
      const me = requireReader(ctx);
      await settled(me);
      const view = await ownerView(me, ownerId);
      if (view === null) throw new RepoError('not_found', `The Paper_Shelf of "${ownerId}" was not found`);
      return { owner: view.owner, books: view.books.map(asPaperBook) };
    },

    async incoming(): Promise<SwapRequestView[]> {
      const me = requireReader(ctx);
      await settled(me);
      const hidden = await blockedBetween(q, me);
      const rows = await q
        .select()
        .from(swapRequests)
        .where(and(eq(swapRequests.to, me), eq(swapRequests.state, 'open')))
        .orderBy(desc(swapRequests.madeAt));
      const out: SwapRequestView[] = [];
      for (const r of rows) if (!hidden.has(r.from)) out.push(await requestView(me, r));
      return out;
    },

    async outgoing(): Promise<SwapRequestView[]> {
      const me = requireReader(ctx);
      await settled(me);
      const rows = await q
        .select()
        .from(swapRequests)
        .where(and(eq(swapRequests.from, me), eq(swapRequests.state, 'open')))
        .orderBy(desc(swapRequests.madeAt));
      const out: SwapRequestView[] = [];
      for (const r of rows) out.push(await requestView(me, r));
      return out;
    },

    async getRequest(id: RequestId): Promise<SwapRequestView> {
      const me = requireReader(ctx);
      await settled(me);
      const [row] = await q
        .select()
        .from(swapRequests)
        .where(and(eq(swapRequests.id, id), eq(swapRequests.state, 'open'), or(eq(swapRequests.from, me), eq(swapRequests.to, me))));
      if (row === undefined) throw new RepoError('not_found', `Open request "${id}" was not found`);
      return requestView(me, row);
    },

    async ask(ownerId: ReaderId, bookId: PaperBookId): Promise<SwapRequest> {
      const me = requireReader(ctx);
      const [book] = await q
        .select()
        .from(paperBooks)
        .where(and(eq(paperBooks.id, bookId), eq(paperBooks.owner, ownerId)));
      if (book === undefined) throw new RepoError('not_found', `Paper book "${bookId}" of "${ownerId}" was not found`);
      if ((await relationTo(q, me, ownerId)) === null) throw new RepoError('conflict', 'The owner is not a friend or a club member');
      const id = newId('req');
      const at = now();
      const state = await exchangeStep(q, [me, ownerId], { type: 'ask', id, from: me, book: bookId }, at);
      const made = state.requests.find((r) => r.id === id);
      if (made === undefined) throw new RepoError('unavailable', 'The request was not made');
      const name = (await readerSummaries(q, [me], null)).get(me)?.name ?? 'A reader';
      await addInboxItem(q, {
        id: `inbox-${id}`,
        reader: ownerId,
        from: me,
        kind: 'swap_request',
        message: [{ text: name, bold: true }, { text: ` asks to swap for your paper ${book.title}.` }],
        action: { kind: 'answerSwap', requestId: id },
        at,
      });
      ctx.jobs.enqueue({
        name: 'push-send',
        data: { reader: ownerId, kind: 'swap_request', from: me, requestId: id, title: book.title },
        key: `push:swap_request:${id}`,
      });
      ctx.events.invalidate([ownerId], ['inbox', 'exchange']);
      ctx.events.invalidate([me], ['exchange']);
      return made;
    },

    async withdraw(id: RequestId): Promise<void> {
      const me = requireReader(ctx);
      const [row] = await q
        .select({ to: swapRequests.to })
        .from(swapRequests)
        .where(and(eq(swapRequests.id, id), eq(swapRequests.state, 'open')));
      await exchangeStep(q, [me, ...(row !== undefined ? [row.to] : [])], { type: 'withdraw', id, by: me }, now());
      if (row !== undefined) ctx.events.invalidate([row.to], ['inbox', 'exchange']);
      ctx.events.invalidate([me], ['exchange']);
    },

    async answer(id: RequestId, reply: SwapAnswer): Promise<Swap | null> {
      const me = requireReader(ctx);
      const [row] = await q
        .select({ from: swapRequests.from })
        .from(swapRequests)
        .where(and(eq(swapRequests.id, id), eq(swapRequests.state, 'open')));
      const people = [me, ...(row !== undefined ? [row.from] : [])];
      if (!reply.accept) {
        await exchangeStep(q, people, { type: 'answer', id, by: me, accept: false }, now());
        await markInbox(me, id, { declined: true });
        if (row !== undefined) {
          ctx.events.invalidate([row.from], ['exchange']);
          ctx.jobs.enqueue({
            name: 'push-send',
            data: { reader: row.from, kind: 'swap_declined', from: me, requestId: id },
            key: `push:swap_answer:${id}`,
          });
        }
        ctx.events.invalidate([me], ['exchange', 'inbox']);
        return null;
      }
      const swapId = newId('swap');
      // the demo's seeded request opens swap no. 0007 with its scripted chat (demoOpenings.ts)
      const opening = openingFor(id);
      const state = await exchangeStep(
        q,
        people,
        { type: 'answer', id, by: me, accept: true, picked: reply.pickedBookId, swapId, no: await swapNoFor(opening) },
        now(),
      );
      const swap = state.swaps.find((s) => s.id === swapId);
      if (swap === undefined) throw new RepoError('unavailable', 'The swap was not made');
      await openChat(q, swap, opening, localDay(swap.agreedAt, ctx.zone));
      await markInbox(me, id, { agreed: swapId });
      if (row !== undefined)
        ctx.jobs.enqueue({
          name: 'push-send',
          data: { reader: row.from, kind: 'swap_agreed', from: me, swapId },
          key: `push:swap_answer:${id}`,
        });
      ctx.events.invalidate(people, ['exchange', 'swap', 'chat', 'inbox']);
      return swap;
    },

    async recordHandover(swapId: SwapId, who: HandoverWho): Promise<Swap> {
      const me = requireReader(ctx);
      const [row] = await q
        .select()
        .from(swaps)
        .where(and(eq(swaps.id, swapId), or(eq(swaps.a, me), eq(swaps.b, me))));
      if (row === undefined) throw new RepoError('not_found', `Swap "${swapId}" was not found`);
      const other = row.a === me ? row.b : row.a;
      const state = await exchangeStep(q, [me, other], { type: 'handover', swapId, giver: who === 'me' ? me : other }, now());
      const after = state.swaps.find((s) => s.id === swapId);
      if (after === undefined) throw new RepoError('not_found', `Swap "${swapId}" was not found`);
      // the second handover moves both books, and the chat says so (UI 59.11)
      if (row.state === 'open' && after.state === 'done')
        await addEntry(q, swapId, { kind: 'system', event: { kind: 'handedOver' }, at: now() });
      ctx.events.invalidate([me, other], ['exchange', 'swap', 'chat', 'seal']);
      return after;
    },
  };
}

export { toSwap };
