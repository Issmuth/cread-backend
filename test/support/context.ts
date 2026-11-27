/**
 * Builds a `ServiceContext` for tests (Requirement 38.1): a pinned Server_Clock and sinks that record
 * the Invalidation_Events and jobs a call causes, so tests can assert on them.
 */
import type { ReaderId } from '@core/domain';

import type { Db, Tx } from '../../src/db/client';
import { pinnedClock, type PinnedClock } from '../../src/services/clock';
import type { JobRequest, QueryArea, ServiceContext } from '../../src/services/context';

/** 09:41 on Tuesday 13 April 2027 in Addis Ababa, the Prototype's Demo_Date. */
export const DEMO_NOW = Date.UTC(2027, 3, 13, 6, 41);
export const DEMO_ZONE = 'Africa/Addis_Ababa';

export interface RecordedEvent {
  readonly readers: readonly ReaderId[];
  readonly areas: readonly QueryArea[];
}

export interface TestContext extends ServiceContext {
  readonly clock: PinnedClock;
  readonly recorded: { readonly events: RecordedEvent[]; readonly jobs: JobRequest[] };
}

export function testContext(tx: Tx | Db, options: { reader?: ReaderId | null; zone?: string; now?: number } = {}): TestContext {
  const events: RecordedEvent[] = [];
  const jobs: JobRequest[] = [];
  return {
    // a test may pass the Database itself where no transaction is needed
    tx: tx as Tx,
    clock: pinnedClock(options.now ?? DEMO_NOW),
    reader: options.reader === undefined ? 'reader-1' : options.reader,
    zone: options.zone ?? DEMO_ZONE,
    events: { invalidate: (readers, areas) => events.push({ readers: [...readers], areas: [...areas] }) },
    jobs: { enqueue: (job) => jobs.push(job) },
    recorded: { events, jobs },
  };
}
