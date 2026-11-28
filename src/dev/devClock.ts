/**
 * The pinned clock shared by Staging's API instances and Worker (decision I72): the pinned instant is kept
 * in Redis under `dev:clock`, and every process reads it every 2 seconds, so a pin made through any
 * instance holds on all of them within that.
 */
import type { AdjustableClock } from '../services/clock';

export const DEV_CLOCK_KEY = 'dev:clock';
const POLL_MS = 2000;

export interface DevClockRedis {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<unknown>;
  del(key: string): Promise<unknown>;
}

const parse = (raw: string | null): number | null => {
  const n = raw === null ? Number.NaN : Number(raw);
  return Number.isFinite(n) ? n : null;
};

/** Reads the shared pin now and then every 2 seconds; the returned function stops it. */
export async function syncDevClock(clock: AdjustableClock, redis: DevClockRedis, pollMs = POLL_MS): Promise<() => void> {
  const read = async () => clock.pin(parse(await redis.get(DEV_CLOCK_KEY)));
  await read().catch(() => undefined);
  const timer = setInterval(() => void read().catch(() => undefined), pollMs);
  timer.unref?.();
  return () => clearInterval(timer);
}

/** Pins (or with null, unpins) the shared clock, here at once and on the others within a poll. */
export async function setDevClock(clock: AdjustableClock, redis: DevClockRedis, at: number | null): Promise<void> {
  if (at === null) await redis.del(DEV_CLOCK_KEY);
  else await redis.set(DEV_CLOCK_KEY, String(at));
  clock.pin(at);
}
