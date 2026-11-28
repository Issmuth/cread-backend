/**
 * The Worker process (ROLE=worker): runs the Job_Queue's schedules and on-demand jobs (Requirement 30;
 * decision I66) against the Database, publishing Invalidation_Events to the Live_Channel after each
 * unit's commit.
 */
import type { ReaderId } from '@core/domain';
import { Redis } from 'ioredis';
import pg from 'pg';

import type { Config } from './config/config';
import type { Logger } from './config/logger';
import { createDb } from './db/client';
import { bullJobQueue, startJobWorker } from './jobs/queue';
import { SWEEPS } from './jobs/sweeps';
import { onShutdown } from './lifecycle';
import { livePublisher } from './live/hub';
import { systemClock } from './services/clock';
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
      'account-delete': async (data, now) => {
        const result = await deleteAccount({ db, store }, String(data.reader) as ReaderId, now);
        if (result.told.length > 0)
          await events.publish(result.told, ['friend', 'feed', 'note', 'exchange', 'swap', 'chat', 'race', 'club', 'inbox', 'league']);
        return { deleted: result.deleted };
      },
    },
    now: () => systemClock.now(),
    log,
  });
  log.info({ version: VERSION }, 'worker started');

  onShutdown(log, [() => worker.close(), () => queue.close(), () => pool.end(), () => publisher.quit(), () => connection.quit()]);
}
