/** Push tokens, Uploads, the Moderation_Queue and RPC idempotency keys (Requirements 12.3, 27, 29, 31). */
import { sql } from 'drizzle-orm';
import { index, integer, jsonb, pgTable, text } from 'drizzle-orm/pg-core';

import { id, instant } from './columns';
import { readers } from './readers';

export const pushTokens = pgTable(
  'push_tokens',
  {
    token: text('token').primaryKey(),
    reader: id('reader')
      .notNull()
      .references(() => readers.id, { onDelete: 'cascade' }),
    platform: text('platform').$type<'android' | 'ios'>().notNull(),
    updatedAt: instant('updated_at').notNull(),
  },
  (t) => [index('push_tokens_reader').on(t.reader)],
);

/** Push_Service tickets awaiting their receipt (Requirement 29.3), read 15 minutes after sending. */
export const pushTickets = pgTable(
  'push_tickets',
  {
    id: text('id').primaryKey(),
    token: text('token').notNull(),
    sentAt: instant('sent_at').notNull(),
  },
  (t) => [index('push_tickets_sent_at').on(t.sentAt)],
);

/** Export_Bundles in the private bucket, deleted 7 days after they are built (Requirements 7.1, 39.3). */
export const exportBundles = pgTable(
  'export_bundles',
  {
    key: text('key').primaryKey(),
    reader: id('reader')
      .notNull()
      .references(() => readers.id, { onDelete: 'cascade' }),
    builtAt: instant('built_at').notNull(),
  },
  (t) => [index('export_bundles_built_at').on(t.builtAt), index('export_bundles_reader').on(t.reader)],
);

export const uploads = pgTable(
  'uploads',
  {
    key: text('key').primaryKey(),
    reader: id('reader')
      .notNull()
      .references(() => readers.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<'face' | 'ownCover' | 'paperPhoto'>().notNull(),
    contentType: text('content_type').notNull(),
    size: integer('size').notNull(),
    requestedAt: instant('requested_at').notNull(),
    confirmedAt: instant('confirmed_at'),
    /** When the object that uses it last let go of it; unreferenced Uploads go after 24 hours. */
    releasedAt: instant('released_at'),
  },
  (t) => [
    index('uploads_reader').on(t.reader, t.requestedAt),
    index('uploads_released').on(t.releasedAt),
    index('uploads_unconfirmed')
      .on(t.requestedAt)
      .where(sql`${t.confirmedAt} is null`),
  ],
);

/** Reports awaiting review, with the reported content as it was (Requirement 31.1). */
export const moderationQueue = pgTable(
  'moderation_queue',
  {
    id: id('id').primaryKey(),
    reporter: id('reporter').references(() => readers.id, { onDelete: 'set null' }),
    subjectKind: text('subject_kind').$type<'reader' | 'note' | 'chat'>().notNull(),
    subjectId: id('subject_id').notNull(),
    snapshot: jsonb('snapshot').$type<Record<string, unknown>>().notNull(),
    at: instant('at').notNull(),
    state: text('state').$type<'open' | 'closed'>().notNull(),
    closedAt: instant('closed_at'),
  },
  (t) => [index('moderation_queue_state_at').on(t.state, t.at)],
);

/** Keys of mutating calls already applied, so a retried request changes nothing (Requirement 12.3). */
export const idempotency = pgTable(
  'idempotency',
  {
    key: text('key').primaryKey(),
    reader: id('reader')
      .notNull()
      .references(() => readers.id, { onDelete: 'cascade' }),
    at: instant('at').notNull(),
  },
  (t) => [index('idempotency_at').on(t.at)],
);

/**
 * What a job has done once and must never do again, by its idempotency key (Requirement 30.2): a notice
 * pushed, a week's hunt chosen. BullMQ forgets a completed job's id after a while; this does not.
 */
export const jobMarks = pgTable('job_marks', { key: text('key').primaryKey(), at: instant('at').notNull() }, (t) => [
  index('job_marks_at').on(t.at),
]);
