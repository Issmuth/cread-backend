import { describe, expect, it } from 'vitest';

import { BUDGET, MIX, percentile, pick, runLoad, summarise, type Sample } from '../../tools/loadtest/smoke';

describe('Smoke load test (Requirements 32.1, 38.4)', () => {
  it('takes nearest-rank percentiles and judges the budget at the server', () => {
    const sorted = Array.from({ length: 100 }, (_, i) => i + 1);
    expect([percentile(sorted, 50), percentile(sorted, 95), percentile(sorted, 99)]).toEqual([50, 95, 99]);
    const fast: Sample[] = sorted.map((ms) => ({ call: 'inbox.unreadCount', ok: true, status: 200, serverMs: ms, roundTripMs: ms + 80 }));
    expect(summarise(fast)).toMatchObject({ p95: 95, p99: 99, roundTripP95: 175, withinBudget: true });
    const slow = fast.map((s, i) => (i >= 98 ? { ...s, serverMs: BUDGET.p99 + 1 } : s));
    expect(summarise(slow).withinBudget).toBe(false);
    const failing = fast.map((s, i) => (i < 2 ? { ...s, ok: false, status: 503 } : s));
    expect(summarise(failing)).toMatchObject({ failed: 2, failures: { 'inbox.unreadCount 503': 2 }, withinBudget: false });
  });

  it('draws every call of the mix by its weight', () => {
    const seen = new Set(Array.from({ length: 1000 }, (_, i) => pick(i / 1000)));
    expect([...seen].sort()).toEqual(MIX.map((m) => m.call).sort());
  });

  it('fires the calls at the rate, round the readers, with page turns that move on', async () => {
    let t = 0;
    const sent: { url: string; token: string; body: string }[] = [];
    const fake = (async (url: string, init: RequestInit) => {
      sent.push({ url, token: new Headers(init.headers).get('authorization') ?? '', body: String(init.body) });
      t += 5;
      return new Response('{"ok":true}', { headers: { 'server-timing': 'app;dur=12.5' } });
    }) as typeof fetch;
    const samples = await runLoad({
      url: 'https://api.test',
      tokens: ['a', 'b'],
      rps: 10,
      seconds: 1,
      core: 'c0re',
      fetch: fake,
      clock: () => t,
      sleep: async (ms) => void (t += ms),
      random: () => 0.35,
    });
    expect(samples).toHaveLength(10);
    expect(samples.every((s) => s.serverMs === 12.5)).toBe(true);
    expect(new Set(sent.map((s) => s.token))).toEqual(new Set(['Bearer a', 'Bearer b']));
    expect(sent[0]?.url).toBe('https://api.test/rpc/reading/recordPageTurn');
    const pagesOfA = sent.filter((s) => s.token === 'Bearer a').map((s) => (JSON.parse(s.body) as { args: [string, number] }).args[1]);
    expect(pagesOfA).toEqual([2, 3, 4, 5, 6]);
  });
});
