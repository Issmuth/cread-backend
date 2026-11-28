/** Shelves, reading progress and the page log (Requirement 12). */
import type { ShelfName } from '@core/domain';
import { sql } from 'drizzle-orm';
import { boolean, doublePrecision, index, integer, pgTable, primaryKey, text } from 'drizzle-orm/pg-core';

import { books } from './catalogue';
import { id, instant, isoDate } from './columns';
import { readers } from './readers';

const reader = () =>
  id('reader')
    .notNull()
    .references(() => readers.id, { onDelete: 'cascade' });
const book = () =>
  id('book_id')
    .notNull()
    .references(() => books.id);

export type ShelfVariant = 'all' | 'day' | 'night';

export const shelfEntries = pgTable(
  'shelf_entries',
  {
    reader: reader(),
    bookId: book(),
    shelf: text('shelf').$type<ShelfName>().notNull(),
    /**
     * Up next is a list per Content_Variant (`day`, `night`); Reading and Finished use `all`. A book may
     * stand on Reading and Finished at once (UI 25.7).
     */
    variant: text('variant').$type<ShelfVariant>().notNull().default('all'),
    /** Order on the shelf, lowest first. */
    position: integer('position').notNull(),
    addedAt: instant('added_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.reader, t.shelf, t.variant, t.bookId] }),
    index('shelf_entries_reader_shelf').on(t.reader, t.shelf, t.variant, t.position),
    index('shelf_entries_book').on(t.bookId),
  ],
);

export const readingStates = pgTable(
  'reading_states',
  {
    reader: reader(),
    bookId: book(),
    furthestPage: integer('furthest_page').notNull().default(0),
    positionOffset: integer('position_offset').notNull().default(0),
    lastTurnAt: instant('last_turn_at'),
    finishedOn: isoDate('finished_on'),
    dailyParts: boolean('daily_parts').notNull().default(false),
    borrowedOn: isoDate('borrowed_on'),
  },
  (t) => [
    primaryKey({ columns: [t.reader, t.bookId] }),
    index('reading_states_book').on(t.bookId, t.furthestPage),
    // the hourly daily-part notice reads only the books with Daily parts on
    index('reading_states_daily_parts')
      .on(t.reader)
      .where(sql`${t.dailyParts}`),
  ],
);

/** Pages read per reader, Local_Day and book: the source of today's pages, streaks, quests and seals. */
export const pageLog = pgTable(
  'page_log',
  {
    reader: reader(),
    day: isoDate('day').notNull(),
    bookId: book(),
    pages: integer('pages').notNull(),
  },
  (t) => [primaryKey({ columns: [t.reader, t.day, t.bookId] })],
);

/** Minutes spent reading per Local_Day, for the Reading_Pace. */
export const activeMinutes = pgTable(
  'active_minutes',
  {
    reader: reader(),
    day: isoDate('day').notNull(),
    /** Fractional: each page adds the Reading_Pace (UI 27, Reference_Implementation). */
    minutes: doublePrecision('minutes').notNull(),
  },
  (t) => [primaryKey({ columns: [t.reader, t.day] })],
);
