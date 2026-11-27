import { REPO_METHODS, REPO_NAMES } from '@core/data/repositories/contract/methods';
import type { RepoErrorCode } from '@core/domain';
import fc from 'fast-check';
import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { redisRateLimiter } from '../../src/api/rateLimit';
import { createLogger } from '../../src/config/logger';
import { pinnedClock } from '../../src/services/clock';
import type { ServiceContext } from '../../src/services/context';
import { mountRpc, type ServiceRegistry } from '../../src/rpc/dispatch';
import { RepoError, STATUS_OF } from '../../src/rpc/errors';
import { findRoute } from '../../src/rpc/routeTable';
import { DEMO_NOW } from '../support/context';
import { openTestDb, type TestDb } from '../support/db';
import { testRedis } from '../support/redis';

let test: TestDb;
const redis = testRedis();
beforeAll(async () => {
  test = await openTestDb();
});
afterAll(async () => {
  await test.close();
});

const CONTRACT = new Set(REPO_NAMES.flatMap((repo) => Object.keys(REPO_METHODS[repo]).map((m) => `${repo}.${m}`)));

/** An app whose `streak.getStreak` (a public-free method) returns or throws what `run` says. */
function appWith(run: (ctx: ServiceContext) => Promise<unknown>): Hono {
  const app = new Hono();
  const services: ServiceRegistry = { streak: ((ctx: ServiceContext) => ({ getStreak: () => run(ctx) })) as never };
  mountRpc(app, {
    db: test.db,
    clock: pinnedClock(DEMO_NOW),
    log: createLogger({ LOG_LEVEL: 'fatal', ROLE: 'api', ENVIRONMENT: 'development' }),
    authenticate: async () => ({ reader: 'r-1', timeZone: 'UTC' }),
    limiter: { hit: async () => ({ allowed: true }), check: async () => ({ allowed: true }) },
    services,
    events: { publish: async () => undefined },
    jobs: { enqueue: async () => undefined },
    allowedCores: ['c0de'],
  });
  return app;
}

const post = (app: Hono, path: string, args: unknown[] = []) =>
  app.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer t', 'x-cread-core': 'c0de' },
    body: JSON.stringify({ args }),
  });

const repoName = fc.oneof(fc.constantFrom(...REPO_NAMES), fc.stringMatching(/^[a-z]{1,12}$/));
const methodName = fc.oneof(
  fc.constantFrom(...REPO_NAMES.flatMap((repo) => Object.keys(REPO_METHODS[repo]))),
  fc.stringMatching(/^[a-zA-Z]{1,16}$/),
);

describe('Property 1: The route table is the contract (Requirement 4.1)', () => {
  it('has a route exactly for the contract pairs, and 404 for any other', async () => {
    const app = appWith(async () => null);
    await fc.assert(
      fc.asyncProperty(repoName, methodName, async (repo, method) => {
        const inContract = CONTRACT.has(`${repo}.${method}`);
        expect(findRoute(repo, method) !== undefined).toBe(inContract);
        if (!inContract) {
          const res = await post(app, `/rpc/${repo}/${method}`);
          expect(res.status).toBe(404);
          expect(((await res.json()) as { error: { code: string } }).error.code).toBe('not_found');
        }
      }),
    );
  });
});

/** Shared_Core-shaped values: JSON, with Instants as integers and ISODates as YYYY-MM-DD. */
const instant = fc.integer({ min: 0, max: 8_640_000_000_000 });
const isoDate = fc
  .date({ min: new Date('1900-01-01'), max: new Date('2200-12-31'), noInvalidDate: true })
  .map((d) => d.toISOString().slice(0, 10));
const domainValue = fc.letrec((tie) => ({
  value: fc.oneof(
    { depthSize: 'small' },
    fc.constant(null),
    fc.boolean(),
    fc.integer(),
    fc.double({ noNaN: true, noDefaultInfinity: true }).filter((n) => !Object.is(n, -0)),
    fc.string(),
    instant,
    isoDate,
    fc.array(tie('value'), { maxLength: 5 }),
    fc.dictionary(fc.string({ minLength: 1, maxLength: 8 }), tie('value'), { maxKeys: 5 }),
  ),
})).value;

describe('Property 2: Values survive the wire (Requirements 4.2, 4.4)', () => {
  it('returns the service value deeply equal', async () => {
    await fc.assert(
      fc.asyncProperty(domainValue, async (value) => {
        const res = await post(
          appWith(async () => value),
          '/rpc/streak/getStreak',
        );
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ ok: true, value });
      }),
      { numRuns: 100 },
    );
  });
});

const codes = fc.constantFrom<RepoErrorCode>('unavailable', 'not_found', 'conflict', 'limit_reached', 'invalid_input');

describe('Property 3: Error codes round trip (Requirements 5.1, 5.2)', () => {
  it('maps every RepoError to its status with code and message intact', async () => {
    await fc.assert(
      fc.asyncProperty(codes, fc.string({ maxLength: 80 }), async (code, message) => {
        const res = await post(
          appWith(async () => {
            throw new RepoError(code, message);
          }),
          '/rpc/streak/getStreak',
        );
        expect(res.status).toBe(STATUS_OF[code]);
        expect(await res.json()).toEqual({ ok: false, error: { code, message } });
      }),
    );
  });

  it('answers 500 unavailable for anything else thrown', async () => {
    await fc.assert(
      fc.asyncProperty(fc.anything(), async (thrown) => {
        fc.pre(!(thrown instanceof RepoError) && !(typeof thrown === 'object' && thrown !== null && 'code' in thrown));
        const res = await post(
          appWith(async () => {
            throw thrown;
          }),
          '/rpc/streak/getStreak',
        );
        expect(res.status).toBe(500);
        expect(((await res.json()) as { error: { code: string } }).error.code).toBe('unavailable');
      }),
    );
  });
});

describe('Property 16: Rate limits hold in every window (Requirements 5.3, 6.6, 31.2)', () => {
  it('never allows more than the limit in any window, and Retry-After is never too early', async () => {
    let run = 0;
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 5 }),
        fc.integer({ min: 100, max: 5_000 }),
        fc.array(fc.integer({ min: 0, max: 400 }), { minLength: 1, maxLength: 40 }),
        async (limit, windowMs, gaps) => {
          run += 1;
          const limiter = redisRateLimiter(redis, `p16:${run}:`);
          const allowedAt: number[] = [];
          let t = DEMO_NOW;
          for (const gap of gaps) {
            t += gap;
            const decision = await limiter.hit('k', { limit, windowMs }, t);
            if (decision.allowed) {
              allowedAt.push(t);
              // no window of windowMs ending at t holds more than the limit
              expect(allowedAt.filter((a) => a > t - windowMs).length).toBeLessThanOrEqual(limit);
            } else {
              const inWindow = allowedAt.filter((a) => a > t - windowMs);
              expect(inWindow.length).toBe(limit);
              // waiting the Retry-After lets the oldest hit leave the window, and no shorter wait would
              const oldest = Math.min(...inWindow);
              expect(t + decision.retryAfterMs).toBe(oldest + windowMs);
            }
          }
        },
      ),
    );
  });
});
