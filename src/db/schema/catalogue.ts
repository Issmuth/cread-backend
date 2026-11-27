/**
 * The Catalogue and its published Book_Versions (Requirements 9, 10, 11). A book row points at its
 * current version, switched in one transaction by the Ingest_Tool.
 */
import type { ContentVariant, CoverStrip, DrawerId, Hex } from '@core/domain';
import { sql } from 'drizzle-orm';
import { index, integer, jsonb, pgTable, primaryKey, text } from 'drizzle-orm/pg-core';

import { id, instant, isoDate } from './columns';

export const books = pgTable(
  'books',
  {
    id: id('id').primaryKey(),
    title: text('title').notNull(),
    author: text('author').notNull(),
    surname: text('surname').notNull(),
    /** Short title printed on the Spine. */
    spineTitle: text('spine_title').notNull(),
    year: integer('year').notNull(),
    pages: integer('pages').notNull(),
    readMinutes: integer('read_minutes').notNull(),
    description: text('description').notNull(),
    /** Chapters of a book with no published text, where known (New_Club_Screen). */
    chapters: integer('chapters'),
    /** The Spine's height in points, and its cloth and title colours. */
    spineHeight: integer('spine_height').notNull(),
    cloth: text('cloth').$type<Hex>().notNull(),
    titleColour: text('title_colour').$type<Hex>().notNull(),
    /** The published Book_Version, or null while only metadata exists. */
    currentVersion: text('current_version'),
    /** Lower-cased, accent-free title and author for search (Requirement 9.4). */
    searchText: text('search_text').notNull(),
  },
  (t) => [index('books_search_trgm').using('gin', sql`${t.searchText} gin_trgm_ops`)],
);

export const bookVersions = pgTable(
  'book_versions',
  {
    bookId: id('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    /** Content hash of the build; part of every file's key, so files are immutable. */
    hash: text('hash').notNull(),
    /** The `BundledBook` text, or null for a book published with art only. */
    textUrl: text('text_url'),
    coverUrl: text('cover_url').notNull(),
    spineUrl: text('spine_url'),
    strip: jsonb('strip').$type<CoverStrip>(),
    publishedAt: instant('published_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.bookId, t.hash] })],
);

/** The weekly featured shelf with its theme line, by Content_Variant (UI review). */
export const featured = pgTable(
  'featured',
  {
    variant: text('variant').$type<ContentVariant>().notNull(),
    week: isoDate('week').notNull(),
    theme: text('theme').notNull(),
    bookIds: jsonb('book_ids').$type<string[]>().notNull(),
  },
  (t) => [primaryKey({ columns: [t.variant, t.week] })],
);

export const drawers = pgTable(
  'drawers',
  {
    id: text('id').$type<DrawerId>().notNull(),
    variant: text('variant').$type<ContentVariant>().notNull(),
    bookIds: jsonb('book_ids').$type<string[]>().notNull(),
  },
  (t) => [primaryKey({ columns: [t.id, t.variant] })],
);

export const firstBooks = pgTable('first_books', {
  variant: text('variant').$type<ContentVariant>().primaryKey(),
  bookIds: jsonb('book_ids').$type<string[]>().notNull(),
});
