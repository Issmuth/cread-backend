/**
 * The Cread_API process (ROLE=api): applies pending Migrations under a lock, then serves the Hono app on
 * Node's HTTP server with the Database pool and Redis client its readiness probe checks. Later tasks hand
 * both to the RPC layer.
 */
import { serve } from '@hono/node-server';
import { Redis } from 'ioredis';
import pg from 'pg';

import { createApp } from './api/app';
import { redisRateLimiter } from './api/rateLimit';
import { createDb } from './db/client';
import { migrateUnderLock } from './db/migrate';
import { mountRpc } from './rpc/dispatch';
import { systemClock } from './services/clock';
import { SERVICES } from './services/registry';
import type { Config } from './config/config';
import type { Logger } from './config/logger';
import { onShutdown } from './lifecycle';
import { VERSION } from './shared/version';

export async function startServer(config: Config, log: Logger): Promise<void> {
  const pool = new pg.Pool({ connectionString: config.DATABASE_URL, max: config.DATABASE_POOL_SIZE });
  pool.on('error', (error) => log.error({ err: error }, 'database pool error'));

  // fail fast while disconnected, so readiness reports Redis down instead of queueing the ping
  const redis = new Redis(config.REDIS_URL, { enableOfflineQueue: false, maxRetriesPerRequest: 1 });
  redis.on('error', (error) => log.warn({ err: error.message }, 'redis error'));

  // the schema is current before the first request is served; another instance waits on the lock
  await migrateUnderLock(pool, log);

  const app = createApp({
    probes: { database: () => pool.query('select 1'), redis: () => redis.ping() },
    version: VERSION,
  });
  mountRpc(app, {
    db: createDb(pool),
    clock: systemClock,
    log,
    // replaced by the Auth_Service in task 4.1: until then no session is valid
    authenticate: async () => null,
    limiter: redisRateLimiter(redis),
    services: SERVICES,
    // the Live_Channel (task 14) and the Job_Queue (task 15) replace these
    events: { publish: async (readers, areas) => log.debug({ readers, areas }, 'invalidation (no live channel yet)') },
    jobs: { enqueue: async (job) => log.debug({ job: job.name }, 'job (no queue yet)') },
    allowedCores: config.ALLOWED_CORE_COMMITS,
  });

  const server = serve({ fetch: app.fetch, port: config.PORT, hostname: '0.0.0.0' }, (info) =>
    log.info({ port: info.port, version: VERSION }, 'api listening'),
  );

  onShutdown(log, [() => new Promise<void>((resolve) => server.close(() => resolve())), () => pool.end(), () => redis.quit()]);
}
