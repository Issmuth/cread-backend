/** The weekly hunt (Requirement 16). Daily and monthly quest progress is computed from the page log. */
import type { HuntLine } from '@core/domain';
import { jsonb, pgTable, primaryKey } from 'drizzle-orm/pg-core';

import { id, instant, isoDate } from './columns';
import { readers } from './readers';

/** The week's hunt, the same for every reader; its lines carry no `found`, which is per reader. */
export const hunts = pgTable('hunts', {
  week: isoDate('week').primaryKey(),
  lines: jsonb('lines').$type<Omit<HuntLine, 'found'>[]>().notNull(),
});

export const huntFound = pgTable(
  'hunt_found',
  {
    reader: id('reader')
      .notNull()
      .references(() => readers.id, { onDelete: 'cascade' }),
    line: id('line').notNull(),
    at: instant('at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.reader, t.line] })],
);
