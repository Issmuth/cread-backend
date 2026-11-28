/** Races, Checkpoints and their answers (Requirement 15). */
import type { AnswerIndex, RaceLength, RaceRules, RaceState } from '@core/domain';
import { boolean, index, integer, jsonb, pgTable, primaryKey, text } from 'drizzle-orm/pg-core';

import { books } from './catalogue';
import { id, instant, isoDate } from './columns';
import { readers } from './readers';

export const races = pgTable(
  'races',
  {
    id: id('id').primaryKey(),
    bookId: id('book_id')
      .notNull()
      .references(() => books.id),
    startedBy: id('started_by')
      .notNull()
      .references(() => readers.id, { onDelete: 'cascade' }),
    length: text('length').$type<RaceLength>().notNull(),
    rules: jsonb('rules').$type<RaceRules>().notNull(),
    state: text('state').$type<RaceState>().notNull(),
    createdAt: instant('created_at').notNull(),
    startedOn: isoDate('started_on'),
    endsOn: isoDate('ends_on'),
    endedOn: isoDate('ended_on'),
    winner: id('winner'),
  },
  (t) => [index('races_state_ends_on').on(t.state, t.endsOn), index('races_started_by').on(t.startedBy)],
);

export const raceReaders = pgTable(
  'race_readers',
  {
    race: id('race')
      .notNull()
      .references(() => races.id, { onDelete: 'cascade' }),
    reader: id('reader')
      .notNull()
      .references(() => readers.id, { onDelete: 'cascade' }),
    /** Invited and not yet joined, or joined. */
    joined: boolean('joined').notNull(),
    joinedOn: isoDate('joined_on'),
    /** Even start: the page the reader's race counts from. */
    startPage: integer('start_page'),
    finishedOn: isoDate('finished_on'),
  },
  (t) => [primaryKey({ columns: [t.race, t.reader] }), index('race_readers_reader').on(t.reader)],
);

export const checkpoints = pgTable(
  'checkpoints',
  {
    id: id('id').primaryKey(),
    bookId: id('book_id')
      .notNull()
      .references(() => books.id),
    page: integer('page').notNull(),
    /** The race a written Checkpoint belongs to; null for an automatic one. */
    race: id('race').references(() => races.id, { onDelete: 'cascade' }),
    setBy: id('set_by').references(() => readers.id, { onDelete: 'set null' }),
    /** Made by the Checkpoint_Engine at publish (`{book}:auto:{k}`), not written by a reader. */
    automatic: boolean('automatic').notNull().default(false),
    question: text('question').notNull(),
    answers: jsonb('answers').$type<[string, string, string]>().notNull(),
    /** Never sent to a reader who has not passed it (Requirement 15.2). */
    rightIndex: integer('right_index').$type<AnswerIndex>().notNull(),
    explanation: text('explanation').notNull(),
    answerPage: integer('answer_page').notNull(),
    createdAt: instant('created_at').notNull(),
  },
  (t) => [
    index('checkpoints_book_page').on(t.bookId, t.page),
    index('checkpoints_race').on(t.race),
    index('checkpoints_set_by').on(t.setBy),
  ],
);

export const checkpointAnswers = pgTable(
  'checkpoint_answers',
  {
    checkpoint: id('checkpoint')
      .notNull()
      .references(() => checkpoints.id, { onDelete: 'cascade' }),
    reader: id('reader')
      .notNull()
      .references(() => readers.id, { onDelete: 'cascade' }),
    /** The first right answer passes the Checkpoint; later answers change nothing. */
    passedAt: instant('passed_at'),
    misses: integer('misses').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.checkpoint, t.reader] }), index('checkpoint_answers_reader').on(t.reader)],
);

export const raceResults = pgTable(
  'race_results',
  {
    race: id('race')
      .notNull()
      .references(() => races.id, { onDelete: 'cascade' }),
    reader: id('reader')
      .notNull()
      .references(() => readers.id, { onDelete: 'cascade' }),
    place: integer('place').notNull(),
    daysFirstToLast: integer('days_first_to_last').notNull(),
    xpEarned: integer('xp_earned').notNull(),
    checkpointsPassed: integer('checkpoints_passed').notNull(),
    questionsSet: integer('questions_set').notNull(),
    sealId: text('seal_id'),
  },
  (t) => [primaryKey({ columns: [t.race, t.reader] })],
);
