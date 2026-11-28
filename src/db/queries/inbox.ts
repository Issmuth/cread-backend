/** Writing Inbox_Items (Requirement 25), shared by the rules and services that cause them. */
import type { InboxAction, InboxKind, MessageParts, ReaderId } from '@core/domain';
import { and, desc, eq, notInArray } from 'drizzle-orm';

import { inboxItems } from '../schema';
import { LIST_CAPS } from './page';
import type { Executor } from './streak';

/** The items a reader keeps (Requirement 25.2). */
export const INBOX_KEEP = LIST_CAPS.inbox;

export interface NewInboxItem {
  readonly id: string;
  readonly reader: ReaderId;
  readonly from?: ReaderId | null;
  readonly kind: InboxKind;
  readonly message: MessageParts;
  readonly detail?: string;
  readonly action: InboxAction;
  readonly at: number;
}

/**
 * Adds the item once (its id names what it is about, so a rule run twice adds nothing twice), then keeps
 * the reader's newest 200. The caller sends the `inbox` Invalidation_Event (Requirement 25.3).
 */
export async function addInboxItem(q: Executor, item: NewInboxItem): Promise<void> {
  await q
    .insert(inboxItems)
    .values({ ...item, from: item.from ?? null, detail: item.detail ?? null })
    .onConflictDoNothing();
  const keep = (
    await q
      .select({ id: inboxItems.id })
      .from(inboxItems)
      .where(eq(inboxItems.reader, item.reader))
      .orderBy(desc(inboxItems.at), desc(inboxItems.id))
      .limit(INBOX_KEEP)
  ).map((r) => r.id);
  if (keep.length >= INBOX_KEEP) await q.delete(inboxItems).where(and(eq(inboxItems.reader, item.reader), notInArray(inboxItems.id, keep)));
}
