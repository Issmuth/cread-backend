/** Saved places and the place-search cache (Requirement 23). */
import type { PublicPlace } from '@core/domain';
import { jsonb, pgTable, primaryKey, text } from 'drizzle-orm/pg-core';

import { id, instant } from './columns';
import { readers } from './readers';

export const savedPlaces = pgTable(
  'saved_places',
  {
    reader: id('reader')
      .notNull()
      .references(() => readers.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    place: jsonb('place').$type<PublicPlace>().notNull(),
    savedAt: instant('saved_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.reader, t.name] })],
);

/** Answers of the place-search provider, kept 24 hours per query (Requirement 23.1). */
export const placeCache = pgTable('place_cache', {
  query: text('query').primaryKey(),
  results: jsonb('results').$type<PublicPlace[]>().notNull(),
  at: instant('at').notNull(),
});

/**
 * Public places a place search finds while no places service is chosen (open question 3; decision I59):
 * the Prototype's venues, imported with the catalogue.
 */
export const venues = pgTable('venues', {
  name: text('name').primaryKey(),
  street: text('street').notNull(),
  type: text('type').$type<PublicPlace['type']>().notNull(),
});
