/**
 * The weekly league: one global ranking of every reader by the XP earned this week (UI review: races are
 * between friends and club members, the league is the whole library, with no tiers). Every reader's week
 * ends at once, Monday 00:00 UTC (`weekEndAfter`).
 */
import { boolean, index, integer, pgTable, primaryKey } from 'drizzle-orm/pg-core';

import { id, instant } from './columns';
import { readers } from './readers';

/** A reader's XP in one week, under the instant that week ends. */
export const weeklyXp = pgTable(
  'weekly_xp',
  {
    reader: id('reader')
      .notNull()
      .references(() => readers.id, { onDelete: 'cascade' }),
    weekEnd: instant('week_end').notNull(),
    xp: integer('xp').notNull().default(0),
    /** When the XP last went up: of readers with equal XP, the one who got there first ranks higher. */
    reachedAt: instant('reached_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.reader, t.weekEnd] }), index('weekly_xp_week_xp').on(t.weekEnd, t.xp)],
);

/** The weeks whose results are written: closing a week inserts its row first, so it closes once. */
export const rankingWeeks = pgTable('ranking_weeks', {
  weekEnd: instant('week_end').primaryKey(),
  closedAt: instant('closed_at').notNull(),
});

/** The week that just closed for a reader, until its results card is put away. */
export const leagueResults = pgTable(
  'league_results',
  {
    reader: id('reader')
      .notNull()
      .references(() => readers.id, { onDelete: 'cascade' }),
    weekEnd: instant('week_end').notNull(),
    rank: integer('rank').notNull(),
    /** The readers ranked that week. */
    size: integer('size').notNull().default(1),
    dismissed: boolean('dismissed').notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.reader, t.weekEnd] })],
);
