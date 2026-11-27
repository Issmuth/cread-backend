/** Margin notes and their kudos (Requirement 17). */
import type { Audience } from '@core/domain';
import { boolean, index, integer, pgTable, primaryKey, text } from 'drizzle-orm/pg-core';

import { books } from './catalogue';
import { clubs } from './clubs';
import { id, instant } from './columns';
import { readers } from './readers';

export const notes = pgTable(
  'notes',
  {
    id: id('id').primaryKey(),
    bookId: id('book_id')
      .notNull()
      .references(() => books.id),
    page: integer('page').notNull(),
    /**
     * Kept when the author's account is deleted: the deletion job hands the note to the "former
     * reader" before deleting the author (Requirement 7.3), so the reference never dangles.
     */
    author: id('author')
      .notNull()
      .references(() => readers.id, { onDelete: 'restrict' }),
    audience: text('audience').$type<Audience>().notNull(),
    /** The club a club-audience note was left in. */
    club: id('club').references(() => clubs.id, { onDelete: 'set null' }),
    text: text('text').notNull(),
    lastPage: boolean('last_page').notNull().default(false),
    createdAt: instant('created_at').notNull(),
  },
  (t) => [index('notes_book_page').on(t.bookId, t.page), index('notes_author').on(t.author)],
);

export const noteKudos = pgTable(
  'note_kudos',
  {
    note: id('note')
      .notNull()
      .references(() => notes.id, { onDelete: 'cascade' }),
    reader: id('reader')
      .notNull()
      .references(() => readers.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.note, t.reader] })],
);
