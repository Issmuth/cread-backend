/** Readers and blocks (Requirements 6.7, 8.2, 20.3). The Auth_Service's own tables come with task 4.1. */
import type { FaceChoice, ReaderAvatar } from '@core/domain';
import { sql } from 'drizzle-orm';
import { boolean, index, integer, jsonb, pgSequence, pgTable, primaryKey, text, uniqueIndex } from 'drizzle-orm/pg-core';

import { id, instant, isoDate } from './columns';

/**
 * Reader numbers for new accounts ("Reader no. 010001"). Starts above the Prototype's sample numbers,
 * which the Demo_Seed inserts as they are (004217 and the rest), so the two never collide in Staging.
 */
export const readerNoSequence = pgSequence('reader_no_seq', { startWith: 10001 });

export const readers = pgTable(
  'readers',
  {
    id: id('id').primaryKey(),
    /** The Auth_Service user this reader belongs to; null for the Demo_Seed's sample readers. */
    userId: text('user_id').unique(),
    /**
     * The world the reader lives in: `''` for everyone, or a Demo_World's tag for a judge's private copy of
     * the demo (`services/demoWorld.ts`). Names, reader numbers and the global lists are per world.
     */
    world: text('world').notNull().default(''),
    name: text('name').notNull(),
    /** Lower-cased name for the Name_Check and search (UI Requirement 22). */
    nameLower: text('name_lower').notNull(),
    readerNo: integer('reader_no').notNull(),
    memberSince: isoDate('member_since').notNull(),
    admitted: isoDate('admitted').notNull(),
    face: jsonb('face').$type<FaceChoice>().notNull(),
    /** How Other_Readers see this reader (a photo Upload key or a letter). */
    avatar: jsonb('avatar').$type<ReaderAvatar>().notNull(),
    timeZone: text('time_zone').notNull(),
    onboardingDone: boolean('onboarding_done').notNull().default(false),
    /** Pages a day that light the day (UI 23.4), sent by the app in `X-Daily-Goal` (decision I39). */
    dailyGoal: integer('daily_goal').notNull().default(20),
    /** The phone's Daily parts morning time, `07:00`, `08:00` or `09:00` (decision I70). */
    dailyPartTime: text('daily_part_time').notNull().default('08:00'),
    /** An email change awaiting confirmation from the new address (Requirement 6.4). */
    pendingEmail: text('pending_email'),
    createdAt: instant('created_at').notNull(),
    /** Set when deletion is requested; the reader leaves every list at once (Requirement 7.4). */
    deletedAt: instant('deleted_at'),
  },
  (t) => [
    uniqueIndex('readers_world_name_lower').on(t.world, t.nameLower),
    uniqueIndex('readers_world_reader_no').on(t.world, t.readerNo),
    index('readers_name_trgm').using('gin', sql`${t.nameLower} gin_trgm_ops`),
    index('readers_time_zone').on(t.timeZone),
  ],
);

export const blocks = pgTable(
  'blocks',
  {
    blocker: id('blocker')
      .notNull()
      .references(() => readers.id, { onDelete: 'cascade' }),
    blocked: id('blocked')
      .notNull()
      .references(() => readers.id, { onDelete: 'cascade' }),
    at: instant('at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.blocker, t.blocked] }), index('blocks_blocked').on(t.blocked)],
);
