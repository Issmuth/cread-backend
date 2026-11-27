/** The dictionary and saved words (Requirement 18). */
import type { WordRating } from '@core/domain';
import { index, integer, pgTable, primaryKey, text } from 'drizzle-orm/pg-core';

import { books } from './catalogue';
import { id, isoDate } from './columns';
import { readers } from './readers';

/** The licensed dataset of Open question 2, loaded by a tool. */
export const dictionary = pgTable('dictionary', {
  word: text('word').primaryKey(),
  pos: text('pos').notNull(),
  definition: text('definition').notNull(),
});

export const savedWords = pgTable(
  'saved_words',
  {
    reader: id('reader')
      .notNull()
      .references(() => readers.id, { onDelete: 'cascade' }),
    word: text('word').notNull(),
    bookId: id('book_id')
      .notNull()
      .references(() => books.id),
    page: integer('page').notNull(),
    savedOn: isoDate('saved_on').notNull(),
    due: isoDate('due').notNull(),
    rating: text('rating').$type<WordRating>().notNull(),
    ratedOn: isoDate('rated_on').notNull(),
  },
  (t) => [primaryKey({ columns: [t.reader, t.word] }), index('saved_words_reader_due').on(t.reader, t.due)],
);
