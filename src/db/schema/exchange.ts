/** Paper_Shelves, Swap_Requests, Swaps and swap chats (Requirements 21, 22). */
import type { ChatEntry, CoverRef, MeetUp, PaperCondition, SpineSpec, SwapStatus } from '@core/domain';
import { boolean, index, integer, jsonb, pgTable, text } from 'drizzle-orm/pg-core';

import { books } from './catalogue';
import { id, instant, isoDate } from './columns';
import { readers } from './readers';

export const paperBooks = pgTable(
  'paper_books',
  {
    id: id('id').primaryKey(),
    owner: id('owner')
      .notNull()
      .references(() => readers.id, { onDelete: 'cascade' }),
    catalogueId: id('catalogue_id').references(() => books.id),
    title: text('title').notNull(),
    author: text('author').notNull(),
    year: integer('year'),
    condition: text('condition').$type<PaperCondition>().notNull(),
    edition: text('edition'),
    openToSwap: boolean('open_to_swap').notNull(),
    spine: jsonb('spine').$type<SpineSpec>().notNull(),
    cover: jsonb('cover').$type<CoverRef>(),
    addedOn: isoDate('added_on').notNull(),
  },
  (t) => [index('paper_books_owner').on(t.owner)],
);

export const swapRequests = pgTable(
  'swap_requests',
  {
    id: id('id').primaryKey(),
    from: id('from')
      .notNull()
      .references(() => readers.id, { onDelete: 'cascade' }),
    to: id('to')
      .notNull()
      .references(() => readers.id, { onDelete: 'cascade' }),
    book: id('book')
      .notNull()
      .references(() => paperBooks.id, { onDelete: 'cascade' }),
    madeAt: instant('made_at').notNull(),
    state: text('state').$type<'open' | 'agreed' | 'declined' | 'withdrawn' | 'lapsed'>().notNull(),
  },
  (t) => [
    index('swap_requests_from_state').on(t.from, t.state),
    index('swap_requests_to_state').on(t.to, t.state),
    index('swap_requests_state_made_at').on(t.state, t.madeAt),
  ],
);

export const swaps = pgTable(
  'swaps',
  {
    id: id('id').primaryKey(),
    /** The swap number shown on the slip ("0007"). */
    no: text('no').notNull().unique(),
    request: id('request').references(() => swapRequests.id, { onDelete: 'set null' }),
    a: id('a')
      .notNull()
      .references(() => readers.id, { onDelete: 'cascade' }),
    b: id('b')
      .notNull()
      .references(() => readers.id, { onDelete: 'cascade' }),
    bookA: id('book_a').notNull(),
    bookB: id('book_b').notNull(),
    agreedAt: instant('agreed_at').notNull(),
    meetUp: jsonb('meet_up').$type<MeetUp>(),
    handoverA: boolean('handover_a').notNull().default(false),
    handoverB: boolean('handover_b').notNull().default(false),
    state: text('state').$type<SwapStatus>().notNull(),
    doneAt: instant('done_at'),
  },
  (t) => [index('swaps_a').on(t.a), index('swaps_b').on(t.b), index('swaps_state_agreed_at').on(t.state, t.agreedAt)],
);

/**
 * One row per chat entry. The entry itself is stored as the Shared_Core's `ChatEntry`; `author` repeats
 * its sender for access checks and deletion, and is kept like a note's (Requirement 7.3).
 */
export const chatEntries = pgTable(
  'chat_entries',
  {
    id: id('id').primaryKey(),
    swap: id('swap')
      .notNull()
      .references(() => swaps.id, { onDelete: 'cascade' }),
    author: id('author').references(() => readers.id, { onDelete: 'restrict' }),
    entry: jsonb('entry').$type<ChatEntry>().notNull(),
    at: instant('at').notNull(),
  },
  (t) => [index('chat_entries_swap_at').on(t.swap, t.at), index('chat_entries_author').on(t.author)],
);
