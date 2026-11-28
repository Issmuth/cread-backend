import { describe, expect, it } from 'vitest';

import { createApp, HSTS } from '../../src/api/app';
import { framesOf, noReporter, parseDsn, sentryReporter } from '../../src/ops/errorReporter';

const version = { service: '0.1.0', core: 'abc1234' };

describe('Error tracking (Requirement 33.3, decision I73)', () => {
  it('reads a DSN into its envelope endpoint and key, and refuses one that is not', () => {
    expect(parseDsn('https://pub123@o1.ingest.example.io/4567')).toEqual({
      key: 'pub123',
      endpoint: 'https://o1.ingest.example.io/api/4567/envelope/',
    });
    expect(parseDsn('not a dsn')).toBeNull();
    expect(parseDsn('https://o1.ingest.example.io/4567')).toBeNull();
    expect(sentryReporter('nope', { environment: 'test', release: 'r', now: () => 0 })).toBe(noReporter);
  });

  it('sends the error, its frames and tags, and nothing that fails a request', async () => {
    const sent: { url: string; headers: Record<string, string>; body: string }[] = [];
    let failures = 0;
    const fetchImpl = (async (url: string, init: RequestInit) => {
      sent.push({ url, headers: init.headers as Record<string, string>, body: String(init.body) });
      return new Response('', { status: sent.length === 1 ? 200 : 500 });
    }) as typeof fetch;
    const reporter = sentryReporter('https://pub123@o1.ingest.example.io/4567', {
      environment: 'staging',
      release: '0.1.0+abc1234',
      now: () => 1_800_000_000_000,
      fetch: fetchImpl,
      onFailure: () => void (failures += 1),
    });
    reporter.report(new TypeError('boom'), { route: 'shelf.getLibrary' });
    reporter.report('a string');
    await new Promise((r) => setTimeout(r, 10));
    expect(sent[0]?.url).toBe('https://o1.ingest.example.io/api/4567/envelope/');
    expect(sent[0]?.headers['x-sentry-auth']).toContain('sentry_key=pub123');
    const [, item, eventLine] = (sent[0]?.body ?? '').split('\n');
    expect(JSON.parse(item ?? '{}')).toEqual({ type: 'event' });
    const event = JSON.parse(eventLine ?? '{}') as Record<string, unknown>;
    expect(event).toMatchObject({ environment: 'staging', release: '0.1.0+abc1234', level: 'error', tags: { route: 'shelf.getLibrary' } });
    expect(event.exception).toMatchObject({ values: [{ type: 'TypeError', value: 'boom' }] });
    expect(failures).toBe(1);
  });

  it('turns V8 stack lines into frames, oldest call first', () => {
    const frames = framesOf('Error: x\n    at inner (/app/a.js:3:5)\n    at /app/b.js:10:2\n    not a frame');
    expect(frames).toEqual([
      { function: '?', filename: '/app/b.js', lineno: 10, colno: 2 },
      { function: 'inner', filename: '/app/a.js', lineno: 3, colno: 5 },
    ]);
  });
});

describe('HTTPS only (Requirement 39.1, decision I73)', () => {
  const app = createApp({ probes: {}, version, httpsOnly: true });
  const plain = { 'x-forwarded-proto': 'http' };

  it('answers over HTTPS with HSTS', async () => {
    const res = await app.request('https://api.example/version', { headers: { 'x-forwarded-proto': 'https' } });
    expect(res.status).toBe(200);
    expect(res.headers.get('strict-transport-security')).toBe(HSTS);
  });

  it('sends a plain-HTTP read to HTTPS, refuses a plain-HTTP change, and keeps the probes open', async () => {
    const read = await app.request('http://api.example/version?x=1', { headers: plain });
    expect(read.status).toBe(308);
    expect(read.headers.get('location')).toBe('https://api.example/version?x=1');
    expect((await app.request('http://api.example/rpc/shelf/getLibrary', { method: 'POST', headers: plain })).status).toBe(403);
    expect((await app.request('http://api.example/healthz', { headers: plain })).status).toBe(200);
  });

  it('tells the time spent in the API in Server-Timing', async () => {
    const res = await createApp({ probes: {}, version }).request('http://localhost/version');
    expect(res.headers.get('server-timing')).toMatch(/^app;dur=\d+\.\d$/);
  });

  it('leaves development alone', async () => {
    const dev = createApp({ probes: {}, version });
    const res = await dev.request('http://localhost/version', { headers: plain });
    expect(res.status).toBe(200);
    expect(res.headers.get('strict-transport-security')).toBeNull();
  });

  it('hands an unexpected error to the reporter and answers 500 unavailable', async () => {
    const seen: string[] = [];
    const failing = createApp({ probes: {}, version, onError: (_e, path) => void seen.push(path) });
    failing.get('/boom', () => {
      throw new Error('boom');
    });
    const res = await failing.request('http://localhost/boom');
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    expect(seen).toEqual(['/boom']);
  });
});
