/**
 * The Rate_Limiter (Requirements 5.3, 6.6, 31.2): a sliding window per key in Redis. Each allowed hit is
 * kept as a member of a sorted set scored by its time, so no window of the limit's length ever holds
 * more than the limit, unlike fixed windows, which allow twice the limit across a boundary (Property 16).
 */
import type { Redis } from 'ioredis';

export interface RateLimit {
  /** Hits allowed in any window of `windowMs`. */
  readonly limit: number;
  readonly windowMs: number;
}

export type RateDecision = { readonly allowed: true } | { readonly allowed: false; readonly retryAfterMs: number };

export interface RateLimiter {
  /** Records a hit when the window has room for it. */
  hit(key: string, rule: RateLimit, now: number): Promise<RateDecision>;
  /** Whether a hit would be allowed now, recording nothing (for limits that count only failures). */
  check(key: string, rule: RateLimit, now: number): Promise<RateDecision>;
}

/**
 * The Redis limiter. Each hit trims expired entries, records itself and counts in one transaction, then
 * withdraws itself when the window is over the limit. Concurrent hits each see the others, so under
 * contention a hit may be refused that would have fitted, but never is more than the limit allowed.
 * A refused hit leaves nothing behind, so refusals do not extend a block.
 */
export function redisRateLimiter(redis: Redis, prefix = 'rl:'): RateLimiter {
  let sequence = 0;
  return {
    async check(key, rule, now) {
      const redisKey = `${prefix}${key}`;
      const results =
        (await redis
          .multi()
          .zremrangebyscore(redisKey, '-inf', now - rule.windowMs)
          .zcard(redisKey)
          .zrange(redisKey, 0, 0, 'WITHSCORES')
          .exec()) ?? [];
      const count = Number(results[1]?.[1] ?? 0);
      if (count < rule.limit) return { allowed: true };
      const oldest = Number((results[2]?.[1] as string[] | undefined)?.[1] ?? now);
      return { allowed: false, retryAfterMs: Math.max(1, oldest + rule.windowMs - now) };
    },
    async hit(key, rule, now) {
      const redisKey = `${prefix}${key}`;
      sequence = (sequence + 1) % 1_000_000;
      const member = `${now}:${process.pid}:${sequence}`;
      const results =
        (await redis
          .multi()
          .zremrangebyscore(redisKey, '-inf', now - rule.windowMs)
          .zadd(redisKey, now, member)
          .zcard(redisKey)
          .zrange(redisKey, 0, 0, 'WITHSCORES')
          .pexpire(redisKey, rule.windowMs)
          .exec()) ?? [];
      const count = Number(results[2]?.[1] ?? 0);
      if (count <= rule.limit) return { allowed: true };
      await redis.zrem(redisKey, member);
      const oldest = Number((results[3]?.[1] as string[] | undefined)?.[1] ?? now);
      return { allowed: false, retryAfterMs: Math.max(1, oldest + rule.windowMs - now) };
    },
  };
}

/** The limits applied by the dispatcher; auth flows add their own (Requirement 6.6, task 4.2). */
export const LIMITS = {
  /** Failed sign-ins per email and per address in 15 minutes (Requirement 6.6). */
  failedSignInEmail: { limit: 5, windowMs: 15 * 60_000 },
  failedSignInAddress: { limit: 20, windowMs: 15 * 60_000 },
  /** Every call of a signed-in reader. */
  reader: { limit: 300, windowMs: 60_000 },
  /** Every signed-out call from one address. */
  address: { limit: 60, windowMs: 60_000 },
  /** Fresh Demo_Worlds opened from one address in an hour (each writes the whole demo). */
  demoWorldAddress: { limit: 20, windowMs: 60 * 60_000 },
} as const satisfies Record<string, RateLimit>;
