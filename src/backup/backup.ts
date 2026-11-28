/**
 * The nightly Backup (Requirements 33.4, 39.2; decision I69): `pg_dump` in its compressed custom format,
 * encrypted for the operator, written to `backups/daily/{date}.dump.enc` and on Sundays to
 * `backups/weekly/{date}.dump.enc` as well; the newest 14 daily and 8 weekly are kept. Idempotent per
 * date: a Backup already written for the day is not written again.
 */
import { spawn } from 'node:child_process';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { DeleteObjectCommand, HeadObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';

import type { R2Config } from '../storage/objectStore';
import { encryptingStream } from './crypto';

export const KEEP_DAILY = 14;
export const KEEP_WEEKLY = 8;
const DAILY = 'backups/daily/';
const WEEKLY = 'backups/weekly/';

export interface BackupStore {
  has(key: string): Promise<boolean>;
  /** Uploads a local file. */
  putFile(key: string, path: string): Promise<void>;
  list(prefix: string): Promise<string[]>;
  remove(key: string): Promise<void>;
}

/** A database dump as a stream; it rejects `done` if the dump fails. */
export interface Dump {
  readonly stream: Readable;
  readonly done: Promise<void>;
}

export interface BackupDeps {
  readonly store: BackupStore;
  readonly dump: () => Dump;
  /** The operator's RSA public key (PEM). */
  readonly publicKey: string;
}

const dateOf = (now: number): string => new Date(now).toISOString().slice(0, 10);

/** The keys past the newest `keep` under a prefix; the date in the name orders them. */
export function pastKeeping(keys: readonly string[], keep: number): string[] {
  return [...keys].sort().reverse().slice(keep);
}

/** Writes tonight's Backup unless it exists, then prunes past 14 daily and 8 weekly. Returns 1 when written. */
export async function runBackup(deps: BackupDeps, now: number): Promise<number> {
  const date = dateOf(now);
  const daily = `${DAILY}${date}.dump.enc`;
  const weekly = new Date(now).getUTCDay() === 0 ? `${WEEKLY}${date}.dump.enc` : null;
  let written = 0;
  if (!(await deps.store.has(daily)) || (weekly !== null && !(await deps.store.has(weekly)))) {
    const dir = await mkdtemp(join(tmpdir(), 'cread-backup-'));
    try {
      const file = join(dir, 'backup.dump.enc');
      const dump = deps.dump();
      await Promise.all([pipeline(dump.stream, encryptingStream(deps.publicKey), createWriteStream(file)), dump.done]);
      if (!(await deps.store.has(daily))) await deps.store.putFile(daily, file);
      if (weekly !== null && !(await deps.store.has(weekly))) await deps.store.putFile(weekly, file);
      written = 1;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
  for (const [prefix, keep] of [
    [DAILY, KEEP_DAILY],
    [WEEKLY, KEEP_WEEKLY],
  ] as const)
    for (const key of pastKeeping(await deps.store.list(prefix), keep)) await deps.store.remove(key);
  return written;
}

/**
 * Runs `pg_dump` against the Database in its custom format (compressed). The connection goes in `PG*`
 * environment variables, so the password never shows in the process list.
 */
export function pgDump(databaseUrl: string): Dump {
  const url = new URL(databaseUrl);
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? '',
    PGHOST: url.hostname,
    PGPORT: url.port || '5432',
    PGUSER: decodeURIComponent(url.username),
    PGPASSWORD: decodeURIComponent(url.password),
    PGDATABASE: url.pathname.replace(/^\//, ''),
    ...(url.searchParams.get('sslmode') !== null ? { PGSSLMODE: url.searchParams.get('sslmode') ?? '' } : {}),
  };
  const child = spawn('pg_dump', ['--format=custom', '--compress=6', '--no-owner', '--no-privileges'], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (chunk: Buffer) => (stderr = (stderr + chunk.toString()).slice(-2000)));
  const done = new Promise<void>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`pg_dump exited ${code}: ${stderr.trim()}`))));
  });
  return { stream: child.stdout, done };
}

export function r2BackupStore(config: R2Config): BackupStore {
  const client = new S3Client({
    region: 'auto',
    endpoint: config.endpoint,
    credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
  });
  return {
    async has(key) {
      try {
        await client.send(new HeadObjectCommand({ Bucket: config.bucket, Key: key }));
        return true;
      } catch (error) {
        if ((error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404) return false;
        throw error;
      }
    },
    async putFile(key, path) {
      const { size } = await stat(path);
      await client.send(
        new PutObjectCommand({
          Bucket: config.bucket,
          Key: key,
          Body: createReadStream(path),
          ContentLength: size,
          ContentType: 'application/octet-stream',
        }),
      );
    },
    async list(prefix) {
      const keys: string[] = [];
      let token: string | undefined;
      do {
        const page = await client.send(new ListObjectsV2Command({ Bucket: config.bucket, Prefix: prefix, ContinuationToken: token }));
        for (const o of page.Contents ?? []) if (o.Key !== undefined) keys.push(o.Key);
        token = page.IsTruncated === true ? page.NextContinuationToken : undefined;
      } while (token !== undefined);
      return keys;
    },
    async remove(key) {
      await client.send(new DeleteObjectCommand({ Bucket: config.bucket, Key: key }));
    },
  };
}
