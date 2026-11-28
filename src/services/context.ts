/**
 * What every service method runs with (design component 4): the call's transaction, the Server_Clock,
 * the reader and their Reader_Time_Zone, and sinks for the Invalidation_Events and jobs the call causes.
 * The dispatcher releases the sinks only after the transaction commits (design, Request lifecycle).
 */
import type { RepoName, Repositories } from '@core/data/repositories';
import type { ReaderId } from '@core/domain';

import type { Db, Tx } from '../db/client';
import type { ServerClock } from './clock';

/** A top-level query area of the app's Query_Layer (`cread/src/query/keys.ts`). */
export type QueryArea =
  | 'auth'
  | 'profile'
  | 'catalogue'
  | 'shelf'
  | 'reading'
  | 'streak'
  | 'quest'
  | 'inbox'
  | 'race'
  | 'checkpoint'
  | 'league'
  | 'note'
  | 'word'
  | 'club'
  | 'friend'
  | 'feed'
  | 'exchange'
  | 'swap'
  | 'chat'
  | 'place'
  | 'seal'
  | 'settings';

/** Tells readers' phones which areas to refetch (Requirement 28.2). */
export interface EventSink {
  invalidate(readers: readonly ReaderId[], areas: readonly QueryArea[]): void;
}

/** A job the call queues; enqueued after commit with its idempotency key (design component 8). */
export interface JobRequest {
  readonly name: string;
  readonly data: Readonly<Record<string, unknown>>;
  readonly key: string;
  readonly delayMs?: number;
}

export interface JobSink {
  enqueue(job: JobRequest): void;
}

/** What a service may read of the HTTP request (the bearer token, `X-Provider-Token`, the caller's address). */
export interface RequestView {
  header(name: string): string | undefined;
  /** The caller's address, for per-address limits. */
  readonly address: string;
}

/** Response headers a service sets (the `Set-Auth-Token` of a sign-in); sent only when the call succeeds. */
export interface ReplySink {
  header(name: string, value: string): void;
}

export interface ServiceContext {
  readonly tx: Tx;
  readonly request: RequestView;
  readonly reply: ReplySink;
  readonly clock: ServerClock;
  /** The signed-in reader; null on the public methods (Requirement 4.6). */
  readonly reader: ReaderId | null;
  /** The reader's Reader_Time_Zone (Requirement 8.2). */
  readonly zone: string;
  /** Pages a day that light the day (UI 23.4; decision I39). */
  readonly dailyGoal: number;
  readonly events: EventSink;
  readonly jobs: JobSink;
}

export type ServiceFactory<K extends RepoName> = (ctx: ServiceContext) => Repositories[K];

/** The context of a repository that runs outside a dispatcher transaction: the Database itself instead. */
export type PlainContext = Omit<ServiceContext, 'tx'> & { readonly db: Db };

/**
 * A repository whose writes go through a library with its own connection (the Auth_Service's Better
 * Auth), served without a dispatcher transaction so no connection is held idle around them.
 */
export interface OutsideTransaction<K extends RepoName> {
  readonly outsideTransaction: (ctx: PlainContext) => Repositories[K];
}

export function outsideTransaction<K extends RepoName>(factory: (ctx: PlainContext) => Repositories[K]): OutsideTransaction<K> {
  return { outsideTransaction: factory };
}
