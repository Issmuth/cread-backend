import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';

import { ConfigError, loadConfig } from '../src/config/config';
import { createLogger } from '../src/config/logger';

/** A complete, valid environment. */
const ENV: Record<string, string> = {
  ROLE: 'api',
  ENVIRONMENT: 'development',
  PUBLIC_BASE_URL: 'http://localhost:3000',
  DATABASE_URL: 'postgres://cread:cread@localhost:5432/cread',
  REDIS_URL: 'redis://localhost:6379',
  R2_ENDPOINT: 'https://account.r2.cloudflarestorage.com',
  R2_ACCESS_KEY_ID: 'key-id',
  R2_SECRET_ACCESS_KEY: 'key-secret',
  R2_BOOKS_BUCKET: 'cread-books',
  R2_UPLOADS_BUCKET: 'cread-uploads',
  CDN_BASE_URL: 'https://books.example.com',
  CDN_SIGNING_KEY: 'signing-key',
  AUTH_SECRET: 'a'.repeat(32),
  RESEND_API_KEY: 're_test',
  EMAIL_FROM: 'Cread <no-reply@example.com>',
  ALLOWED_CORE_COMMITS: '32354f5, abc1234',
};

function errorOf(env: Record<string, string | undefined>): ConfigError {
  try {
    loadConfig(env);
  } catch (error) {
    if (error instanceof ConfigError) return error;
    throw error;
  }
  throw new Error('expected a ConfigError');
}

describe('loadConfig (Requirement 3)', () => {
  it('reads a complete environment with its defaults', () => {
    const config = loadConfig(ENV);
    expect(config).toMatchObject({ PORT: 3000, DATABASE_POOL_SIZE: 10, LOG_LEVEL: 'info', ALLOWED_CORE_COMMITS: ['32354f5', 'abc1234'] });
    expect(Object.isFrozen(config)).toBe(true);
  });

  it('takes the API, the Worker, or both in one process, and nothing else (decision I79)', () => {
    for (const role of ['api', 'worker', 'all']) expect(loadConfig({ ...ENV, ROLE: role }).ROLE).toBe(role);
    expect(errorOf({ ...ENV, ROLE: 'both' }).variables).toEqual(['ROLE']);
  });

  it('names every missing variable', () => {
    const { DATABASE_URL: _db, RESEND_API_KEY: _resend, ...rest } = ENV;
    expect(errorOf(rest).variables).toEqual(expect.arrayContaining(['DATABASE_URL', 'RESEND_API_KEY']));
  });

  it('names malformed variables', () => {
    const error = errorOf({ ...ENV, ROLE: 'web', PORT: 'eighty', CDN_BASE_URL: 'not a url', AUTH_SECRET: 'short' });
    expect(error.variables).toEqual(expect.arrayContaining(['ROLE', 'PORT', 'CDN_BASE_URL', 'AUTH_SECRET']));
    expect(error.message).toContain('AUTH_SECRET');
  });

  it('wants the Google credentials together or not at all', () => {
    expect(loadConfig({ ...ENV, GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret' }).GOOGLE_CLIENT_ID).toBe('id');
    expect(errorOf({ ...ENV, GOOGLE_CLIENT_ID: 'id' }).variables).toEqual(['GOOGLE_CLIENT_SECRET']);
  });

  it('refuses an empty core-commit list', () => {
    expect(errorOf({ ...ENV, ALLOWED_CORE_COMMITS: ' , ' }).variables).toEqual(['ALLOWED_CORE_COMMITS']);
  });
});

describe('createLogger (Requirements 3.4, 33.1)', () => {
  it('writes JSON lines and never a secret, a token, a password or an email', () => {
    const lines: string[] = [];
    const sink = new Writable({
      write(chunk: Buffer, _encoding, done) {
        lines.push(chunk.toString());
        done();
      },
    });
    const log = createLogger({ LOG_LEVEL: 'info', ROLE: 'api', ENVIRONMENT: 'development' }, sink);
    log.info(
      {
        reader: 'r-1',
        password: 'ravenquill9',
        email: 'corvid@mail.example',
        sessionToken: 'tok',
        body: { token: 'tok', newPassword: 'x' },
        req: { headers: { authorization: 'Bearer tok' } },
      },
      'signed in',
    );
    const line = lines.join('');
    const entry = JSON.parse(line) as Record<string, unknown>;
    expect(entry).toMatchObject({ msg: 'signed in', reader: 'r-1', role: 'api' });
    for (const secret of ['ravenquill9', 'corvid@mail.example', 'Bearer tok', '"tok"']) expect(line).not.toContain(secret);
  });
});
