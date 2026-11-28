/**
 * The Job_Queue on BullMQ (Requirement 30; decision I66): one queue, the schedules of design component 8
 * registered as job schedulers on start, on-demand jobs added under their idempotency key as job id, five
 * attempts with exponential backoff, and failed jobs kept for inspection.
 *
 * BullMQ runs Lua on Redis, which the in-memory Redis of the test suite cannot, so this file stays thin:
 * the processors it calls are tested directly.
 */
import { Queue, Worker, type ConnectionOptions, type Job } from 'bullmq';

import type { Logger } from '../config/logger';
import type { JobRequest } from '../services/context';
import {
  JOB_OPTIONS,
  jobIdOf,
  QUEUE_NAME,
  SCHEDULED_JOBS,
  SCHEDULES,
  type JobName,
  type OnDemandJob,
  type ScheduledJob,
} from './schedules';
import type { SweepDeps, Sweep } from './sweeps';

export interface JobQueue {
  enqueue(job: JobRequest): Promise<void>;
  close(): Promise<void>;
}

export function bullJobQueue(connection: ConnectionOptions): JobQueue {
  const queue = new Queue(QUEUE_NAME, { connection, defaultJobOptions: JOB_OPTIONS });
  return {
    async enqueue(job) {
      await queue.add(job.name, job.data, { jobId: jobIdOf(job.key), ...(job.delayMs !== undefined ? { delay: job.delayMs } : {}) });
    },
    close: () => queue.close(),
  };
}

/** An on-demand job's processor, given the job's data. */
export type OnDemandProcessor = (data: Readonly<Record<string, unknown>>, now: number) => Promise<unknown>;

export interface JobWorkerDeps {
  readonly connection: ConnectionOptions;
  readonly sweepDeps: SweepDeps;
  readonly sweeps: Partial<Record<ScheduledJob, Sweep>>;
  readonly onDemand: Partial<Record<OnDemandJob, OnDemandProcessor>>;
  readonly now: () => number;
  readonly log: Logger;
  readonly concurrency?: number;
}

/** Registers every schedule (replacing an older one of the same name) and starts processing. */
export async function startJobWorker(deps: JobWorkerDeps): Promise<{ close(): Promise<void> }> {
  const queue = new Queue(QUEUE_NAME, { connection: deps.connection, defaultJobOptions: JOB_OPTIONS });
  for (const name of SCHEDULED_JOBS) {
    if (deps.sweeps[name] === undefined) continue;
    await queue.upsertJobScheduler(name, { ...SCHEDULES[name], tz: 'UTC' }, { name, data: {}, opts: JOB_OPTIONS });
  }

  const worker = new Worker(
    QUEUE_NAME,
    async (job: Job) => {
      const name = job.name as JobName;
      const now = deps.now();
      const sweep = deps.sweeps[name as ScheduledJob];
      if (sweep !== undefined) return { settled: await sweep(deps.sweepDeps, now) };
      const process = deps.onDemand[name as OnDemandJob];
      if (process === undefined) throw new Error(`no processor for job ${name}`);
      return process(job.data as Record<string, unknown>, now);
    },
    { connection: deps.connection, concurrency: deps.concurrency ?? 4 },
  );
  worker.on('completed', (job, result: unknown) => deps.log.debug({ job: job.name, result }, 'job done'));
  // the error's message only: job data names readers, never secrets, but stays out of the log anyway
  worker.on('failed', (job, error) => deps.log.warn({ job: job?.name, attempt: job?.attemptsMade, err: error.message }, 'job failed'));
  return {
    async close() {
      await worker.close();
      await queue.close();
    },
  };
}
