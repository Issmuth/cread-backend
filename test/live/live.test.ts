import type { AddressInfo } from 'node:net';

import { serve, type ServerType } from '@hono/node-server';
import { createNodeWebSocket } from '@hono/node-ws';
import type { ReaderId } from '@core/domain';
import fc from 'fast-check';
import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';

import { redisRateLimiter } from '../../src/api/rateLimit';
import { createLogger } from '../../src/config/logger';
import { readers } from '../../src/db/schema';
import { createLiveHub, type LiveHub, type LiveMessage } from '../../src/live/hub';
import { mountLive, UNAUTHORISED } from '../../src/live/routes';
import { mountRpc, type Authenticator } from '../../src/rpc/dispatch';
import { RepoError } from '../../src/rpc/errors';
import { pinnedClock } from '../../src/services/clock';
import type { ServiceContext } from '../../src/services/context';
import { DEMO_NOW } from '../support/context';
import { openTestDb, truncateAll, type TestDb } from '../support/db';
import { testRedis } from '../support/redis';

// a fixed set of in-memory Redis connections for the file: each mock instance adds listeners to a shared emitter
const publisher = testRedis();
const hubs: LiveHub[] = [0, 1, 2].map(() => createLiveHub(publisher, testRedis()));
const [hub] = hubs as [LiveHub, ...LiveHub[]];
const clock = pinnedClock(DEMO_NOW);

const TOKENS: Record<string, string> = { 'tok-ada': 'ada', 'tok-bo': 'bo' };
const authenticate: Authenticator = async (token) => {
  const reader = TOKENS[token];
  return reader === undefined ? null : { reader: reader as ReaderId, timeZone: 'Africa/Addis_Ababa' };
};

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Collects what a connection is sent. */
function inbox() {
  const got: LiveMessage[] = [];
  return { got, send: (m: LiveMessage) => void got.push(m), areas: () => got.filter((m) => 'areas' in m) };
}

describe('Live hub (Requirements 28.2, 28.3)', () => {
  it('fans an event out to every connection of the addressed readers, on any instance, and to no one else', async () => {
    const [h0, h1] = hubs as [LiveHub, LiveHub];
    const adaPhone = inbox();
    const adaTablet = inbox();
    const bo = inbox();
    const offs = [await h0.connect('ada', adaPhone.send), await h1.connect('ada', adaTablet.send), await h1.connect('bo', bo.send)];
    expect(h0.connected()).toBe(1);
    expect(h1.connected()).toBe(2);
    await h0.publish(['ada', 'ada'], ['feed', 'inbox', 'feed']);
    await vi.waitFor(() => expect(adaTablet.got).toHaveLength(1));
    await pause(10);
    expect(adaPhone.got).toEqual([{ areas: ['feed', 'inbox'] }]);
    expect(adaTablet.got).toEqual([{ areas: ['feed', 'inbox'] }]);
    expect(bo.got).toEqual([]);
    for (const off of offs) await off();
    expect(h0.connected() + h1.connected()).toBe(0);
  });

  it('publishes nothing without areas, stops sending once disconnected, and disconnects once', async () => {
    const ada = inbox();
    const off = await hub.connect('ada', ada.send);
    await hub.publish(['ada'], []);
    await off();
    await off();
    await hub.publish(['ada'], ['feed']);
    await pause(10);
    expect(ada.got).toEqual([]);
    expect(hub.connected()).toBe(0);
  });

  it('keeps the channel while another phone of the reader is still connected', async () => {
    const first = inbox();
    const second = inbox();
    const offFirst = await hub.connect('ada', first.send);
    const offSecond = await hub.connect('ada', second.send);
    await offFirst();
    await hub.publish(['ada'], ['shelf']);
    await vi.waitFor(() => expect(second.got).toEqual([{ areas: ['shelf'] }]));
    expect(first.got).toEqual([]);
    await offSecond();
  });

  it('ignores a malformed message on a reader channel', async () => {
    const ada = inbox();
    const off = await hub.connect('ada', ada.send);
    await publisher.publish('live:ada', 'not json');
    await hub.publish(['ada'], ['feed']);
    await vi.waitFor(() => expect(ada.got).toEqual([{ areas: ['feed'] }]));
    await off();
  });
});

describe('/live over server-sent events (Requirements 28.1, 28.4)', () => {
  const app = new Hono();
  mountLive(app, { hub, authenticate, clock, heartbeatMs: 20 });

  it('refuses a request without a valid Session_Token', async () => {
    expect((await app.request('/live')).status).toBe(401);
    expect((await app.request('/live', { headers: { authorization: 'Bearer nope' } })).status).toBe(401);
  });

  it('streams heartbeats and Invalidation_Events, and lets go of the reader when the phone hangs up', async () => {
    const abort = new AbortController();
    const res = await app.request('/live', { headers: { authorization: 'Bearer tok-ada' }, signal: abort.signal });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const reader = res.body?.getReader();
    if (reader === undefined) throw new Error('no body');
    const decoder = new TextDecoder();
    let text = '';
    const until = async (want: string) => {
      while (!text.includes(want)) {
        const { value, done } = await reader.read();
        if (done) throw new Error(`stream ended before ${want}`);
        text += decoder.decode(value);
      }
    };
    await until('event: heartbeat');
    expect(text).toContain(`data: {"heartbeat":${DEMO_NOW}}`);
    await vi.waitFor(() => expect(hub.connected()).toBe(1));
    await hub.publish(['ada'], ['race']);
    await until('event: invalidate');
    expect(text).toContain('data: {"areas":["race"]}');
    // the 20 ms heartbeat repeats
    await until(`{"heartbeat":${DEMO_NOW}}\n\nevent: heartbeat`);
    abort.abort();
    await reader.cancel().catch(() => undefined);
    await vi.waitFor(() => expect(hub.connected()).toBe(0));
  });
});

describe('/live over WebSocket (Requirements 28.1, 28.4)', () => {
  let server: ServerType;
  let url: string;

  beforeAll(async () => {
    const app = new Hono();
    const { upgradeWebSocket, injectWebSocket } = createNodeWebSocket({ app });
    mountLive(app, { hub, authenticate, clock, upgradeWebSocket, authWindowMs: 100 });
    await new Promise<void>((resolve) => {
      server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, () => resolve());
      injectWebSocket(server);
    });
    url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/live`;
  });
  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  /** Opens a socket and records its messages and how it closed. */
  function open(headers: Record<string, string> = {}) {
    const ws = new WebSocket(url, { headers });
    const got: LiveMessage[] = [];
    const closed = new Promise<number>((resolve) => ws.on('close', (code) => resolve(code)));
    ws.on('message', (data) => got.push(JSON.parse(String(data)) as LiveMessage));
    const opened = new Promise<void>((resolve, reject) => {
      ws.on('open', () => resolve());
      ws.on('error', reject);
    });
    return { ws, got, closed, opened };
  }

  it('authenticates by header, sends a heartbeat, then the reader’s events', async () => {
    const s = open({ authorization: 'Bearer tok-ada' });
    await s.opened;
    await vi.waitFor(() => expect(s.got).toEqual([{ heartbeat: DEMO_NOW }]));
    await hub.publish(['ada', 'bo'], ['inbox']);
    await vi.waitFor(() => expect(s.got).toContainEqual({ areas: ['inbox'] }));
    s.ws.close();
    await s.closed;
    await vi.waitFor(() => expect(hub.connected()).toBe(0));
  });

  it('authenticates by a first {token} message when the client cannot set headers', async () => {
    const s = open();
    await s.opened;
    s.ws.send(JSON.stringify({ token: 'tok-bo' }));
    await vi.waitFor(() => expect(s.got).toEqual([{ heartbeat: DEMO_NOW }]));
    await hub.publish(['bo'], ['chat']);
    await vi.waitFor(() => expect(s.got).toContainEqual({ areas: ['chat'] }));
    s.ws.close();
    await s.closed;
    await vi.waitFor(() => expect(hub.connected()).toBe(0));
  });

  it('closes with 4401 for a bad token message, or none within the window', async () => {
    const bad = open();
    await bad.opened;
    bad.ws.send(JSON.stringify({ token: 'nope' }));
    expect(await bad.closed).toBe(UNAUTHORISED);
    const garbled = open();
    await garbled.opened;
    garbled.ws.send('{');
    expect(await garbled.closed).toBe(UNAUTHORISED);
    const silent = open();
    await silent.opened;
    expect(await silent.closed).toBe(UNAUTHORISED);
    expect(hub.connected()).toBe(0);
  });

  it('refuses the upgrade for a header token that does not hold', async () => {
    const ws = new WebSocket(url, { headers: { authorization: 'Bearer nope' } });
    ws.on('error', () => undefined);
    const status = await new Promise<number>((resolve) =>
      ws.on('unexpected-response', (req, res) => {
        resolve(res.statusCode ?? 0);
        req.destroy();
      }),
    );
    expect(status).toBe(401);
  });
});

describe('Property 13: Events reach the right readers (Requirements 28.2, 28.3)', () => {
  let test: TestDb;
  const READERS = ['r0', 'r1', 'r2', 'r3', 'r4'];
  // what the next call's service does: the readers it addresses, and whether it then fails
  let plan: { to: string[]; fail: boolean } = { to: [], fail: false };
  const services = {
    streak: ((ctx: ServiceContext) => ({
      getStreak: async () => {
        ctx.events.invalidate(plan.to as ReaderId[], ['streak']);
        if (plan.fail) throw new RepoError('conflict', 'no');
        return 'done';
      },
    })) as never,
  };
  // one Cread_API instance per hub, each publishing through its own hub
  const apps = hubs.map((instanceHub) => {
    const app = new Hono();
    mountRpc(app, {
      get db() {
        return test.db;
      },
      clock,
      log: createLogger({ LOG_LEVEL: 'fatal', ROLE: 'api', ENVIRONMENT: 'development' }),
      authenticate: async () => ({ reader: 'r0' as ReaderId, timeZone: 'Africa/Addis_Ababa' }),
      limiter: redisRateLimiter(testRedis()),
      services,
      events: instanceHub,
      jobs: { enqueue: async () => undefined },
      allowedCores: ['abc1234'],
    });
    return app;
  });

  beforeAll(async () => {
    test = await openTestDb();
    await truncateAll(test);
    await test.db.insert(readers).values({
      id: 'r0',
      name: 'Corvid',
      nameLower: 'corvid',
      readerNo: 1,
      memberSince: '2027-03-30',
      admitted: '2027-03-30',
      face: { kind: 'colour', colour: 'coal' },
      avatar: { kind: 'self' },
      timeZone: 'Africa/Addis_Ababa',
      createdAt: DEMO_NOW,
    });
  });
  afterAll(async () => {
    await test.close();
  });

  it('delivers each committed event exactly once to every connection of its readers, and nothing for a rollback', async () => {
    const reader = fc.constantFrom(...READERS);
    const instance = fc.integer({ min: 0, max: hubs.length - 1 });
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.record({ reader, instance }), { maxLength: 8 }),
        fc.array(fc.record({ to: fc.uniqueArray(reader, { minLength: 1 }), fail: fc.boolean(), instance }), { minLength: 1, maxLength: 5 }),
        async (connections, calls) => {
          const phones = await Promise.all(
            connections.map(async (c) => {
              const box = inbox();
              return { ...c, box, off: await (hubs[c.instance] as LiveHub).connect(c.reader, box.send) };
            }),
          );
          for (const [n, call] of calls.entries()) {
            plan = { to: call.to, fail: call.fail };
            const res = await (apps[call.instance] as Hono).request('/rpc/streak/getStreak', {
              method: 'POST',
              headers: { 'content-type': 'application/json', authorization: 'Bearer t', 'x-cread-core': 'abc1234def' },
              body: JSON.stringify({ args: [] }),
            });
            expect(res.status).toBe(call.fail ? 409 : 200);
            // what each phone should have by now: the committed calls so far that address its reader
            const want = (r: string) =>
              calls
                .slice(0, n + 1)
                .filter((c) => !c.fail && c.to.includes(r))
                .map(() => ({ areas: ['streak'] }));
            await vi.waitFor(() => {
              for (const p of phones) expect(p.box.areas()).toEqual(want(p.reader));
            });
          }
          // nothing more arrives late
          await pause(5);
          for (const p of phones)
            expect(p.box.areas()).toEqual(calls.filter((c) => !c.fail && c.to.includes(p.reader)).map(() => ({ areas: ['streak'] })));
          for (const p of phones) await p.off();
          expect(hubs.reduce((n, h) => n + h.connected(), 0)).toBe(0);
        },
      ),
    );
  }, 120_000);
});
