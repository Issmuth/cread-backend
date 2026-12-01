import { APIError } from 'better-auth/api';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { notes, readers, sealsPressed, shelfEntries, streakDays, streaks } from '../../src/db/schema';
import { testApi, type TestApi } from '../support/api';
import { DEMO_NOW } from '../support/context';
import { openTestDb, truncateAll, type TestDb } from '../support/db';
import { insertBook } from '../support/fixtures';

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

async function readerOf(token: string): Promise<string> {
  const session = await api.auth.api.getSession({ headers: new Headers({ authorization: `Bearer ${token}` }) });
  if (session === null) throw new Error('no session');
  return session.user.id;
}

describe('AuthRepo over the RPC_Routes (Requirements 6.1, 6.2, 7.2, 7.3)', () => {
  it('signs up: a Session, a Session_Token in Set-Auth-Token, onboarding still to do', async () => {
    const res = await api.rpc('auth', 'signUp', ['  Ada@Example.com ', 'correct horse']);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, value: { signedIn: true, onboardingDone: false, email: 'ada@example.com' } });
    const token = res.headers.get('set-auth-token') ?? '';
    expect((await api.rpc('profile', 'getCard', [], { token })).status).toBe(200);
  });

  it('refuses an email in use, ignoring case and outer spaces, with conflict', async () => {
    await api.signUp('ada@example.com');
    const res = await api.rpc('auth', 'signUp', [' ADA@example.COM', 'another password']);
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ ok: false, error: { code: 'conflict' } });
  });

  it('refuses a bad email or a short password with invalid_input', async () => {
    expect((await api.rpc('auth', 'signUp', ['not-an-email', 'correct horse'])).status).toBe(400);
    expect((await api.rpc('auth', 'signUp', ['ada@example.com', 'short'])).status).toBe(400);
  });

  it('stores only a salted hash of the password', async () => {
    await api.signUp('ada@example.com', 'correct horse');
    const { rows } = await test.client.query<{ password: string }>('select password from auth_accounts');
    expect(rows[0]?.password).not.toContain('correct horse');
    expect(rows[0]?.password.length).toBeGreaterThan(40);
  });

  it('logs in, and answers the same invalid_input for a wrong password, an unknown email or empty fields', async () => {
    await api.signUp('ada@example.com', 'correct horse');
    const ok = await api.rpc('auth', 'logIn', ['ADA@example.com', 'correct horse']);
    expect(ok.body).toEqual({ ok: true, value: { signedIn: true, onboardingDone: false, email: 'ada@example.com' } });
    expect(ok.headers.get('set-auth-token')).toBeTruthy();
    const wrong = await api.rpc('auth', 'logIn', ['ada@example.com', 'wrong horse']);
    const unknown = await api.rpc('auth', 'logIn', ['who@example.com', 'correct horse']);
    const empty = await api.rpc('auth', 'logIn', ['', '']);
    for (const res of [wrong, unknown, empty]) {
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ ok: false, error: { code: 'invalid_input', message: 'The email and password match no account' } });
      expect(res.headers.get('set-auth-token')).toBeNull();
    }
  });

  it('refuses Sign in with Apple until the iOS release, and Google without its token', async () => {
    const apple = await api.rpc('auth', 'signInWithProvider', ['apple', 'logIn']);
    expect(apple.status).toBe(400);
    expect(apple.body).toMatchObject({ error: { code: 'invalid_input' } });
    expect((await api.rpc('auth', 'signInWithProvider', ['google'])).status).toBe(400);
  });

  it('answers unavailable for Google while its credentials are not set', async () => {
    const res = await api.rpc('auth', 'signInWithProvider', ['google', 'signUp'], { headers: { 'x-provider-token': 'eyJ.fake.token' } });
    expect(res.status).toBe(503);
  });

  it('tells "Log in" with Google apart: no account, or a password account with that email', async () => {
    const signInSocial = api.auth.api.signInSocial;
    const seen: unknown[] = [];
    const refuse = (message: string) => (input: { body: unknown }) => {
      seen.push(input.body);
      return Promise.reject(APIError.from('UNAUTHORIZED', { message, code: 'OAUTH_LINK_ERROR' }));
    };
    const headers = { 'x-provider-token': 'eyJ.fake.token' };
    try {
      (api.auth.api as { signInSocial: unknown }).signInSocial = refuse('signup disabled');
      const unknown = await api.rpc('auth', 'signInWithProvider', ['google', 'logIn'], { headers });
      expect(unknown.body).toMatchObject({ error: { code: 'not_found' } });
      (api.auth.api as { signInSocial: unknown }).signInSocial = refuse('account not linked');
      const password = await api.rpc('auth', 'signInWithProvider', ['google', 'signUp'], { headers });
      expect(password.body).toMatchObject({ error: { code: 'conflict' } });
    } finally {
      (api.auth.api as { signInSocial: unknown }).signInSocial = signInSocial;
    }
    // only the Sign_Up_Screen asks Better Auth to create an account
    expect(seen).toMatchObject([{ requestSignUp: false }, { requestSignUp: true }]);
  });

  it('reports the account email as confirmed until it changes', async () => {
    const token = await api.signUp('ada@example.com');
    expect((await api.rpc('auth', 'accountEmail', [], { token })).body).toEqual({
      ok: true,
      value: { email: 'ada@example.com', confirmed: true },
    });
  });

  it('queues the export for the Worker after the call', async () => {
    const token = await api.signUp('ada@example.com');
    expect((await api.rpc('auth', 'requestExport', [], { token })).status).toBe(200);
    expect(api.enqueued).toEqual([
      {
        name: 'export-build',
        data: { reader: await readerOf(token), requestedAt: DEMO_NOW },
        key: `export-build:${await readerOf(token)}:${DEMO_NOW}`,
      },
    ]);
  });

  it('counts what the Delete_Sheet names from the Database (Requirement 7.2)', async () => {
    const token = await api.signUp('ada@example.com');
    const me = await readerOf(token);
    await insertBook(test, 'b-1');
    await insertBook(test, 'b-2');
    await test.db.insert(shelfEntries).values([
      { reader: me, bookId: 'b-1', shelf: 'reading', position: 0, addedAt: DEMO_NOW },
      { reader: me, bookId: 'b-2', shelf: 'finished', position: 0, addedAt: DEMO_NOW },
    ]);
    await test.db.insert(sealsPressed).values({ reader: me, seal: 'first-book', pressedOn: '2027-04-01' });
    await test.db
      .insert(notes)
      .values({ id: 'n-1', bookId: 'b-1', page: 3, author: me, audience: 'friends', text: 'Lovely.', createdAt: DEMO_NOW });
    // lit yesterday (12 April) and today (13 April) in Addis Ababa
    await test.db.insert(streaks).values({ reader: me });
    await test.db.insert(streakDays).values([
      { reader: me, day: '2027-04-12', kind: 'lit' },
      { reader: me, day: '2027-04-13', kind: 'lit' },
    ]);
    const res = await api.rpc('auth', 'deletionSummary', [], { token });
    expect(res.body).toEqual({ ok: true, value: { booksOnShelves: 2, streak: 2, seals: 1, notes: 1 } });
  });

  it('deletes the account: the reader leaves at once, every session ends, the Worker is asked (Requirement 7.3)', async () => {
    const token = await api.signUp('ada@example.com');
    const second = (await api.rpc('auth', 'logIn', ['ada@example.com', 'correct horse'])).headers.get('set-auth-token') ?? '';
    const me = await readerOf(token);
    expect((await api.rpc('auth', 'deleteAccount', [], { token })).status).toBe(200);
    expect((await api.rpc('profile', 'getCard', [], { token })).status).toBe(401);
    expect((await api.rpc('profile', 'getCard', [], { token: second })).status).toBe(401);
    const [row] = await test.db.select({ deletedAt: readers.deletedAt }).from(readers).where(eq(readers.id, me));
    expect(row?.deletedAt).toBe(DEMO_NOW);
    expect(api.enqueued).toContainEqual({ name: 'account-delete', data: { reader: me }, key: `account-delete:${me}`, delayMs: 0 });
    // and the account cannot sign back in while it waits for deletion
    expect((await api.rpc('auth', 'logIn', ['ada@example.com', 'correct horse'])).status).toBe(400);
  });
});

describe('The shared demo account (launch task 3.6, decision I83)', () => {
  it('on Staging cannot be deleted or given another email or password, but plays like any account', async () => {
    const staging = testApi(test, { lockDemo: true });
    const demo = await staging.signUp('corvid@mail.example');
    const code = async (method: string, args: unknown[]) => {
      const res = await staging.rpc('auth', method, args, { token: demo });
      return res.body.ok ? 'ok' : res.body.error.code;
    };
    expect(await code('deleteAccount', [])).toBe('conflict');
    expect(await code('updateAccount', [{ email: 'mine@example.com', currentPassword: 'correct horse' }])).toBe('conflict');
    expect(
      await code('updateAccount', [{ email: 'corvid@mail.example', currentPassword: 'correct horse', newPassword: 'another one' }]),
    ).toBe('conflict');
    expect(
      (await staging.rpc('profile', 'saveCard', [{ name: 'Judge', face: { kind: 'colour', colour: 'moss' } }], { token: demo })).status,
    ).toBe(200);
    expect((await staging.rpc('auth', 'logIn', ['corvid@mail.example', 'correct horse'])).status).toBe(200);
    // elsewhere it is an ordinary account
    expect((await api.rpc('auth', 'deleteAccount', [], { token: demo })).body).toEqual({ ok: true });
  });
});
