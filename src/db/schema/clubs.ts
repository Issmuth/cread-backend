/** Clubs, members and read-alongs (Requirement 19). */
import type { ClubDue, ClubMeeting, ReadAlongEntry } from '@core/domain';
import { boolean, index, jsonb, pgTable, primaryKey, text } from 'drizzle-orm/pg-core';

import { books } from './catalogue';
import { id, instant, isoDate } from './columns';
import { readers } from './readers';

export const clubs = pgTable(
  'clubs',
  {
    id: id('id').primaryKey(),
    name: text('name').notNull(),
    bookId: id('book_id')
      .notNull()
      .references(() => books.id),
    tagline: text('tagline'),
    /** This week's target ("Chapters 5 to 8") and its due line. */
    week: text('week').notNull(),
    due: jsonb('due').$type<ClubDue>().notNull(),
    founder: id('founder').references(() => readers.id, { onDelete: 'set null' }),
    meeting: jsonb('meeting').$type<ClubMeeting>(),
    openToAnyone: boolean('open_to_anyone').notNull(),
    createdAt: instant('created_at').notNull(),
    /** The founder's world (`readers.world`): open clubs are listed in their own world only. */
    world: text('world').notNull().default(''),
  },
  (t) => [index('clubs_founder').on(t.founder), index('clubs_open_created').on(t.openToAnyone, t.createdAt, t.id)],
);

export const clubMembers = pgTable(
  'club_members',
  {
    club: id('club')
      .notNull()
      .references(() => clubs.id, { onDelete: 'cascade' }),
    reader: id('reader')
      .notNull()
      .references(() => readers.id, { onDelete: 'cascade' }),
    notifyNewNotes: boolean('notify_new_notes').notNull().default(true),
    joinedAt: instant('joined_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.club, t.reader] }), index('club_members_reader').on(t.reader)],
);

export const readAlongs = pgTable(
  'read_alongs',
  {
    id: id('id').primaryKey(),
    club: id('club').references(() => clubs.id, { onDelete: 'set null' }),
    bookId: id('book_id')
      .notNull()
      .references(() => books.id),
    title: text('title').notNull(),
    description: text('description').notNull(),
    startsOn: isoDate('starts_on').notNull(),
    /**
     * The dated entries in reading order (UI Requirement 54): their date, title, place and minutes, and the
     * heading mark that finds each in the text. Placed in the current text when read (decision I58).
     */
    entries: jsonb('entries').$type<Pick<ReadAlongEntry, 'date' | 'title' | 'place' | 'minutes' | 'mark'>[]>().notNull().default([]),
    /** The world it is offered in (`readers.world`). */
    world: text('world').notNull().default(''),
  },
  (t) => [index('read_alongs_club').on(t.club), index('read_alongs_starts_on').on(t.startsOn, t.id)],
);

export const readAlongMembers = pgTable(
  'read_along_members',
  {
    readAlong: id('read_along')
      .notNull()
      .references(() => readAlongs.id, { onDelete: 'cascade' }),
    reader: id('reader')
      .notNull()
      .references(() => readers.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.readAlong, t.reader] }), index('read_along_members_reader').on(t.reader)],
);

/** Entries a reader has read, by the entry's date. */
export const readAlongRead = pgTable(
  'read_along_read',
  {
    readAlong: id('read_along')
      .notNull()
      .references(() => readAlongs.id, { onDelete: 'cascade' }),
    reader: id('reader')
      .notNull()
      .references(() => readers.id, { onDelete: 'cascade' }),
    date: isoDate('date').notNull(),
  },
  (t) => [primaryKey({ columns: [t.readAlong, t.reader, t.date] })],
);
