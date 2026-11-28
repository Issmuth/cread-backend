/** Writing Inbox_Items (Requirement 25), shared by the rules and services that cause them. */
import type { InboxAction, InboxKind, MessageParts, ReaderId } from '@core/domain';

import { inboxItems } from '../schema';
import type { Executor } from './streak';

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

/** Adds the item once: its id names what it is about, so a rule run twice adds nothing twice. */
export async function addInboxItem(q: Executor, item: NewInboxItem): Promise<void> {
  await q
    .insert(inboxItems)
    .values({ ...item, from: item.from ?? null, detail: item.detail ?? null })
    .onConflictDoNothing();
}
