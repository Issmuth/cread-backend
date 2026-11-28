/** Seals, the inbox and settings: per-reader records the RPC_Routes read and the rules write. */
import type {
  IconRef,
  InboxAction,
  InboxKind,
  MessageParts,
  NotificationSettings,
  PrivacySettings,
  SealFamily,
  SealTone,
} from '@core/domain';
import { boolean, index, integer, jsonb, pgTable, primaryKey, text } from 'drizzle-orm/pg-core';

import { id, instant, isoDate } from './columns';
import { readers } from './readers';

/** Pressed seals with their date (Requirement 24); progress is computed. */
/** The 24 Wax_Seals (UI Requirement 62.1), imported from the app's catalogue export, in family order. */
export const sealDefs = pgTable('seal_defs', {
  id: text('id').primaryKey(),
  family: text('family').$type<SealFamily>().notNull(),
  emblem: text('emblem').$type<IconRef>().notNull(),
  tone: text('tone').$type<SealTone>().notNull(),
  target: integer('target').notNull(),
  position: integer('position').notNull(),
});

export const sealsPressed = pgTable(
  'seals_pressed',
  {
    reader: id('reader')
      .notNull()
      .references(() => readers.id, { onDelete: 'cascade' }),
    seal: text('seal').notNull(),
    pressedOn: isoDate('pressed_on').notNull(),
  },
  (t) => [primaryKey({ columns: [t.reader, t.seal] })],
);

export const inboxItems = pgTable(
  'inbox_items',
  {
    id: id('id').primaryKey(),
    reader: id('reader')
      .notNull()
      .references(() => readers.id, { onDelete: 'cascade' }),
    /** The Other_Reader it is from; null for news. */
    from: id('from').references(() => readers.id, { onDelete: 'set null' }),
    kind: text('kind').$type<InboxKind>().notNull(),
    message: jsonb('message').$type<MessageParts>().notNull(),
    detail: text('detail'),
    action: jsonb('action').$type<InboxAction>().notNull(),
    at: instant('at').notNull(),
    read: boolean('read').notNull().default(false),
  },
  (t) => [
    index('inbox_items_reader_at').on(t.reader, t.at),
    index('inbox_items_reader_unread').on(t.reader, t.read),
    // the deletion job drops what a deleted reader sent (decision I68)
    index('inbox_items_from').on(t.from),
  ],
);

export const settings = pgTable('settings', {
  reader: id('reader')
    .primaryKey()
    .references(() => readers.id, { onDelete: 'cascade' }),
  privacy: jsonb('privacy').$type<PrivacySettings>().notNull(),
  notifications: jsonb('notifications').$type<NotificationSettings>().notNull(),
});
