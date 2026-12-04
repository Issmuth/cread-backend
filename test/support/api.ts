import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import type { BundledBook } from '@core/domain';
/**
 * The whole Cread_API in process for tests: PGlite, an in-memory Redis, a recording EmailSender, a pinned
 * Server_Clock, Better Auth and the dispatcher with the real service registry. Calls go through Hono's
 * `app.request`, so every middleware runs as it does in production.
 */
import type { JobRequest, QueryArea } from '../../src/services/context';
import type { ReaderId } from '@core/domain';
import { Hono } from 'hono';

import { redisRateLimiter } from '../../src/api/rateLimit';
import { createAuth, sessionReader, type Auth } from '../../src/auth/auth';
import { recordingSender } from '../../src/auth/email';
import { mountAuth } from '../../src/auth/routes';
import { mountInvites } from '../../src/api/invites';
import { mountPush } from '../../src/api/push';
import { mountUploads } from '../../src/api/uploads';
import { cdnUploadSigner, memoryUploadStore } from '../../src/storage/uploads';
import type { WordSource } from '../../src/storage/wiktionary';
import { createLogger } from '../../src/config/logger';
import { mountRpc, type SessionReader } from '../../src/rpc/dispatch';
import { pinnedClock, type PinnedClock, type ServerClock } from '../../src/services/clock';
import { isDemoWorldEmail } from '../../src/services/demo';
import { cachedPlaceSearch, venueSearch } from '../../src/services/placeSearch';
import { createServices } from '../../src/services/registry';
import type { BookTextLoader } from '../../src/storage/bookText';
import { DEMO_NOW, DEMO_ZONE } from './context';
import type { TestDb } from './db';
import { testRedis } from './redis';

export const TEST_BASE = 'http://api.test';

/** Book texts from the vendored app's bundled books, as the CDN would serve their published versions. */
export const vendoredBookTexts: BookTextLoader = async (_q, bookId) => {
  const file = resolve(process.cwd(), 'vendor/cread/src/books/generated', `${bookId}.json`);
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as BundledBook) : null;
};
export const TEST_CORE = 'c0re5eed';

export interface RpcResult<T = unknown> {
  readonly status: number;
  readonly body: { ok: true; value: T } | { ok: false; error: { code: string; message: string; path?: string } };
  readonly headers: Headers;
}

export interface CallOptions {
  readonly token?: string | null;
  readonly headers?: Record<string, string>;
}

export interface TestApi {
  readonly app: Hono;
  readonly auth: Auth;
  readonly clock: PinnedClock;
  readonly mail: ReturnType<typeof recordingSender>;
  readonly redis: ReturnType<typeof testRedis>;
  readonly published: { readers: readonly ReaderId[]; areas: readonly QueryArea[] }[];
  readonly enqueued: JobRequest[];
  rpc<T = unknown>(repo: string, method: string, args: unknown[], options?: CallOptions): Promise<RpcResult<T>>;
  /** Signs up through `auth.signUp` and returns the Session_Token. */
  signUp(email: string, password?: string): Promise<string>;
  /** The private bucket, where a test "uploads" by setting an object. */
  readonly uploadStore: ReturnType<typeof memoryUploadStore>;
  /** Clears the mail, events, jobs and limiter between tests. */
  reset(): Promise<void>;
}

export const TEST_CDN = 'https://cdn.test';
export const TEST_CDN_KEY = 'k'.repeat(32);

export interface TestApiOptions {
  readonly lockDemo?: boolean;
  /** Staging's Demo_Worlds: signing in to the shared demo account opens a fresh copy of it. */
  readonly demoWorlds?: boolean;
  readonly words?: WordSource;
  /** Staging's pinned Demo_Date clock: the shared demo account's calls run on it, as `server.ts` wires it. */
  readonly demoClock?: ServerClock;
}

export function testApi(test: TestDb, options: TestApiOptions = {}): TestApi {
  const clock = pinnedClock(DEMO_NOW);
  const mail = recordingSender();
  const redis = testRedis();
  const limiter = redisRateLimiter(redis);
  const auth = createAuth(test.db, { secret: 's'.repeat(40), baseUrl: TEST_BASE }, mail, clock);
  const log = createLogger({ LOG_LEVEL: 'fatal', ROLE: 'api', ENVIRONMENT: 'development' });
  const published: TestApi['published'] = [];
  const enqueued: JobRequest[] = [];
  const app = new Hono();
  mountAuth(app, auth, log);
  mountInvites(app, {
    db: test.db,
    clock,
    authenticate: sessionReader(auth, test.db),
    events: { publish: async (readers, areas) => void published.push({ readers, areas }) },
  });
  mountPush(app, { db: test.db, clock, authenticate: sessionReader(auth, test.db) });
  const uploadStore = memoryUploadStore();
  mountUploads(app, { db: test.db, clock, authenticate: sessionReader(auth, test.db), store: uploadStore });
  const demoClock = options.demoClock;
  mountRpc(app, {
    db: test.db,
    clock,
    ...(demoClock === undefined
      ? {}
      : { clockFor: (session: SessionReader) => (session.email !== undefined && isDemoWorldEmail(session.email) ? demoClock : clock) }),
    log,
    authenticate: sessionReader(auth, test.db),
    limiter,
    services: createServices({
      auth,
      limiter,
      texts: vendoredBookTexts,
      places: cachedPlaceSearch(venueSearch, () => clock.now()),
      ...(options.lockDemo === undefined ? {} : { lockDemo: options.lockDemo }),
      ...(options.demoWorlds === undefined ? {} : { demoWorlds: options.demoWorlds }),
      ...(options.words === undefined ? {} : { words: options.words }),
    }),
    events: { publish: async (readers, areas) => void published.push({ readers, areas }) },
    jobs: { enqueue: async (job) => void enqueued.push(job) },
    allowedCores: [TEST_CORE],
    uploads: cdnUploadSigner(TEST_CDN, TEST_CDN_KEY),
  });

  async function rpc<T>(repo: string, method: string, args: unknown[], options: CallOptions = {}): Promise<RpcResult<T>> {
    const headers: Record<string, string> = { 'content-type': 'application/json', 'x-cread-core': TEST_CORE, 'x-time-zone': DEMO_ZONE };
    if (options.token != null) headers.authorization = `Bearer ${options.token}`;
    const res = await app.request(`${TEST_BASE}/rpc/${repo}/${method}`, {
      method: 'POST',
      headers: { ...headers, ...options.headers },
      body: JSON.stringify({ args }),
    });
    return { status: res.status, body: (await res.json()) as RpcResult<T>['body'], headers: res.headers };
  }

  return {
    app,
    uploadStore,
    auth,
    clock,
    mail,
    redis,
    published,
    enqueued,
    rpc,
    async signUp(email, password = 'correct horse') {
      const res = await rpc('auth', 'signUp', [email, password]);
      const token = res.headers.get('set-auth-token');
      if (res.status !== 200 || token === null) throw new Error(`sign-up failed: ${res.status} ${JSON.stringify(res.body)}`);
      return token;
    },
    async reset() {
      mail.sent.length = 0;
      published.length = 0;
      enqueued.length = 0;
      clock.set(DEMO_NOW);
      await redis.flushall();
    },
  };
}

/** The first link in the newest email to `to`. */
export function lastLink(api: TestApi, to: string): string {
  const email = [...api.mail.sent].reverse().find((m) => m.to === to);
  const link = /https?:\/\/\S+/.exec(email?.text ?? '')?.[0];
  if (link === undefined) throw new Error(`no link mailed to ${to}`);
  return link;
}

/** A URL Better Auth wrote, replayed against the in-process app. */
export function localUrl(url: string): string {
  const u = new URL(url, TEST_BASE);
  return `${TEST_BASE}${u.pathname}${u.search}`;
}
