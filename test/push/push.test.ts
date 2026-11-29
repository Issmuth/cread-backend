import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import type { ReaderId } from '@core/domain';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { pushTickets, pushTokens } from '../../src/db/schema';
import { notificationOf, SETTING_OF, type PushKind } from '../../src/push/notifications';
import { readPushReceipts, RECEIPT_AFTER_MS, sendPush, TOKENS_PER_READER } from '../../src/push/send';
import { expoPushService, memoryPushService, NOT_REGISTERED } from '../../src/push/service';
import { testApi, type TestApi } from '../support/api';
import { DEMO_NOW } from '../support/context';
import { openTestDb, truncateAll, type TestDb } from '../support/db';

let test: TestDb;
let api: TestApi;
let push: ReturnType<typeof memoryPushService>;
const t: Record<string, string> = {};
const id: Record<string, ReaderId> = {};
const phone = (n: number) => `ExponentPushToken[phone-${n}]`;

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
  push = memoryPushService();
  for (const name of ['ada', 'bo']) {
    t[name] = await api.signUp(`${name}@example.com`);
    id[name] = ((await api.auth.api.getSession({ headers: new Headers({ authorization: `Bearer ${t[name]}` }) }))?.user.id ??
      '') as ReaderId;
  }
});

const register = (who: string, token: string, platform = 'android') => api.rpc('push', 'register', [token, platform], { token: t[who] });
const tokensOf = async (who: string) =>
  (
    await test.db
      .select({ token: pushTokens.token })
      .from(pushTokens)
      .where(eq(pushTokens.reader, id[who] ?? ''))
  )
    .map((r) => r.token)
    .sort();
const send = (data: Record<string, unknown>) => sendPush({ db: test.db, push }, data, DEMO_NOW);

describe('Push_Tokens (Requirement 29.1)', () => {
  it('registers and removes a phone’s token, refusing what is not an Expo token', async () => {
    expect((await register('ada', phone(1))).body).toEqual({ ok: true });
    expect(await tokensOf('ada')).toEqual([phone(1)]);
    expect((await register('ada', 'fcm-token')).status).toBe(400);
    expect((await register('ada', phone(2), 'windows')).status).toBe(400);
    expect((await api.rpc('push', 'register', [phone(3), 'android'])).status).toBe(401);
    // another reader cannot remove it; the reader can
    await api.rpc('push', 'unregister', [phone(1)], { token: t.bo });
    expect(await tokensOf('ada')).toEqual([phone(1)]);
    await api.rpc('push', 'unregister', [phone(1)], { token: t.ada });
    expect(await tokensOf('ada')).toEqual([]);
  });

  it('moves a token to the reader now signed in on the phone, and keeps a reader’s newest ten', async () => {
    await register('ada', phone(1));
    await register('bo', phone(1));
    expect(await tokensOf('ada')).toEqual([]);
    expect(await tokensOf('bo')).toEqual([phone(1)]);
    for (let n = 2; n <= TOKENS_PER_READER + 1; n++) {
      api.clock.set(DEMO_NOW + n);
      await register('bo', phone(n));
    }
    expect(await tokensOf('bo')).toHaveLength(TOKENS_PER_READER);
    expect(await tokensOf('bo')).not.toContain(phone(1));
  });
});

describe('Sending (Requirements 29.2, 26.2)', () => {
  it('sends to each of the reader’s phones with the screen to open, and keeps the tickets', async () => {
    await register('ada', phone(1));
    await register('ada', phone(2));
    expect(await send({ reader: id.ada, kind: 'nudge', from: id.bo })).toEqual({ sent: 2 });
    expect(push.sent.map((m) => m.to).sort()).toEqual([phone(1), phone(2)]);
    expect(push.sent[0]).toMatchObject({
      // the app's own Android channel, not Firebase's "Miscellaneous" (device review)
      channelId: 'default',
      title: 'Cread',
      body: expect.stringMatching(/ nudged you\.$/),
      data: { screen: 'inbox', params: {} },
    });
    expect(await test.db.select().from(pushTickets)).toHaveLength(2);
  });

  it('sends nothing when the matching notification setting is off, or to a reader with no phone', async () => {
    expect(await send({ reader: id.ada, kind: 'nudge', from: id.bo })).toEqual({ skipped: 'no_phone' });
    await register('ada', phone(1));
    await api.rpc('settings', 'setNotification', ['nudges', false], { token: t.ada });
    expect(await send({ reader: id.ada, kind: 'nudge', from: id.bo })).toEqual({ skipped: 'setting' });
    expect(await send({ reader: id.ada, kind: 'friend_request', from: id.bo })).toEqual({ skipped: 'setting' });
    // a kind without a switch still goes
    expect(await send({ reader: id.ada, kind: 'daily_part', bookId: 'crime', title: 'The Crime' })).toEqual({ sent: 1 });
    await api.rpc('settings', 'setPrivacy', ['friendsSetCheckpoints', false], { token: t.ada });
    expect(await send({ reader: id.ada, kind: 'checkpoint_set', from: id.bo, bookId: 'crime' })).toEqual({ skipped: 'setting' });
    expect(await send({ reader: id.ada, kind: 'made_up' })).toEqual({ skipped: 'unknown' });
    expect(push.sent).toHaveLength(1);
  });

  it('sends nothing between readers who blocked each other since it was queued', async () => {
    await register('ada', phone(1));
    await api.rpc('friend', 'block', [id.ada], { token: t.bo });
    expect(await send({ reader: id.ada, kind: 'nudge', from: id.bo })).toEqual({ skipped: 'blocked' });
  });

  it('removes a token the send already reports as no longer registered', async () => {
    await register('ada', phone(1));
    await register('ada', phone(2));
    push.gone.add(phone(2));
    expect(await send({ reader: id.ada, kind: 'nudge', from: id.bo })).toEqual({ sent: 1 });
    expect(await tokensOf('ada')).toEqual([phone(1)]);
  });

  it('opens a screen the app has for every kind', () => {
    const screens = [
      ...readFileSync(resolve(process.cwd(), 'vendor/cread/src/navigation/screens.ts'), 'utf8').matchAll(/^ {2}(\w+): \{ number:/gm),
    ].map((m) => m[1]);
    expect(screens).toHaveLength(52);
    for (const kind of Object.keys(SETTING_OF) as PushKind[]) {
      const note = notificationOf({
        kind,
        from: 'Bo',
        title: 'Dracula',
        data: { swapId: 's', requestId: 'r', bookId: 'b', readAlongId: 'ra' },
      });
      expect(screens).toContain(note.data.screen);
      expect(note.body.length).toBeGreaterThan(0);
      for (const v of Object.values(note.data.params)) expect(v).not.toBe('');
    }
  });
});

describe('Receipts (Requirement 29.3)', () => {
  it('reads receipts 15 minutes on, removes tokens gone from phones, and keeps tickets not ready for a day', async () => {
    await register('ada', phone(1));
    await register('ada', phone(2));
    await send({ reader: id.ada, kind: 'nudge', from: id.bo });
    const [first, second] = (await test.db.select().from(pushTickets)).sort((a, b) => a.id.localeCompare(b.id));
    expect(await readPushReceipts({ db: test.db, push }, DEMO_NOW + RECEIPT_AFTER_MS - 1)).toBe(0);
    push.ready.set(first?.id ?? '', { status: 'error', error: NOT_REGISTERED });
    expect(await readPushReceipts({ db: test.db, push }, DEMO_NOW + RECEIPT_AFTER_MS)).toBe(1);
    expect(await tokensOf('ada')).toEqual([second?.token]);
    expect((await test.db.select().from(pushTickets)).map((r) => r.id)).toEqual([second?.id]);
    // a ticket whose receipt never comes is given up after a day
    expect(await readPushReceipts({ db: test.db, push }, DEMO_NOW + RECEIPT_AFTER_MS)).toBe(0);
    expect(await readPushReceipts({ db: test.db, push }, DEMO_NOW + 25 * 3_600_000)).toBe(1);
    expect(await test.db.select().from(pushTickets)).toEqual([]);
    expect(await tokensOf('ada')).toEqual([second?.token]);
  });
});

describe('Expo client (Requirement 29.3)', () => {
  it('posts messages and ticket ids to Expo, and maps its tickets and receipts', async () => {
    const calls: { url: string; body: unknown; auth: string | null }[] = [];
    const answers: unknown[] = [
      {
        data: [
          { status: 'ok', id: 't1' },
          { status: 'error', message: 'x', details: { error: NOT_REGISTERED } },
        ],
      },
      { data: { t1: { status: 'ok' }, t2: { status: 'error', details: { error: 'MessageRateExceeded' } } } },
    ];
    const fake = (async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)), auth: new Headers(init.headers).get('authorization') });
      return new Response(JSON.stringify(answers.shift()), { status: 200 });
    }) as typeof fetch;
    const expo = expoPushService('secret', fake);
    const message = { to: phone(1), title: 'T', body: 'B', data: { screen: 'inbox', params: {} }, channelId: 'default' };
    expect(await expo.send([message, { ...message, to: phone(2) }])).toEqual([
      { status: 'ok', id: 't1' },
      { status: 'error', error: NOT_REGISTERED },
    ]);
    expect(await expo.receipts(['t1', 't2'])).toEqual({ t1: { status: 'ok' }, t2: { status: 'error', error: 'MessageRateExceeded' } });
    expect(calls.map((c) => c.url)).toEqual(['https://exp.host/--/api/v2/push/send', 'https://exp.host/--/api/v2/push/getReceipts']);
    expect(calls[0]?.body).toEqual([
      { ...message, sound: 'default' },
      { ...message, to: phone(2), sound: 'default' },
    ]);
    expect(calls[1]?.body).toEqual({ ids: ['t1', 't2'] });
    expect(calls[0]?.auth).toBe('Bearer secret');
    // a failing call throws, so the job retries
    const down = expoPushService(undefined, (async () => new Response('', { status: 503 })) as typeof fetch);
    await expect(down.send([message])).rejects.toThrow('503');
  });
});
