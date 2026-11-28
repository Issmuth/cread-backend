/**
 * Staging's `/dev/*` routes (Requirement 37.2; decision I72): the Screen_Gallery's pinned clock and "Next
 * day" against the real backend. Registered only while `ENVIRONMENT=staging`; production never has them.
 * Each needs a signed-in session, so the address alone does not move Staging's clock.
 *
 * - `GET /dev/clock`: `{ pinned }`, the pinned instant or null.
 * - `POST /dev/clock` with `{ at }`: pins the clock at `at` (an instant in ms), or with `null` lets it run.
 * - `POST /dev/next-day`: moves the pinned clock on a day and has the Worker live it for the sample readers.
 */
import type { Hono } from 'hono';

import type { Authenticator } from '../rpc/dispatch';
import { errorBody } from '../rpc/errors';
import type { JobRequest } from '../services/context';
import type { AdjustableClock } from '../services/clock';
import { setDevClock, type DevClockRedis } from './devClock';

export const DAY_MS = 86_400_000;

export interface DevDeps {
  readonly environment: string;
  readonly clock: AdjustableClock;
  readonly redis: DevClockRedis;
  readonly authenticate: Authenticator;
  readonly enqueue: (job: JobRequest) => Promise<void>;
}

/** Mounts the routes in Staging; true when it did. */
export function mountDev(app: Hono, deps: DevDeps): boolean {
  if (deps.environment !== 'staging') return false;

  app.use('/dev/*', async (c, next) => {
    const token = /^Bearer (.+)$/i.exec(c.req.header('authorization') ?? '')?.[1];
    if (token === undefined || (await deps.authenticate(token)) === null) return c.json(errorBody('invalid_input', 'Sign in again'), 401);
    return next();
  });

  app.get('/dev/clock', (c) => c.json({ ok: true, value: { pinned: deps.clock.pinned() } }));

  app.post('/dev/clock', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { at?: unknown } | null;
    const at = body?.at;
    if (at !== null && (typeof at !== 'number' || !Number.isSafeInteger(at) || at <= 0))
      return c.json(errorBody('invalid_input', 'The body is { at: instant } or { at: null }'), 400);
    await setDevClock(deps.clock, deps.redis, at);
    return c.json({ ok: true, value: { pinned: at } });
  });

  app.post('/dev/next-day', async (c) => {
    const pinned = deps.clock.pinned();
    if (pinned === null) return c.json(errorBody('conflict', 'Pin the clock first: POST /dev/clock'), 409);
    const at = pinned + DAY_MS;
    await setDevClock(deps.clock, deps.redis, at);
    await deps.enqueue({ name: 'dev-next-day', data: { at }, key: `dev-next-day:${at}` });
    return c.json({ ok: true, value: { pinned: at } });
  });

  return true;
}
