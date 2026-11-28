/** League cohorts of up to 30 readers and the weekly results (Requirement 14). */
import type { LeagueName } from '@core/domain';
import { boolean, index, integer, pgTable, primaryKey, text, uniqueIndex } from 'drizzle-orm/pg-core';

import { id, instant } from './columns';
import { readers } from './readers';

export const cohorts = pgTable(
  'cohorts',
  {
    id: id('id').primaryKey(),
    league: text('league').$type<LeagueName>().notNull(),
    /** The time zone whose Monday 09:00 closes the week. */
    zone: text('zone').notNull(),
    weekEndsAt: instant('week_ends_at').notNull(),
  },
  (t) => [index('cohorts_week_ends_at').on(t.weekEndsAt)],
);

export const cohortMembers = pgTable(
  'cohort_members',
  {
    cohort: id('cohort')
      .notNull()
      .references(() => cohorts.id, { onDelete: 'cascade' }),
    reader: id('reader')
      .notNull()
      .references(() => readers.id, { onDelete: 'cascade' }),
    xp: integer('xp').notNull().default(0),
    /** The order readers joined the cohort in: equal XP keeps it (UI 49.5, Reference_Implementation). */
    seat: integer('seat').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.cohort, t.reader] }), uniqueIndex('cohort_members_reader').on(t.reader)],
);

/** The week that just closed for a reader, until its results card is put away. */
export const leagueResults = pgTable(
  'league_results',
  {
    reader: id('reader')
      .notNull()
      .references(() => readers.id, { onDelete: 'cascade' }),
    weekEnd: instant('week_end').notNull(),
    rank: integer('rank').notNull(),
    from: text('from').$type<LeagueName>().notNull(),
    to: text('to').$type<LeagueName>().notNull(),
    dismissed: boolean('dismissed').notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.reader, t.weekEnd] })],
);
