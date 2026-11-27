/** Streaks, Freezes and the one XP_Balance (Requirements 13, 14.1). */
import { index, integer, pgTable, primaryKey, text } from 'drizzle-orm/pg-core';

import { id, instant, isoDate } from './columns';
import { readers } from './readers';

export const streaks = pgTable('streaks', {
  reader: id('reader')
    .primaryKey()
    .references(() => readers.id, { onDelete: 'cascade' }),
  freezes: integer('freezes').notNull().default(0),
  longest: integer('longest').notNull().default(0),
  xpBalance: integer('xp_balance').notNull().default(0),
  /** The last missed day a stored Freeze covered by itself. */
  autoFrozen: isoDate('auto_frozen'),
  /** The last Local_Day the day-close rule closed for this reader. */
  closedThrough: isoDate('closed_through'),
});

/** Lit_Days and frozen days. */
export const streakDays = pgTable(
  'streak_days',
  {
    reader: id('reader')
      .notNull()
      .references(() => readers.id, { onDelete: 'cascade' }),
    day: isoDate('day').notNull(),
    kind: text('kind').$type<'lit' | 'frozen'>().notNull(),
  },
  (t) => [primaryKey({ columns: [t.reader, t.day] })],
);

/** Every XP gain and spend; league XP for a week is the sum of its gains. */
export const xpLog = pgTable(
  'xp_log',
  {
    id: id('id').primaryKey(),
    reader: id('reader')
      .notNull()
      .references(() => readers.id, { onDelete: 'cascade' }),
    at: instant('at').notNull(),
    amount: integer('amount').notNull(),
    source: text('source').$type<'pages' | 'checkpoint' | 'freeze' | 'race'>().notNull(),
  },
  (t) => [index('xp_log_reader_at').on(t.reader, t.at)],
);
