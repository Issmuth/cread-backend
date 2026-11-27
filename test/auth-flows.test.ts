/**
 * Auth flows end to end through the RPC_Routes and Better Auth's own routes (Requirements 6.1, 6.3,
 * 6.4, 6.5, 6.6). Link and session expiry are Better Auth's and follow the system clock (decision I27),
 * so those tests move it with a fake Date; the failed sign-in limits follow the Server_Clock.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { lastLink, localUrl, testApi, TEST_BASE, type TestApi } from './support/api';
import { openTestDb, truncateAll, type TestDb } from './support/db';

let test: TestDb;
let api: TestApi;
beforeAll(async () => {
  test = await openTestDb();
  api = testApi(test);
});
afterAll(async () => {
  await test.close();
});
beforeEach(async () => {
  await truncateAll(test);
  await api.reset();
});
afterEach(() => {
  vi.useRealTimers();
});

const PASSWORD = 'correct horse';
const MINUTE = 60_000;

const open = (url: string, headers: Record<string, string> = {}) => api.app.request(localUrl(url), { redirect: 'manual', headers });
const cookiesOf = (res: Response) =>
  res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');

async function valid(token: string): Promise<boolean> {
  return (await api.rpc('profile', 'getCard', [], { token })).status === 200;
}

/** Follows an emailed sign-in link the way the phone's browser and the app do, returning the new token. */
async function useSignInLink(link: string): Promise<string | null> {
  const verified = await open(link);
  const next = verified.headers.get('location') ?? '';
  if (verified.status !== 302 || next.includes('error')) return null;
  const back = await open(next, { cookie: cookiesOf(verified) });
  const code = new URL(back.headers.get('location') ?? 'x:/').searchParams.get('code');
  if (code === null) return null;
  const exchanged = await api.app.request(`${TEST_BASE}/auth/one-time-token/verify`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: code }),
  });
  return exchanged.headers.get('set-auth-token');
}

describe('failed sign-in limits (Requirement 6.6)', () => {
  it('allows 5 failed sign-ins per email in 15 minutes, then refuses even the right password until the window passes', async () => {
    await api.signUp('ada@example.com', PASSWORD);
    for (let i = 0; i < 5; i += 1) expect((await api.rpc('auth', 'logIn', ['ada@example.com', `wrong ${i}`])).status).toBe(400);
    const blocked = await api.rpc('auth', 'logIn', ['ADA@example.com', PASSWORD]);
    expect(blocked.status).toBe(429);
    expect(blocked.body).toMatchObject({ ok: false, error: { code: 'limit_reached' } });

    api.clock.advance(15 * MINUTE + 1);
    expect((await api.rpc('auth', 'logIn', ['ada@example.com', PASSWORD])).status).toBe(200);
  });

  it('does not count successful sign-ins', async () => {
    await api.signUp('ada@example.com', PASSWORD);
    for (let i = 0; i < 8; i += 1) expect((await api.rpc('auth', 'logIn', ['ada@example.com', PASSWORD])).status).toBe(200);
  });

  it('allows 20 failed sign-ins per address across emails', async () => {
    const from = { 'x-forwarded-for': '198.51.100.4' };
    for (let i = 0; i < 20; i += 1) {
      expect((await api.rpc('auth', 'logIn', [`r${i % 4}-${i}@example.com`, 'nope nope'], { headers: from })).status).toBe(400);
    }
    expect((await api.rpc('auth', 'logIn', ['fresh@example.com', 'nope nope'], { headers: from })).status).toBe(429);
    // another address is not affected
    expect(
      (await api.rpc('auth', 'logIn', ['fresh@example.com', 'nope nope'], { headers: { 'x-forwarded-for': '198.51.100.5' } })).status,
    ).toBe(400);
  });
});

describe('emailed links (Requirement 6.3)', () => {
  it('answers the same for unknown emails and mails nothing to them', async () => {
    await api.signUp('ada@example.com', PASSWORD);
    const known = await api.rpc('auth', 'requestSignInLink', ['ada@example.com']);
    const unknown = await api.rpc('auth', 'requestSignInLink', ['who@example.com']);
    expect(unknown.status).toBe(known.status);
    expect(unknown.body).toEqual(known.body);
    const resetKnown = await api.rpc('auth', 'requestPasswordReset', ['ada@example.com']);
    const resetUnknown = await api.rpc('auth', 'requestPasswordReset', ['who@example.com']);
    expect(resetUnknown.body).toEqual(resetKnown.body);
    expect(api.mail.sent.map((m) => m.to)).toEqual(['ada@example.com', 'ada@example.com']);
  });

  it('signs in through a link once', async () => {
    await api.signUp('ada@example.com', PASSWORD);
    await api.rpc('auth', 'requestSignInLink', ['ada@example.com']);
    const link = lastLink(api, 'ada@example.com');
    const token = await useSignInLink(link);
    expect(token).not.toBeNull();
    expect(await valid(token ?? '')).toBe(true);
    expect(await useSignInLink(link)).toBeNull();
  });

  it('lets a sign-in link expire after 15 minutes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    await api.signUp('ada@example.com', PASSWORD);
    await api.rpc('auth', 'requestSignInLink', ['ada@example.com']);
    vi.setSystemTime(Date.now() + 15 * MINUTE + 1000);
    expect(await useSignInLink(lastLink(api, 'ada@example.com'))).toBeNull();
  });

  it('resets the password once through the emailed link, ending every session', async () => {
    const token = await api.signUp('ada@example.com', PASSWORD);
    await api.rpc('auth', 'requestPasswordReset', ['ada@example.com']);
    const landed = await open(lastLink(api, 'ada@example.com'));
    const page = new URL(landed.headers.get('location') ?? '', TEST_BASE);
    expect(page.pathname).toBe('/auth/reset');
    const resetToken = page.searchParams.get('token') ?? '';
    expect((await api.app.request(localUrl(page.toString()))).status).toBe(200);

    const reset = (password: string) =>
      api.app.request(`${TEST_BASE}/auth/reset-password`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ newPassword: password, token: resetToken }),
      });
    expect((await reset('a brand new one')).status).toBe(200);
    expect(await valid(token)).toBe(false);
    expect((await api.rpc('auth', 'logIn', ['ada@example.com', PASSWORD])).status).toBe(400);
    expect((await api.rpc('auth', 'logIn', ['ada@example.com', 'a brand new one'])).status).toBe(200);
    expect((await reset('yet another one')).status).toBe(400);
  });

  it('lets a reset link expire after 15 minutes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    await api.signUp('ada@example.com', PASSWORD);
    await api.rpc('auth', 'requestPasswordReset', ['ada@example.com']);
    vi.setSystemTime(Date.now() + 15 * MINUTE + 1000);
    const landed = await open(lastLink(api, 'ada@example.com'));
    expect(landed.headers.get('location') ?? '').toContain('error');
  });
});

describe('email change (Requirement 6.4)', () => {
  it('keeps the old email until the new one confirms, reporting the unconfirmed one meanwhile', async () => {
    const token = await api.signUp('ada@example.com', PASSWORD);
    const saved = await api.rpc('auth', 'updateAccount', [{ email: 'ada@newmail.com', currentPassword: PASSWORD }], { token });
    expect(saved.status).toBe(200);
    expect((await api.rpc('auth', 'accountEmail', [], { token })).body).toEqual({
      ok: true,
      value: { email: 'ada@newmail.com', confirmed: false },
    });
    // still the old address until then
    expect((await api.rpc('auth', 'logIn', ['ada@example.com', PASSWORD])).status).toBe(200);
    expect((await api.rpc('auth', 'logIn', ['ada@newmail.com', PASSWORD])).status).toBe(400);

    const confirmed = await open(lastLink(api, 'ada@newmail.com'));
    expect(confirmed.headers.get('location') ?? '').toContain('/auth/confirmed');
    expect((await api.rpc('auth', 'accountEmail', [], { token })).body).toEqual({
      ok: true,
      value: { email: 'ada@newmail.com', confirmed: true },
    });
    expect((await api.rpc('auth', 'logIn', ['ada@newmail.com', PASSWORD])).status).toBe(200);
    expect((await api.rpc('auth', 'logIn', ['ada@example.com', PASSWORD])).status).toBe(400);
  });

  it('changes nothing without the current password, and refuses an email in use', async () => {
    const token = await api.signUp('ada@example.com', PASSWORD);
    await api.signUp('bo@example.com', PASSWORD);
    const wrong = await api.rpc('auth', 'updateAccount', [{ email: 'ada@newmail.com', currentPassword: 'not it at all' }], { token });
    expect(wrong.body).toMatchObject({ ok: false, error: { code: 'invalid_input', message: 'The current password is wrong' } });
    const taken = await api.rpc('auth', 'updateAccount', [{ email: 'BO@example.com', currentPassword: PASSWORD }], { token });
    expect(taken.status).toBe(409);
    expect(api.mail.sent).toHaveLength(0);
    expect((await api.rpc('auth', 'accountEmail', [], { token })).body).toEqual({
      ok: true,
      value: { email: 'ada@example.com', confirmed: true },
    });
  });
});

describe('sessions (Requirement 6.5)', () => {
  it('ends the other sessions on a password change and gives this phone a new token', async () => {
    const phone = await api.signUp('ada@example.com', PASSWORD);
    const tablet = (await api.rpc('auth', 'logIn', ['ada@example.com', PASSWORD])).headers.get('set-auth-token') ?? '';
    const res = await api.rpc(
      'auth',
      'updateAccount',
      [{ email: 'ada@example.com', newPassword: 'a brand new one', currentPassword: PASSWORD }],
      {
        token: phone,
      },
    );
    expect(res.status).toBe(200);
    const renewed = res.headers.get('set-auth-token') ?? '';
    expect(await valid(renewed)).toBe(true);
    expect(await valid(tablet)).toBe(false);
    expect((await api.rpc('auth', 'logIn', ['ada@example.com', 'a brand new one'])).status).toBe(200);
  });

  it('revokes a session on log-out', async () => {
    const token = await api.signUp('ada@example.com', PASSWORD);
    await api.app.request(`${TEST_BASE}/auth/sign-out`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: '{}',
    });
    expect(await valid(token)).toBe(false);
  });

  it('keeps a session for 60 days without use and renews it on use', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const start = Date.now();
    const token = await api.signUp('ada@example.com', PASSWORD);
    const idle = await api.signUp('bo@example.com', PASSWORD);
    const day = (n: number) => vi.setSystemTime(start + n * 86_400_000);
    // each check is a use, and a use renews the session to 60 days from then
    day(59);
    expect(await valid(token)).toBe(true);
    day(118);
    expect(await valid(token)).toBe(true);
    day(179);
    expect(await valid(token)).toBe(false);
    // the session never used after sign-up ended on day 60
    expect(await valid(idle)).toBe(false);
  });
});
