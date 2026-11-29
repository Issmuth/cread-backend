import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';

import { describe, expect, it } from 'vitest';

import { KEEP_DAILY, KEEP_WEEKLY, pastKeeping, runBackup, type BackupStore, type Dump } from '../../src/backup/backup';
import { decryptBackup, MAGIC } from '../../src/backup/crypto';
import { loadConfig } from '../../src/config/config';

const DAY = 86_400_000;
const keys = (bits = 3072) =>
  generateKeyPairSync('rsa', {
    modulusLength: bits,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
const { publicKey, privateKey } = keys();

function memoryBackupStore(): BackupStore & { readonly files: Map<string, Buffer> } {
  const files = new Map<string, Buffer>();
  return {
    files,
    has: async (key) => files.has(key),
    async putFile(key, path) {
      files.set(key, await readFile(path));
    },
    list: async (prefix) => [...files.keys()].filter((k) => k.startsWith(prefix)),
    async remove(key) {
      files.delete(key);
    },
  };
}

const dumpOf = (body: Buffer, fail?: Error): Dump => ({
  stream: Readable.from([body.subarray(0, 10), body.subarray(10)]),
  done: fail === undefined ? Promise.resolve() : Promise.reject(fail),
});

describe('Backup encryption (Requirement 39.2)', () => {
  it('is readable with the operator’s private key only, and refuses an altered file', async () => {
    const store = memoryBackupStore();
    const body = randomBytes(100_000);
    await runBackup({ store, dump: () => dumpOf(body), publicKey }, Date.parse('2027-04-13T02:00:00Z'));
    const file = store.files.get('backups/daily/2027-04-13.dump.enc');
    if (file === undefined) throw new Error('no backup written');
    expect(file.subarray(0, MAGIC.length)).toEqual(MAGIC);
    expect(file.includes(body.subarray(0, 64))).toBe(false);
    expect(decryptBackup(file, privateKey).equals(body)).toBe(true);
    expect(() => decryptBackup(file, keys().privateKey)).toThrow();
    const altered = Buffer.from(file);
    altered[altered.length - 40] = (altered[altered.length - 40] ?? 0) ^ 1;
    expect(() => decryptBackup(altered, privateKey)).toThrow();
  });

  it('encrypts an empty dump too', async () => {
    const store = memoryBackupStore();
    await runBackup({ store, dump: () => dumpOf(Buffer.alloc(0)), publicKey }, Date.parse('2027-04-13T02:00:00Z'));
    expect(decryptBackup(store.files.get('backups/daily/2027-04-13.dump.enc') ?? Buffer.alloc(0), privateKey)).toEqual(Buffer.alloc(0));
  });
});

describe('Nightly Backup (Requirement 33.4)', () => {
  it('keeps the newest 14 daily and 8 weekly (Sunday) Backups, and writes one a night', async () => {
    const store = memoryBackupStore();
    let dumps = 0;
    const deps = { store, dump: () => (dumps++, dumpOf(Buffer.from('dump'))), publicKey };
    const first = Date.parse('2027-01-01T02:00:00Z');
    for (let night = 0; night < 90; night++) {
      expect(await runBackup(deps, first + night * DAY)).toBe(1);
      // the same night again writes nothing
      expect(await runBackup(deps, first + night * DAY + 3_600_000)).toBe(0);
    }
    expect(dumps).toBe(90);
    const daily = (await store.list('backups/daily/')).sort();
    const weekly = (await store.list('backups/weekly/')).sort();
    expect(daily).toHaveLength(KEEP_DAILY);
    expect(daily.at(-1)).toBe('backups/daily/2027-03-31.dump.enc');
    expect(weekly).toHaveLength(KEEP_WEEKLY);
    for (const key of weekly) expect(new Date(`${key.slice(-19, -9)}T00:00:00Z`).getUTCDay()).toBe(0);
    expect(weekly.at(-1)).toBe('backups/weekly/2027-03-28.dump.enc');
    // 90 encrypted nights on disk: slow when the whole suite runs beside it
  }, 120_000);

  it('writes nothing when the dump fails, so the job retries', async () => {
    const store = memoryBackupStore();
    await expect(
      runBackup({ store, dump: () => dumpOf(Buffer.from('half'), new Error('pg_dump exited 1')), publicKey }, Date.now()),
    ).rejects.toThrow('pg_dump exited 1');
    expect(store.files.size).toBe(0);
  });

  it('prunes by the date in the key', () => {
    expect(pastKeeping(['b/2027-01-03', 'b/2027-01-01', 'b/2027-01-02'], 2)).toEqual(['b/2027-01-01']);
  });
});

describe('Backup configuration (decision I69)', () => {
  const base = {
    ROLE: 'worker',
    ENVIRONMENT: 'staging',
    PUBLIC_BASE_URL: 'https://api.example.com',
    DATABASE_URL: 'postgres://u:p@db:5432/cread',
    REDIS_URL: 'redis://redis:6379',
    R2_ENDPOINT: 'https://r2.example.com',
    R2_ACCESS_KEY_ID: 'id',
    R2_SECRET_ACCESS_KEY: 'secret',
    R2_BOOKS_BUCKET: 'books',
    R2_UPLOADS_BUCKET: 'uploads',
    CDN_BASE_URL: 'https://cdn.example.com',
    CDN_SIGNING_KEY: 'k',
    AUTH_SECRET: 's'.repeat(32),
    RESEND_API_KEY: 'r',
    EMAIL_FROM: 'Cread <no-reply@example.com>',
    ALLOWED_CORE_COMMITS: 'abc1234',
  };
  const oneLine = publicKey.replaceAll('\n', '\\n');

  it('is optional outside production, required in production, and set together', () => {
    expect(loadConfig(base).BACKUP_PUBLIC_KEY).toBeUndefined();
    expect(() => loadConfig({ ...base, ENVIRONMENT: 'production' })).toThrow('Backups are required in production');
    expect(() => loadConfig({ ...base, R2_BACKUPS_BUCKET: 'backups' })).toThrow('set together');
    const config = loadConfig({ ...base, ENVIRONMENT: 'production', R2_BACKUPS_BUCKET: 'backups', BACKUP_PUBLIC_KEY: oneLine });
    expect(config.BACKUP_PUBLIC_KEY).toBe(publicKey);
  });

  it('takes only an RSA public key of at least 3072 bits', () => {
    const small = keys(2048).publicKey.replaceAll('\n', '\\n');
    expect(() => loadConfig({ ...base, R2_BACKUPS_BUCKET: 'backups', BACKUP_PUBLIC_KEY: small })).toThrow('at least 3072 bits');
    expect(() => loadConfig({ ...base, R2_BACKUPS_BUCKET: 'backups', BACKUP_PUBLIC_KEY: 'not a key' })).toThrow('PEM public key');
  });
});
