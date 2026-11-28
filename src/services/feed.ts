/**
 * FeedRepo (Requirements 20.2, 20.4; UI Requirements 27.7, 27.12, 50.3), ported from the
 * Reference_Implementation (`vendor/cread/src/data/mock/repos/feed.ts`): the items of the reader's friends
 * and club mates newest first, kudos given or taken back once per reader, and nudges once per sender,
 * receiver and Local_Day, delivered as an Inbox_Item and a push (decision I57).
 */
import type { Repositories } from '@core/data/repositories';
import type { FeedItem, FeedItemId, Kudos, Nudge } from '@core/domain';
import { and, count, desc, eq, inArray } from 'drizzle-orm';

import { addInboxItem } from '../db/queries/inbox';
import { LIST_CAPS, clampLimit } from '../db/queries/page';
import { readerSummaries } from '../db/queries/readers';
import { requireBook } from '../db/queries/shelves';
import { blockedBetween } from '../db/queries/social';
import { feedItems, feedKudos, nudges, readers } from '../db/schema';
import { RepoError } from '../rpc/errors';
import { feedAudience } from '../rules/feed';
import type { ServiceContext } from './context';
import { requireReader } from './profile';
import { localDay } from './zone';

export function feedService(ctx: ServiceContext): Repositories['feed'] {
  const q = ctx.tx;

  async function kudosOf(me: string, id: string): Promise<Kudos> {
    const [all] = await q.select({ n: count() }).from(feedKudos).where(eq(feedKudos.item, id));
    const [mine] = await q
      .select({ n: count() })
      .from(feedKudos)
      .where(and(eq(feedKudos.item, id), eq(feedKudos.reader, me)));
    return { count: all?.n ?? 0, given: (mine?.n ?? 0) > 0 };
  }

  return {
    async list(limit?: number): Promise<FeedItem[]> {
      const me = requireReader(ctx);
      if (limit !== undefined && (!Number.isInteger(limit) || limit < 0))
        throw new RepoError('invalid_input', 'The limit is a whole number');
      if (limit === 0) return [];
      const audience = await feedAudience(q, me);
      if (audience.length === 0) return [];
      const rows = await q
        .select()
        .from(feedItems)
        .where(inArray(feedItems.actor, audience))
        .orderBy(desc(feedItems.at), desc(feedItems.id))
        .limit(clampLimit(limit, LIST_CAPS.feed));
      const people = await readerSummaries(
        q,
        rows.map((r) => r.actor),
        me,
      );
      const out: FeedItem[] = [];
      for (const r of rows) {
        const from = people.get(r.actor);
        if (from === undefined) continue;
        out.push({
          id: r.id,
          from,
          event: r.event,
          ...(r.pagesToday !== null ? { pagesToday: r.pagesToday } : {}),
          at: r.at,
          kudos: await kudosOf(me, r.id),
        });
      }
      return out;
    },

    async setKudos(id: FeedItemId, given: boolean): Promise<Kudos> {
      const me = requireReader(ctx);
      const [item] = await q.select({ actor: feedItems.actor }).from(feedItems).where(eq(feedItems.id, id));
      if (item === undefined || !(await feedAudience(q, me)).includes(item.actor))
        throw new RepoError('not_found', `Feed item "${id}" was not found`);
      if (given) await q.insert(feedKudos).values({ item: id, reader: me }).onConflictDoNothing();
      else await q.delete(feedKudos).where(and(eq(feedKudos.item, id), eq(feedKudos.reader, me)));
      ctx.events.invalidate([me], ['feed', 'seal']);
      ctx.events.invalidate([item.actor], ['feed']);
      return kudosOf(me, id);
    },

    async nudge(nudge: Nudge): Promise<void> {
      const me = requireReader(ctx);
      if (nudge.to === me) throw new RepoError('invalid_input', 'A reader cannot nudge themselves');
      const [to] = await q.select({ id: readers.id, deletedAt: readers.deletedAt }).from(readers).where(eq(readers.id, nudge.to));
      if (to === undefined || to.deletedAt !== null) throw new RepoError('not_found', `Reader "${nudge.to}" was not found`);
      if ((await blockedBetween(q, me)).has(nudge.to)) throw new RepoError('conflict', 'The reader is blocked');
      if (nudge.bookId !== undefined) await requireBook(q, nudge.bookId);
      const now = ctx.clock.now();
      const day = localDay(now, ctx.zone);
      // once per sender, receiver and day: a second nudge changes nothing (Requirement 20.4)
      const sent = await q
        .insert(nudges)
        .values({ from: me, to: nudge.to, day, bookId: nudge.bookId ?? null })
        .onConflictDoNothing()
        .returning({ day: nudges.day });
      if (sent.length === 0) return;
      const name = (await readerSummaries(q, [me], null)).get(me)?.name ?? 'A reader';
      await addInboxItem(q, {
        id: `inbox-nudge-${me}-${nudge.to}-${day}`,
        reader: nudge.to,
        from: me,
        kind: 'nudge',
        message: [{ text: name, bold: true }, { text: ' nudged you to read today.' }],
        action:
          nudge.bookId !== undefined
            ? { kind: 'open', style: 'button', to: { screen: 'reader', bookId: nudge.bookId } }
            : { kind: 'open', style: 'icon', to: { screen: 'streak' } },
        at: now,
      });
      ctx.jobs.enqueue({
        name: 'push-send',
        data: { reader: nudge.to, kind: 'nudge', from: me },
        key: `push:nudge:${me}:${nudge.to}:${day}`,
      });
      ctx.events.invalidate([nudge.to], ['inbox']);
    },
  };
}
