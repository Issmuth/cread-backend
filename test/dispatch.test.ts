import type { ReaderId } from '@core/domain';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { redisRateLimiter } from '../src/api/rateLimit';
import { createLogger } from '../src/config/logger';
import { readers } from '../src/db/schema';
import { pinnedClock } from '../src/services/clock';
import type { JobRequest, QueryArea, ServiceContext } from '../src/services/context';
import { mountRpc, type DispatchDeps, type ServiceRegistry } from '../src/rpc/dispatch';
import { RepoError } from '../src/rpc/errors';
import { DEMO_NOW } from './support/context';
import { openTestDb, truncateAll, type TestDb } from './support/db';
import { testRedis } from './support/redis';

const CORE = 'abc1234def';
const TOKEN = 'good-token';

let test: TestDb;
// one in-memory Redis per file: each mock instance adds listeners to a shared emitter
const redis = testRedis();
beforeAll(async () => {
  test = await openTestDb();
});
afterAll(async () => {
  await test.close();
});
beforeEach(async () => {
  await truncateAll(test);
  await redis.flushall();
  await test.db.insert(readers).values({
    id: 'r-1',
    name: 'Corvid',
    nameLower: 'corvid',
    readerNo: 1,
    memberSince: '2027-03-30',
    admitted: '2027-03-30',
    face: { kind: 'colour', colour: 'coal' },
    avatar: { kind: 'self' },
    timeZone: 'Africa/Addis_Ababa',
    createdAt: DEMO_NOW,
  });
});

interface Harness {
  readonly app: Hono;
  readonly published: { readers: readonly ReaderId[]; areas: readonly QueryArea[] }[];
  readonly enqueued: JobRequest[];
  readonly logged: string[];
}

function harness(services: ServiceRegistry, overrides: Partial<DispatchDeps> = {}): Harness {
  const published: Harness['published'] = [];
  const enqueued: JobRequest[] = [];
  const logged: string[] = [];
  const app = new Hono();
  mountRpc(app, {
    db: test.db,
    clock: pinnedClock(DEMO_NOW),
    log: createLogger({ LOG_LEVEL: 'error', ROLE: 'api', ENVIRONMENT: 'development' }, { write: (line: string) => logged.push(line) }),
    authenticate: async (token) => (token === TOKEN ? { reader: 'r-1', timeZone: 'Africa/Addis_Ababa' } : null),
    limiter: redisRateLimiter(redis),
    services,
    events: { publish: async (to, areas) => void published.push({ readers: to, areas }) },
    jobs: { enqueue: async (job) => void enqueued.push(job) },
    allowedCores: ['abc1234'],
    ...overrides,
  });
  return { app, published, enqueued, logged };
}

function call(app: Hono, path: string, args: unknown, headers: Record<string, string> = {}) {
  return app.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}`, 'x-cread-core': CORE, ...headers },
    body: JSON.stringify({ args }),
  });
}

/** A streak service stub; only the methods a test calls exist. */
function streakService(
  impl: Partial<Record<'getStreak' | 'friendStreak' | 'buyFreeze', (ctx: ServiceContext, ...args: unknown[]) => Promise<unknown>>>,
) {
  return {
    streak: ((ctx: ServiceContext) =>
      Object.fromEntries(Object.entries(impl).map(([name, fn]) => [name, (...args: unknown[]) => fn(ctx, ...args)]))) as never,
  } satisfies ServiceRegistry;
}

describe('RPC dispatcher (Requirements 4, 5)', () => {
  it('runs the service and answers { ok, value }', async () => {
    const h = harness(streakService({ friendStreak: async (ctx, readerId) => `${ctx.reader}:${String(readerId)}:${ctx.zone}` }));
    const res = await call(h.app, '/rpc/streak/friendStreak', ['pixel']);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, value: 'r-1:pixel:Africa/Addis_Ababa' });
  });

  it('refuses a body over 256 KB before reading it', async () => {
    const res = await call(harness({}).app, '/rpc/chat/send', ['s-1', 'x'.repeat(300 * 1024)]);
    expect(res.status).toBe(413);
    expect(await res.json()).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
  });

  it('answers 404 not_found for a method the contract does not have', async () => {
    const res = await call(harness({}).app, '/rpc/streak/teleport', []);
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  it('answers 426 to an app whose Shared_Core is not allowed', async () => {
    const res = await call(harness({}).app, '/rpc/streak/getStreak', [], { 'x-cread-core': 'old0000' });
    expect(res.status).toBe(426);
  });

  it('answers 401 without a valid session, but lets public methods through', async () => {
    const h = harness({ profile: (() => ({ checkName: async () => ({ taken: false }) })) as never });
    expect((await call(h.app, '/rpc/streak/getStreak', [], { authorization: 'Bearer nope' })).status).toBe(401);
    expect((await call(h.app, '/rpc/streak/getStreak', [], { authorization: '' })).status).toBe(401);
    expect((await call(h.app, '/rpc/profile/checkName', ['corvid'], { authorization: '' })).status).toBe(200);
  });

  it('answers 400 invalid_input with the failing path', async () => {
    const res = await call(harness({}).app, '/rpc/reading/recordPageTurn', ['crime', -3]);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ ok: false, error: { code: 'invalid_input', path: 'args.1' } });
  });

  it('answers 503 for a repository not served yet', async () => {
    const res = await call(harness({}).app, '/rpc/swap/list', []);
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: { code: 'unavailable', message: 'swap is not served yet' } });
  });

  it('maps a RepoError to its status, and anything else to 500 unavailable, logged and reported', async () => {
    const reported: [string, unknown][] = [];
    const h = harness(
      streakService({
        buyFreeze: async () => {
          throw new RepoError('limit_reached', 'store full');
        },
        getStreak: async () => {
          throw new Error('boom');
        },
      }),
      { report: { report: (error, tags) => void reported.push([(error as Error).message, tags]) } },
    );
    const refused = await call(h.app, '/rpc/streak/buyFreeze', []);
    expect(refused.status).toBe(429);
    expect(await refused.json()).toEqual({ ok: false, error: { code: 'limit_reached', message: 'store full' } });
    const crashed = await call(h.app, '/rpc/streak/getStreak', []);
    expect(crashed.status).toBe(500);
    expect(await crashed.json()).toEqual({ ok: false, error: { code: 'unavailable', message: 'The service is unavailable' } });
    expect(h.logged.join('')).toContain('boom');
    // a refusal is the contract working, so only the crash is reported (decision I73)
    expect(reported).toEqual([['boom', { route: 'streak.getStreak' }]]);
  });

  it('publishes events and enqueues jobs only after commit, and none for a rolled-back call', async () => {
    const h = harness(
      streakService({
        getStreak: async (ctx) => {
          ctx.events.invalidate(['r-2'], ['streak']);
          ctx.jobs.enqueue({ name: 'push-send', data: {}, key: 'k' });
          return 'done';
        },
        buyFreeze: async (ctx) => {
          await ctx.tx.update(readers).set({ name: 'Changed' }).where(eq(readers.id, 'r-1'));
          ctx.events.invalidate(['r-2'], ['streak']);
          throw new RepoError('conflict', 'no');
        },
      }),
    );
    await call(h.app, '/rpc/streak/getStreak', []);
    expect(h.published).toEqual([{ readers: ['r-2'], areas: ['streak'] }]);
    expect(h.enqueued).toEqual([{ name: 'push-send', data: {}, key: 'k' }]);
    await call(h.app, '/rpc/streak/buyFreeze', []);
    expect(h.published).toHaveLength(1);
    const [row] = await test.db.select({ name: readers.name }).from(readers).where(eq(readers.id, 'r-1'));
    expect(row?.name).toBe('Corvid');
  });

  it('records a changed Reader_Time_Zone and ignores an unknown one (Requirement 8.2)', async () => {
    const h = harness(streakService({ friendStreak: async (ctx) => ctx.zone }));
    await call(h.app, '/rpc/streak/friendStreak', ['x'], { 'x-time-zone': 'Atlantis/Lost' });
    const res = await call(h.app, '/rpc/streak/friendStreak', ['x'], { 'x-time-zone': 'Europe/London' });
    expect(await res.json()).toEqual({ ok: true, value: 'Europe/London' });
    const [row] = await test.db.select({ zone: readers.timeZone }).from(readers).where(eq(readers.id, 'r-1'));
    expect(row?.zone).toBe('Europe/London');
  });

  it('records a changed daily goal and ignores a malformed one (decision I39)', async () => {
    const h = harness(streakService({ friendStreak: async (ctx) => ctx.dailyGoal }));
    expect(await (await call(h.app, '/rpc/streak/friendStreak', ['x'])).json()).toEqual({ ok: true, value: 20 });
    expect(await (await call(h.app, '/rpc/streak/friendStreak', ['x'], { 'x-daily-goal': 'lots' })).json()).toEqual({
      ok: true,
      value: 20,
    });
    expect(await (await call(h.app, '/rpc/streak/friendStreak', ['x'], { 'x-daily-goal': '40' })).json()).toEqual({ ok: true, value: 40 });
    const [row] = await test.db.select({ goal: readers.dailyGoal }).from(readers).where(eq(readers.id, 'r-1'));
    expect(row?.goal).toBe(40);
  });

  it('records the Daily parts morning time the phone sends, only one the app offers (decision I70)', async () => {
    const h = harness(streakService({ friendStreak: async () => 'ok' }));
    const time = async () => (await test.db.select({ t: readers.dailyPartTime }).from(readers).where(eq(readers.id, 'r-1')))[0]?.t;
    await call(h.app, '/rpc/streak/friendStreak', ['x'], { 'x-daily-part-time': '06:30' });
    expect(await time()).toBe('08:00');
    await call(h.app, '/rpc/streak/friendStreak', ['x'], { 'x-daily-part-time': '07:00' });
    expect(await time()).toBe('07:00');
  });

  it('retries a serialization conflict and succeeds', async () => {
    let attempts = 0;
    const h = harness(
      streakService({
        getStreak: async () => {
          attempts += 1;
          if (attempts < 3) throw Object.assign(new Error('could not serialize access'), { code: '40001' });
          return attempts;
        },
      }),
    );
    expect(await (await call(h.app, '/rpc/streak/getStreak', [])).json()).toEqual({ ok: true, value: 3 });
  });

  it('answers 429 with Retry-After past the reader limit (Requirement 5.3)', async () => {
    const h = harness(streakService({ getStreak: async () => 1 }), {
      limiter: { hit: async () => ({ allowed: false, retryAfterMs: 1500 }), check: async () => ({ allowed: true }) },
    });
    const res = await call(h.app, '/rpc/streak/getStreak', []);
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('2');
  });
});

describe('Rate_Limiter (Requirement 5.3)', () => {
  it('allows the limit in a window, then refuses with the time until the oldest hit leaves it', async () => {
    const limiter = redisRateLimiter(redis);
    const rule = { limit: 3, windowMs: 10_000 };
    const decisions = [];
    for (const t of [0, 1_000, 2_000, 3_000]) decisions.push(await limiter.hit('k', rule, DEMO_NOW + t));
    expect(decisions.map((d) => d.allowed)).toEqual([true, true, true, false]);
    expect(decisions[3]).toEqual({ allowed: false, retryAfterMs: 7_000 });
    expect((await limiter.hit('k', rule, DEMO_NOW + 10_001)).allowed).toBe(true);
  });
});
