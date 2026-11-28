/**
 * ShelfRepo (Requirements 12.1, 12.5; UI Requirements 25.7, 31, 32, 33.4, 45.9), ported from the
 * Reference_Implementation (`vendor/cread/src/data/mock/repos/shelf.ts`): the changes answer with the day
 * Up next, and screens refetch `getLibrary` for the night one.
 */
import type { Repositories } from '@core/data/repositories';
import type { BookId, ContentVariant, FinishedBook, Library } from '@core/domain';

import * as shelves from '../db/queries/shelves';
import type { ServiceContext } from './context';
import { requireReader } from './profile';
import { localDay } from './zone';

export function shelfService(ctx: ServiceContext): Repositories['shelf'] {
  const q = ctx.tx;
  const changed = async (me: string): Promise<Library> => {
    ctx.events.invalidate([me], ['shelf', 'catalogue']);
    return shelves.loadLibrary(q, me, 'day');
  };
  return {
    getLibrary: (variant: ContentVariant) => shelves.loadLibrary(q, requireReader(ctx), variant),

    async addToReading(bookId: BookId): Promise<Library> {
      const me = requireReader(ctx);
      await shelves.requireBook(q, bookId);
      const now = ctx.clock.now();
      await shelves.putOnReading(q, me, bookId, localDay(now, ctx.zone), now);
      return changed(me);
    },

    async addToUpNext(bookId: BookId): Promise<Library> {
      const me = requireReader(ctx);
      await shelves.requireBook(q, bookId);
      await shelves.addToUpNext(q, me, bookId, ctx.clock.now());
      return changed(me);
    },

    async removeFromUpNext(bookId: BookId): Promise<Library> {
      const me = requireReader(ctx);
      await shelves.requireBook(q, bookId);
      await shelves.removeFromUpNext(q, me, bookId);
      return changed(me);
    },

    async markFinished(bookId: BookId): Promise<FinishedBook> {
      const me = requireReader(ctx);
      await shelves.requireBook(q, bookId);
      const now = ctx.clock.now();
      const finished = await shelves.markFinished(q, me, bookId, localDay(now, ctx.zone), now);
      ctx.events.invalidate([me], ['shelf', 'catalogue', 'reading', 'profile', 'seal']);
      return finished;
    },
  };
}
