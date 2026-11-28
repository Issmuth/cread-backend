/**
 * InboxRepo (Requirement 25; UI Requirement 30), ported from `vendor/cread/src/data/mock/repos/inbox.ts`:
 * newest first, the unread count, and marking read. A reader keeps at most the newest 200 items, trimmed
 * as items arrive (`addInboxItem`).
 */
import type { Repositories } from '@core/data/repositories';
import type { InboxItem, InboxItemId } from '@core/domain';
import { and, count, desc, eq, inArray } from 'drizzle-orm';

import { LIST_CAPS } from '../db/queries/page';
import { readerSummaries } from '../db/queries/readers';
import { inboxItems } from '../db/schema';
import type { ServiceContext } from './context';
import { requireReader } from './profile';

export function inboxService(ctx: ServiceContext): Repositories['inbox'] {
  const q = ctx.tx;
  return {
    async list(): Promise<InboxItem[]> {
      const me = requireReader(ctx);
      const rows = await q
        .select()
        .from(inboxItems)
        .where(eq(inboxItems.reader, me))
        .orderBy(desc(inboxItems.at), desc(inboxItems.id))
        .limit(LIST_CAPS.inbox);
      const people = await readerSummaries(
        q,
        rows.flatMap((r) => (r.from === null ? [] : [r.from])),
        me,
      );
      return rows.map((r) => {
        const from = r.from === null ? undefined : people.get(r.from);
        return {
          id: r.id,
          ...(from !== undefined ? { from } : {}),
          kind: r.kind,
          message: r.message,
          ...(r.detail !== null ? { detail: r.detail } : {}),
          createdAt: r.at,
          read: r.read,
          action: r.action,
        };
      });
    },

    async unreadCount(): Promise<number> {
      const me = requireReader(ctx);
      const [row] = await q
        .select({ n: count() })
        .from(inboxItems)
        .where(and(eq(inboxItems.reader, me), eq(inboxItems.read, false)));
      return row?.n ?? 0;
    },

    async markRead(ids: readonly InboxItemId[]): Promise<void> {
      const me = requireReader(ctx);
      if (ids.length === 0) return;
      // unknown ids and other readers' items are left alone
      await q
        .update(inboxItems)
        .set({ read: true })
        .where(and(eq(inboxItems.reader, me), inArray(inboxItems.id, [...ids])));
      ctx.events.invalidate([me], ['inbox']);
    },
  };
}
