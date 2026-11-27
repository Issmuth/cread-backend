import { describe, expect, it } from 'vitest';

import { createApp, type Probe } from '../src/api/app';

const VERSION = { service: '0.1.0', core: 'a'.repeat(40) };
const up: Probe = () => Promise.resolve();
const down: Probe = () => Promise.reject(new Error('refused'));
const hangs: Probe = () => new Promise(() => undefined);

describe('Health_Endpoints (Requirement 33.2)', () => {
  it('/healthz answers without touching a dependency', async () => {
    const app = createApp({ probes: { database: hangs }, version: VERSION });
    const res = await app.request('/healthz');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it('/readyz is 200 when every dependency answers', async () => {
    const res = await createApp({ probes: { database: up, redis: up }, version: VERSION }).request('/readyz');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, down: [] });
  });

  it('/readyz is 503 naming the dependencies that fail or hang past the timeout', async () => {
    const app = createApp({ probes: { database: down, redis: hangs, cache: up }, version: VERSION, probeTimeoutMs: 50 });
    const res = await app.request('/readyz');
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ ok: false, down: ['database', 'redis'] });
  });
});

describe('/version (Requirement 2.4)', () => {
  it('reports the service version and the Shared_Core commit', async () => {
    const res = await createApp({ probes: {}, version: VERSION }).request('/version');
    expect(await res.json()).toEqual(VERSION);
  });
});
