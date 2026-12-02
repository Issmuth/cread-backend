/**
 * The scheduled jobs' processors (Requirement 30.1; design component 8). Each finds what has fallen due by
 * its tick and settles every unit in its own transaction with the same rule a reader's call runs
 * (Requirement 30.4), then publishes that unit's Invalidation_Events after its commit. Every sweep is
 * idempotent (Property 12): the rules settle a unit once, and a notice is queued under its idempotency key
 * and marked in `job_marks`, so a second run at the same instant finds nothing left to do.
 */
import type { ReaderId } from '@core/domain';
import { addDays } from '@core/engines/calendarDay';
import { and, eq, inArray, isNull, lt, lte, or } from 'drizzle-orm';

import type { Db } from '../db/client';
import { weekHunt, weekOf } from '../db/queries/hunt';
import type { Executor } from '../db/queries/streak';
import { books, jobMarks, raceReaders, races, readAlongMembers, readAlongs, readers, readingStates, streaks, swaps } from '../db/schema';
import type { EventPublisher } from '../rpc/dispatch';
import { closeReaderDay } from '../rules/dayClose';
import { lapseExchange } from '../rules/exchange';
import { settleRace } from '../rules/raceClose';
import { closeWeek, dueWeekEnds } from '../rules/weekClose';
import type { JobRequest } from '../services/context';
import { cleanupUploads } from '../services/uploads';
import { localDay, toWall } from '../services/zone';
import { readPushReceipts } from '../push/send';
import { cleanupExports } from './account';
import type { PushService } from '../push/service';
import type { UploadStore } from '../storage/uploads';
import type { ScheduledJob } from './schedules';

/** The local hour from which the morning notices go (decision I66). */
export const NOTICE_HOUR = 8;
/** How long a job mark is kept: past any day a notice could be due again. */
const MARK_KEEP_MS = 14 * 86_400_000;

export interface SweepDeps {
  readonly db: Db;
  readonly events: EventPublisher;
  /** Queues an on-demand job under its idempotency key; queuing a key twice is one job. */
  readonly enqueue: (job: JobRequest) => Promise<void>;
  readonly uploads: UploadStore;
  readonly push: PushService;
}

/** A sweep's processor: how many units it settled at `now`. */
export type Sweep = (deps: SweepDeps, now: number) => Promise<number>;

const localHour = (now: number, zone: string): number => new Date(toWall(now, zone)).getUTCHours();

/** Queues the job unless its key was marked done; marks it once queued, so a retry re-queues the same id. */
async function queueOnce(deps: SweepDeps, job: JobRequest, now: number): Promise<boolean> {
  const [done] = await deps.db.select({ key: jobMarks.key }).from(jobMarks).where(eq(jobMarks.key, job.key));
  if (done !== undefined) return false;
  await deps.enqueue(job);
  await deps.db.insert(jobMarks).values({ key: job.key, at: now }).onConflictDoNothing();
  return true;
}

/** Readers whose Local_Day before today is not closed yet, zone by zone. */
async function dueDayCloses(q: Executor, now: number): Promise<{ reader: ReaderId; zone: string }[]> {
  const zones = await q.selectDistinct({ zone: readers.timeZone }).from(readers);
  const due: { reader: ReaderId; zone: string }[] = [];
  for (const { zone } of zones) {
    const yesterday = addDays(localDay(now, zone), -1);
    const rows = await q
      .select({ reader: readers.id })
      .from(readers)
      .leftJoin(streaks, eq(streaks.reader, readers.id))
      .where(and(eq(readers.timeZone, zone), or(isNull(streaks.closedThrough), lt(streaks.closedThrough, yesterday))));
    for (const r of rows) due.push({ reader: r.reader as ReaderId, zone });
  }
  return due;
}

const dayClose: Sweep = async (deps, now) => {
  let closed = 0;
  for (const { reader, zone } of await dueDayCloses(deps.db, now)) {
    const result = await deps.db.transaction((tx) => closeReaderDay(tx, reader, now, zone));
    if (result.closedThrough === null) continue;
    closed += 1;
    await deps.events.publish([reader], ['streak', 'profile']);
  }
  return closed;
};

/** Closes every ended week of the global ranking, each in its own transaction. */
const weekClose: Sweep = async (deps, now) => {
  let closed = 0;
  for (const at of await dueWeekEnds(deps.db, now)) {
    const report = await deps.db.transaction((tx) => closeWeek(tx, at, now));
    closed += 1;
    if (report.members.length > 0) await deps.events.publish(report.members, ['league', 'inbox', 'profile']);
  }
  return closed;
};

/** Every running race, settled to today in UTC, each in its own transaction. */
const raceClose: Sweep = async (deps, now) => {
  const today = localDay(now, 'UTC');
  // a race that has not started by today is left alone (Staging's demo races are dated in the Demo_Date's
  // April 2027, ahead of real time)
  const running = await deps.db
    .select({ id: races.id })
    .from(races)
    .where(and(eq(races.state, 'running'), or(isNull(races.startedOn), lte(races.startedOn, today))));
  let closed = 0;
  for (const { id } of running) {
    const settled = await deps.db.transaction((tx) => settleRace(tx, id, today));
    if (!settled.changed) continue;
    if (settled.closed) closed += 1;
    const racers = await deps.db.select({ reader: raceReaders.reader }).from(raceReaders).where(eq(raceReaders.race, id));
    await deps.events.publish(
      racers.map((r) => r.reader as ReaderId),
      ['race', 'seal', 'inbox'],
    );
  }
  return closed;
};

const exchangeLapse: Sweep = async (deps, now) => {
  const { told, swaps: lapsed } = await deps.db.transaction((tx) => lapseExchange(tx, now));
  if (told.length > 0) await deps.events.publish(told, ['inbox', 'exchange']);
  if (lapsed.length > 0) {
    const members = await deps.db.select({ a: swaps.a, b: swaps.b }).from(swaps).where(inArray(swaps.id, lapsed));
    await deps.events.publish(
      members.flatMap((m) => [m.a, m.b] as ReaderId[]),
      ['swap', 'chat', 'exchange'],
    );
  }
  return told.length + lapsed.length;
};

/** "Today's entry" to every member of a read-along on an entry's date, from 08:00 in their zone (Requirement 19.4). */
const readAlongNotice: Sweep = async (deps, now) => {
  // an entry dated today somewhere lies within a day of today in UTC
  const utcToday = localDay(now, 'UTC');
  const around = new Set([addDays(utcToday, -1), utcToday, addDays(utcToday, 1)]);
  const started = await deps.db
    .select({ id: readAlongs.id, title: readAlongs.title, bookId: readAlongs.bookId, entries: readAlongs.entries })
    .from(readAlongs)
    .where(lte(readAlongs.startsOn, addDays(utcToday, 1)));
  let sent = 0;
  for (const ra of started) {
    const dates = new Set(ra.entries.map((e) => e.date).filter((d) => around.has(d)));
    if (dates.size === 0) continue;
    const members = await deps.db
      .select({ reader: readAlongMembers.reader, zone: readers.timeZone })
      .from(readAlongMembers)
      .innerJoin(readers, eq(readers.id, readAlongMembers.reader))
      .where(eq(readAlongMembers.readAlong, ra.id));
    for (const m of members) {
      const day = localDay(now, m.zone);
      if (!dates.has(day) || localHour(now, m.zone) < NOTICE_HOUR) continue;
      const job: JobRequest = {
        name: 'push-send',
        data: { reader: m.reader, kind: 'read_along_entry', readAlongId: ra.id, bookId: ra.bookId, date: day, title: ra.title },
        key: `read-along-notice:${ra.id}:${day}:${m.reader}`,
      };
      if (await queueOnce(deps, job, now)) sent += 1;
    }
  }
  return sent;
};

/** The morning Daily parts notification, once a Local_Day for each book with Daily parts on, from the reader's morning time (Requirement 29.2). */
const dailyPartNotice: Sweep = async (deps, now) => {
  const rows = await deps.db
    .select({
      reader: readingStates.reader,
      bookId: readingStates.bookId,
      title: books.title,
      zone: readers.timeZone,
      time: readers.dailyPartTime,
    })
    .from(readingStates)
    .innerJoin(readers, eq(readers.id, readingStates.reader))
    .innerJoin(books, eq(books.id, readingStates.bookId))
    .where(and(eq(readingStates.dailyParts, true), isNull(readingStates.finishedOn)));
  let sent = 0;
  for (const r of rows) {
    // the reader's morning time from the phone, 08:00 until it says (decision I70)
    if (localHour(now, r.zone) < Number(r.time.slice(0, 2))) continue;
    const day = localDay(now, r.zone);
    const job: JobRequest = {
      name: 'push-send',
      data: { reader: r.reader, kind: 'daily_part', bookId: r.bookId, title: r.title },
      key: `daily-part-notice:${r.reader}:${day}:${r.bookId}`,
    };
    if (await queueOnce(deps, job, now)) sent += 1;
  }
  // the marks have done their work once their day is long past
  await deps.db.delete(jobMarks).where(lt(jobMarks.at, now - MARK_KEEP_MS));
  return sent;
};

/** Fixes the coming week's hunt before it starts, so every reader sees the same one (Requirement 16.3). */
const weeklyHunt: Sweep = async (deps, now) => {
  const week = weekOf(addDays(localDay(now, 'UTC'), 1));
  const lines = await deps.db.transaction((tx) => weekHunt(tx, week));
  return lines.length > 0 ? 1 : 0;
};

/** Uploads nothing uses, and Export_Bundles past their 7 days (Requirements 27.4, 39.3). */
const uploadCleanup: Sweep = async (deps, now) =>
  (await deps.db.transaction((tx) => cleanupUploads(tx, deps.uploads, now))) +
  (await deps.db.transaction((tx) => cleanupExports(tx, deps.uploads, now)));

/** The scheduled sweeps; the Worker adds the backup when it is configured (decision I69). */
export const SWEEPS: Partial<Record<ScheduledJob, Sweep>> = {
  'day-close': dayClose,
  'week-close': weekClose,
  'race-close': raceClose,
  'exchange-lapse': exchangeLapse,
  'read-along-notice': readAlongNotice,
  'daily-part-notice': dailyPartNotice,
  'weekly-hunt': weeklyHunt,
  'upload-cleanup': uploadCleanup,
  'push-receipts': (deps, now) => readPushReceipts(deps, now),
};
