/**
 * SwapRepo (Requirements 21.4, 22.4; UI Requirements 56.5, 59.5 to 59.12, 60.16, 60.17), ported from the
 * Reference_Implementation (`vendor/cread/src/data/mock/repos/swap.ts`): the reader's Swaps after the clock
 * step (an untouched Swap 7 days old reads as lapsed), and calling one off, books left with their owners and
 * its chat closed.
 */
import type { Repositories } from '@core/data/repositories';
import type { Swap, SwapId, SwapView } from '@core/domain';
import { and, asc, eq, or } from 'drizzle-orm';

import { readerSummaries } from '../db/queries/readers';
import type { Executor } from '../db/queries/streak';
import { paperBooks, swaps } from '../db/schema';
import { RepoError } from '../rpc/errors';
import { addEntry } from '../rules/chat';
import { lapseExchange, toSwap } from '../rules/exchange';
import type { ServiceContext } from './context';
import { asPaperBook } from './exchange';
import { requireReader } from './profile';

export async function swapView(q: Executor, me: string, swap: Swap): Promise<SwapView> {
  const mineIsA = swap.a === me;
  const other = mineIsA ? swap.b : swap.a;
  const book = async (id: string) => {
    const [row] = await q.select().from(paperBooks).where(eq(paperBooks.id, id));
    if (row === undefined) throw new RepoError('not_found', `Paper book "${id}" was not found`);
    return asPaperBook(row);
  };
  const reader = (await readerSummaries(q, [other], me)).get(other);
  if (reader === undefined) throw new RepoError('not_found', `Swap "${swap.id}" was not found`);
  return {
    swap,
    with: reader,
    given: await book(mineIsA ? swap.bookA : swap.bookB),
    received: await book(mineIsA ? swap.bookB : swap.bookA),
  };
}

/** The reader's Swap, after the clock step; not_found unless they are one of its two members. */
export async function mySwap(q: Executor, me: string, id: SwapId, now: number): Promise<Swap> {
  await lapseExchange(q, now, [me]);
  const [row] = await q
    .select()
    .from(swaps)
    .where(and(eq(swaps.id, id), or(eq(swaps.a, me), eq(swaps.b, me))));
  if (row === undefined) throw new RepoError('not_found', `Swap "${id}" was not found`);
  return toSwap(row);
}

export function swapService(ctx: ServiceContext): Repositories['swap'] {
  const q = ctx.tx;
  return {
    async list(): Promise<SwapView[]> {
      const me = requireReader(ctx);
      await lapseExchange(q, ctx.clock.now(), [me]);
      const rows = await q
        .select()
        .from(swaps)
        .where(or(eq(swaps.a, me), eq(swaps.b, me)))
        .orderBy(asc(swaps.agreedAt), asc(swaps.id));
      const out: SwapView[] = [];
      for (const r of rows) out.push(await swapView(q, me, toSwap(r)));
      return out;
    },

    async get(id: SwapId): Promise<SwapView> {
      const me = requireReader(ctx);
      return swapView(q, me, await mySwap(q, me, id, ctx.clock.now()));
    },

    async callOff(id: SwapId): Promise<Swap> {
      const me = requireReader(ctx);
      const swap = await mySwap(q, me, id, ctx.clock.now());
      if (swap.state !== 'open') throw new RepoError('conflict', `Swap "${id}" is not under way`);
      await q.update(swaps).set({ state: 'called_off' }).where(eq(swaps.id, id));
      // the chat closes with it (UI 60.17)
      await addEntry(q, id, { kind: 'system', event: { kind: 'closed' }, at: ctx.clock.now() });
      const other = swap.a === me ? swap.b : swap.a;
      ctx.jobs.enqueue({
        name: 'push-send',
        data: { reader: other, kind: 'swap_called_off', from: me, swapId: id },
        key: `push:swap_called_off:${id}`,
      });
      ctx.events.invalidate([me, other], ['swap', 'chat', 'exchange']);
      return { ...swap, state: 'called_off' };
    },
  };
}
