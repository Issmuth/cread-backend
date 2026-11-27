import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { APP_RETURN_PATH, createAuth, placeholderName, sessionReader, type Auth } from '../src/auth/auth';
import { recordingSender } from '../src/auth/email';
import { APP_SCHEME, mountAuth } from '../src/auth/routes';
import { createLogger } from '../src/config/logger';
import { readers } from '../src/db/schema';
import { pinnedClock } from '../src/services/clock';
import { DEMO_NOW } from './support/context';
import { openTestDb, truncateAll, type TestDb } from './support/db';

const BASE = 'http://api.test';
let test: TestDb;
let auth: Auth;
let app: Hono;
const mail = recordingSender();

beforeAll(async () => {
  test = await openTestDb();
  auth = createAuth(test.db, { secret: 'x'.repeat(40), baseUrl: BASE }, mail, pinnedClock(DEMO_NOW));
  app = new Hono();
  mountAuth(app, auth, createLogger({ LOG_LEVEL: 'fatal', ROLE: 'api', ENVIRONMENT: 'development' }));
});
afterAll(async () => {
  await test.close();
});
beforeEach(async () => {
  await truncateAll(test);
  mail.sent.length = 0;
});

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  app.request(`${BASE}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });

/** The path and query of a URL Better Auth wrote, to replay against the in-process app. */
const local = (url: string) => {
  const u = new URL(url, BASE);
  return `${BASE}${u.pathname}${u.search}`;
};

describe('Auth_Service (Requirements 6.1, 6.2, 6.3, 6.5, 6.7)', () => {
  it('signs up with email and password, returns a bearer token, and creates the reader', async () => {
    const res = await post('/auth/sign-up/email', { email: 'ada@example.com', password: 'correct horse', name: 'ada' });
    expect(res.status).toBe(200);
    const token = res.headers.get('set-auth-token');
    expect(token).toBeTruthy();

    const session = await sessionReader(auth, test.db)(token ?? '');
    expect(session).not.toBeNull();
    const [row] = await test.db
      .select()
      .from(readers)
      .where(eq(readers.id, session?.reader ?? ''));
    expect(row?.readerNo).toBeGreaterThanOrEqual(10001);
    expect(row?.name).toBe(placeholderName(row?.readerNo ?? 0));
    expect(row?.memberSince).toBe('2027-04-13');
  });

  it('refuses a password under 8 characters', async () => {
    const res = await post('/auth/sign-up/email', { email: 'bo@example.com', password: 'short', name: 'bo' });
    expect(res.status).toBe(400);
  });

  it('gives each new account the next reader number', async () => {
    await post('/auth/sign-up/email', { email: 'a@example.com', password: 'password-a', name: 'a' });
    await post('/auth/sign-up/email', { email: 'b@example.com', password: 'password-b', name: 'b' });
    const rows = await test.db.select({ no: readers.readerNo }).from(readers);
    const numbers = rows.map((r) => r.no).sort((x, y) => x - y);
    expect(numbers[1]).toBe((numbers[0] ?? 0) + 1);
  });

  it('rejects an unknown or revoked token', async () => {
    const lookup = sessionReader(auth, test.db);
    expect(await lookup('not-a-token')).toBeNull();
    const res = await post('/auth/sign-up/email', { email: 'cy@example.com', password: 'password-c', name: 'cy' });
    const token = res.headers.get('set-auth-token') ?? '';
    expect(await lookup(token)).not.toBeNull();
    await post('/auth/sign-out', {}, { authorization: `Bearer ${token}` });
    expect(await lookup(token)).toBeNull();
  });

  it('signs in through an emailed link and hands the app a single-use code, never the token', async () => {
    // links sign in existing accounts only (decision I24)
    await post('/auth/sign-up/email', { email: 'dee@example.com', password: 'password-d', name: 'dee' });
    const asked = await post('/auth/sign-in/magic-link', { email: 'dee@example.com', callbackURL: APP_RETURN_PATH });
    expect(asked.status).toBe(200);
    expect(mail.sent).toHaveLength(1);
    const link = /https?:\/\/\S+/.exec(mail.sent[0]?.text ?? '')?.[0] ?? '';
    expect(mail.sent[0]?.to).toBe('dee@example.com');

    // the browser opens the link: Better Auth verifies it, sets its cookie and sends it to app-return
    const verified = await app.request(local(link), { redirect: 'manual' });
    expect(verified.status).toBe(302);
    const cookie = (verified.headers.getSetCookie?.() ?? [verified.headers.get('set-cookie') ?? '']).map((c) => c.split(';')[0]).join('; ');
    const back = await app.request(local(verified.headers.get('location') ?? ''), { headers: { cookie }, redirect: 'manual' });
    expect(back.status).toBe(302);
    const deepLink = back.headers.get('location') ?? '';
    expect(deepLink.startsWith(`${APP_SCHEME}signed-in?code=`)).toBe(true);
    const code = new URL(deepLink).searchParams.get('code') ?? '';

    // the app exchanges the code for its Session_Token, once
    const exchanged = await post('/auth/one-time-token/verify', { token: code });
    expect(exchanged.status).toBe(200);
    const token = exchanged.headers.get('set-auth-token') ?? '';
    expect(await sessionReader(auth, test.db)(token)).not.toBeNull();
    expect(deepLink).not.toContain(token);
    expect((await post('/auth/one-time-token/verify', { token: code })).status).toBe(400);

    // and the link itself works once
    const again = await app.request(local(link), { redirect: 'manual' });
    expect(again.headers.get('location') ?? '').toContain('error');
  });

  it('never creates an account from a link', async () => {
    await post('/auth/sign-in/magic-link', { email: 'nobody@example.com', callbackURL: APP_RETURN_PATH });
    const link = /https?:\/\/\S+/.exec(mail.sent[0]?.text ?? '')?.[0];
    if (link !== undefined) {
      const verified = await app.request(local(link), { redirect: 'manual' });
      expect(verified.headers.get('location') ?? '').toContain('error');
    }
    const { rows } = await test.client.query<{ n: number }>('select count(*)::int as n from auth_users');
    expect(rows[0]?.n).toBe(0);
  });

  it('refuses the app-return page without a fresh session', async () => {
    const res = await app.request(`${BASE}${APP_RETURN_PATH}`, { redirect: 'manual' });
    expect(res.status).toBe(400);
  });

  it('serves the reset page only for a well-formed token', async () => {
    expect((await app.request(`${BASE}/auth/reset?token=abcDEF123_-xyz`)).status).toBe(200);
    expect((await app.request(`${BASE}/auth/reset?token=${encodeURIComponent('</script><script>alert(1)')}`)).status).toBe(400);
  });
});
