/**
 * The Job_Queue's jobs and schedules (Requirement 30; design component 8; decision I66). Every job carries
 * an idempotency key, which is its BullMQ job id, so the same key queued twice is one job; each processor
 * is idempotent as well, so a retry or a second schedule tick changes nothing.
 */
import type { JobsOptions } from 'bullmq';

export const QUEUE_NAME = 'cread';

/** The jobs that run on a schedule, each one a sweep over what has fallen due by its tick. */
export type ScheduledJob =
  | 'day-close'
  | 'week-close'
  | 'race-close'
  | 'exchange-lapse'
  | 'read-along-notice'
  | 'daily-part-notice'
  | 'weekly-hunt'
  | 'push-receipts'
  | 'upload-cleanup'
  | 'backup';

/** The jobs the services queue as a call needs them; `dev-next-day` exists in Staging only (decision I72). */
export type OnDemandJob = 'push-send' | 'export-build' | 'account-delete' | 'dev-next-day';

export type JobName = ScheduledJob | OnDemandJob;

const MINUTE = 60_000;

/** Each scheduled job's repeat: every N milliseconds, or a cron pattern in UTC. */
export const SCHEDULES: Readonly<Record<ScheduledJob, { readonly every: number } | { readonly pattern: string }>> = {
  'day-close': { every: 15 * MINUTE },
  'week-close': { every: 15 * MINUTE },
  'race-close': { every: 15 * MINUTE },
  'exchange-lapse': { every: 15 * MINUTE },
  'read-along-notice': { pattern: '5 * * * *' },
  'daily-part-notice': { pattern: '5 * * * *' },
  'weekly-hunt': { pattern: '0 12 * * 0' },
  'push-receipts': { every: 15 * MINUTE },
  'upload-cleanup': { pattern: '30 3 * * *' },
  backup: { pattern: '0 2 * * *' },
};

export const SCHEDULED_JOBS = Object.keys(SCHEDULES) as ScheduledJob[];

/** Five attempts with exponential backoff; a job that still fails stays in the queue (Requirement 30.3). */
export const JOB_OPTIONS: JobsOptions = {
  attempts: 5,
  backoff: { type: 'exponential', delay: 30_000 },
  removeOnComplete: { age: 7 * 24 * 3600, count: 10_000 },
  removeOnFail: false,
};

/** BullMQ refuses `:` in a custom job id; the idempotency keys use it, so it is swapped for `|`. */
export const jobIdOf = (key: string): string => key.replaceAll(':', '|');
