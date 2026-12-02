/**
 * The Worker process (ROLE=worker): runs the Job_Queue's schedules and on-demand jobs (Requirement 30;
 * decision I66) against the Database, publishing Invalidation_Events to the Live_Channel after each
 * unit's commit.
 */
import type { ReaderId } from '@core/domain';
import { isNotNull } from 'drizzle-orm';
import { Redis } from 'ioredis';
import pg from 'pg';

import type { Config } from './config/config';
import type { Logger } from './config/logger';
import { createDb } from './db/client';
import { readers } from './db/schema';
import { bullJobQueue, startJobWorker } from './jobs/queue';
import { SWEEPS } from './jobs/sweeps';
import { onShutdown } from './lifecycle';
import { livePublisher } from './live/hub';
import { systemClock, type ServerClock } from './services/clock';
import { closeDemoDay } from './dev/demoDay';
import { errorReporterOf } from './ops/reporting';
import { simulateDay } from './dev/simulateDay';
import { VERSION } from './shared/version';
import { resendSender } from './auth/email';
import { pgDump, r2BackupStore, runBackup } from './backup/backup';
import { buildExport, deleteAccount } from './jobs/account';
import { sendPush } from './push/send';
import { expoPushService } from './push/service';
import { r2UploadStore } from './storage/uploads';

export async function startWorker(config: Config, log: Logger): Promise<void> {
  const pool = new pg.Pool({ connectionString: config.DATABASE_URL, max: config.DATABASE_POOL_SIZE });
  pool.on('error', (error) => log.error({ err: error }, 'database pool error'));
  const db = createDb(pool);
  // BullMQ blocks on its connection, so it must not give up on a command (maxRetriesPerRequest: null)
  const connection = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });
  connection.on('error', (error) => log.warn({ err: error.message }, 'redis error'));
  const publisher = new Redis(config.REDIS_URL);
  publisher.on('error', (error) => log.warn({ err: error.message }, 'redis publisher error'));
  // the sweeps run on real time; Staging's pinned Demo_Date belongs to the demo account alone, and its
  // "Next day" closes the demo world's day itself (closeDemoDay; decision I72)
  const clock: ServerClock = systemClock;
  const staging = config.ENVIRONMENT === 'staging';

  const reporter = errorReporterOf(config, () => clock.now(), log);
  // with ROLE=all the API's reporter already hears these
  if (config.ROLE !== 'all') process.on('unhandledRejection', (reason) => reporter.report(reason, { where: 'unhandledRejection' }));
  const queue = bullJobQueue(connection);
  const push = expoPushService(config.EXPO_ACCESS_TOKEN);
  const store = r2UploadStore({
    endpoint: config.R2_ENDPOINT,
    accessKeyId: config.R2_ACCESS_KEY_ID,
    secretAccessKey: config.R2_SECRET_ACCESS_KEY,
    bucket: config.R2_UPLOADS_BUCKET,
  });
  // configured together, and always in production (decision I69)
  const backups =
    config.R2_BACKUPS_BUCKET === undefined || config.BACKUP_PUBLIC_KEY === undefined
      ? null
      : {
          store: r2BackupStore({
            endpoint: config.R2_ENDPOINT,
            accessKeyId: config.R2_ACCESS_KEY_ID,
            secretAccessKey: config.R2_SECRET_ACCESS_KEY,
            bucket: config.R2_BACKUPS_BUCKET,
          }),
          dump: () => pgDump(config.DATABASE_URL),
          publicKey: config.BACKUP_PUBLIC_KEY,
        };
  if (backups === null) log.warn('backups are off: R2_BACKUPS_BUCKET and BACKUP_PUBLIC_KEY are not set');
  const mail = resendSender(config.RESEND_API_KEY, config.EMAIL_FROM);
  const events = livePublisher(publisher);
  const worker = await startJobWorker({
    connection,
    sweepDeps: { db, events, enqueue: (job) => queue.enqueue(job), uploads: store, push },
    sweeps: backups === null ? SWEEPS : { ...SWEEPS, backup: (_deps, now) => runBackup(backups, now) },
    onDemand: {
      'push-send': (data, now) => sendPush({ db, push }, data, now),
      'export-build': (data, now) => buildExport({ db, store, mail }, data, now),
      ...(!staging
        ? {}
        : {
            // Staging's "Next day": the sample readers live it, and every account's screens refresh
            'dev-next-day': async (data: Readonly<Record<string, unknown>>) => {
              const at = Number(data.at);
              const lived = await simulateDay(db, at);
              const closed = await closeDemoDay(db, at);
              if (closed.readers.length > 0) await events.publish(closed.readers, ['streak', 'profile']);
              const accounts = (await db.select({ id: readers.id }).from(readers).where(isNotNull(readers.userId))).map((r) => r.id);
              if (accounts.length > 0)
                await events.publish(accounts, ['reading', 'race', 'checkpoint', 'league', 'feed', 'friend', 'swap', 'exchange', 'chat']);
              return lived;
            },
          }),
      'account-delete': async (data, now) => {
        const result = await deleteAccount({ db, store }, String(data.reader) as ReaderId, now);
        if (result.told.length > 0)
          await events.publish(result.told, ['friend', 'feed', 'note', 'exchange', 'swap', 'chat', 'race', 'club', 'inbox', 'league']);
        return { deleted: result.deleted };
      },
    },
    now: () => clock.now(),
    log,
    report: reporter,
  });
  log.info({ version: VERSION }, 'worker started');

  onShutdown(log, [
    () => worker.close(),
    () => queue.close(),
    () => pool.end(),
    () => publisher.quit(),
    () => connection.quit(),
  ]);
}
