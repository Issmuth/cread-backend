/**
 * The Cread_API process (ROLE=api): applies pending Migrations under a lock, then serves the Hono app on
 * Node's HTTP server with the Database pool and Redis client its readiness probe checks. Later tasks hand
 * both to the RPC layer.
 */
import { serve } from '@hono/node-server';
import { createNodeWebSocket } from '@hono/node-ws';
import { Redis } from 'ioredis';
import pg from 'pg';

import { createApp } from './api/app';
import { mountBookText } from './api/books';
import { mountInvites } from './api/invites';
import { mountPush } from './api/push';
import { mountUploads } from './api/uploads';
import { cdnUploadSigner, r2UploadStore } from './storage/uploads';
import { kaikkiWords, rememberMisses } from './storage/wiktionary';
import { createAuth, sessionReader } from './auth/auth';
import { resendSender } from './auth/email';
import { mountAuth } from './auth/routes';
import { mountLegal } from './legal/routes';
import { redisRateLimiter } from './api/rateLimit';
import { createDb } from './db/client';
import { migrateUnderLock } from './db/migrate';
import { mountRpc, type SessionReader } from './rpc/dispatch';
import { isDemoWorldEmail } from './services/demo';
import { adjustableClock, systemClock, type ServerClock } from './services/clock';
import { syncDevClock } from './dev/devClock';
import { mountDev } from './dev/routes';
import { errorReporterOf } from './ops/reporting';
import { cachedPlaceSearch, venueSearch } from './services/placeSearch';
import { createServices } from './services/registry';
import { cdnBookTexts } from './storage/bookText';
import type { Config } from './config/config';
import type { Logger } from './config/logger';
import { onShutdown } from './lifecycle';
import { bullJobQueue } from './jobs/queue';
import { createLiveHub } from './live/hub';
import { mountLive } from './live/routes';
import { VERSION } from './shared/version';

export async function startServer(config: Config, log: Logger): Promise<void> {
  const pool = new pg.Pool({ connectionString: config.DATABASE_URL, max: config.DATABASE_POOL_SIZE });
  pool.on('error', (error) => log.error({ err: error }, 'database pool error'));

  // fail fast while disconnected, so readiness reports Redis down instead of queueing the ping
  const redis = new Redis(config.REDIS_URL, { enableOfflineQueue: false, maxRetriesPerRequest: 1 });
  redis.on('error', (error) => log.warn({ err: error.message }, 'redis error'));

  // the schema is current before the first request is served; another instance waits on the lock
  await migrateUnderLock(pool, log);

  // Staging's demo clock can be pinned through /dev/clock, shared by every instance (decision I72). Only
  // the shared demo account and the Demo_Worlds copied from it live on it; every other account, and the
  // server itself, runs on real time.
  const devClock = config.ENVIRONMENT === 'staging' ? adjustableClock() : null;
  const clock: ServerClock = systemClock;
  const clockFor = (session: SessionReader): ServerClock =>
    devClock !== null && session.email !== undefined && isDemoWorldEmail(session.email) ? devClock : systemClock;
  const stopClockSync = devClock === null ? () => undefined : await syncDevClock(devClock, redis);

  const reporter = errorReporterOf(config, () => clock.now(), log);
  process.on('unhandledRejection', (reason) => reporter.report(reason, { where: 'unhandledRejection' }));
  const app = createApp({
    probes: { database: () => pool.query('select 1'), redis: () => redis.ping() },
    version: VERSION,
    httpsOnly: config.ENVIRONMENT !== 'development',
    onError: (error, path) => {
      log.error({ err: error, route: path }, 'request failed');
      reporter.report(error, { route: path });
    },
  });
  const db = createDb(pool);
  const auth = createAuth(
    db,
    {
      secret: config.AUTH_SECRET,
      baseUrl: config.PUBLIC_BASE_URL,
      ...(config.GOOGLE_CLIENT_ID !== undefined && config.GOOGLE_CLIENT_SECRET !== undefined
        ? { google: { clientId: config.GOOGLE_CLIENT_ID, clientSecret: config.GOOGLE_CLIENT_SECRET } }
        : {}),
    },
    resendSender(config.RESEND_API_KEY, config.EMAIL_FROM),
    clock,
  );
  mountAuth(app, auth, log);
  mountLegal(app);
  mountBookText(app, db);
  const limiter = redisRateLimiter(redis);
  // a connection in subscriber mode serves nothing else; it queues while reconnecting and resubscribes after
  const subscriber = new Redis(config.REDIS_URL);
  subscriber.on('error', (error) => log.warn({ err: error.message }, 'redis subscriber error'));
  const hub = createLiveHub(redis, subscriber);
  // the Job_Queue gets its own connection: BullMQ's commands must not share the fail-fast one
  const queueConnection = new Redis(config.REDIS_URL);
  queueConnection.on('error', (error) => log.warn({ err: error.message }, 'redis queue error'));
  const queue = bullJobQueue(queueConnection);
  const events = hub;
  const { upgradeWebSocket, injectWebSocket } = createNodeWebSocket({ app });
  mountLive(app, { hub, authenticate: sessionReader(auth, db), clock: clock, upgradeWebSocket });
  mountInvites(app, { db, clock: clock, authenticate: sessionReader(auth, db), events });
  const r2 = { endpoint: config.R2_ENDPOINT, accessKeyId: config.R2_ACCESS_KEY_ID, secretAccessKey: config.R2_SECRET_ACCESS_KEY };
  mountPush(app, { db, clock: clock, authenticate: sessionReader(auth, db) });
  mountUploads(app, {
    db,
    clock: clock,
    authenticate: sessionReader(auth, db),
    store: r2UploadStore({ ...r2, bucket: config.R2_UPLOADS_BUCKET }),
  });
  if (devClock !== null)
    mountDev(app, {
      environment: config.ENVIRONMENT,
      clock: devClock,
      redis,
      authenticate: sessionReader(auth, db),
      enqueue: (job) => queue.enqueue(job),
    });
  mountRpc(app, {
    db,
    clock: clock,
    clockFor,
    log,
    authenticate: sessionReader(auth, db),
    limiter,
    services: createServices({
      auth,
      limiter,
      texts: cdnBookTexts(),
      places: cachedPlaceSearch(venueSearch, () => clock.now()),
      lockDemo: config.ENVIRONMENT === 'staging',
      // each "Explore the demo" gets its own untouched copy of the demo (judges, December 2026)
      demoWorlds: config.ENVIRONMENT === 'staging',
      // any word the dictionary lacks, from Wiktionary through kaikki.org (decision I84)
      words: rememberMisses(kaikkiWords(), () => clock.now()),
    }),
    events,
    jobs: queue,
    allowedCores: config.ALLOWED_CORE_COMMITS,
    report: reporter,
    uploads: cdnUploadSigner(config.CDN_BASE_URL, config.CDN_SIGNING_KEY),
  });

  const server = serve({ fetch: app.fetch, port: config.PORT, hostname: '0.0.0.0' }, (info) =>
    log.info({ port: info.port, version: VERSION }, 'api listening'),
  );
  injectWebSocket(server);

  onShutdown(log, [
    () => new Promise<void>((resolve) => server.close(() => resolve())),
    async () => stopClockSync(),
    () => pool.end(),
    () => queue.close(),
    () => queueConnection.quit(),
    () => subscriber.quit(),
    () => redis.quit(),
  ]);
}
