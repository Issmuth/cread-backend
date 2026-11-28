/**
 * The smoke load test (Requirements 32.1, 38.4; decision I75): a realistic mix of RPC calls at a fixed
 * rate (200 a second by default) against Staging, spread over the load-test readers, compared with the
 * budget: 95 % of calls within 150 ms and 99 % within 400 ms, measured at the server (`Server-Timing`).
 *
 *   npm run seed:demo -- --reset --load-readers=50     # once, on Staging
 *   npm run loadtest -- --url=https://api.staging.example.com --seconds=60   (tools/loadtest/main.ts)
 *
 * Exits 1 when the budget is missed or more than 1 % of calls fail.
 */
import { LOAD_PASSWORD, loadEmail } from '../../src/seed/loadDemo';

export const BUDGET = { p95: 150, p99: 400 } as const;

/** The calls a reading session makes, by weight; `turn` stands for a page turn in the reader's book. */
export const MIX: readonly { readonly call: string; readonly weight: number }[] = [
  { call: 'reading.todaySummary', weight: 15 },
  { call: 'inbox.unreadCount', weight: 15 },
  { call: 'turn', weight: 15 },
  { call: 'shelf.getLibrary', weight: 10 },
  { call: 'streak.getStreak', weight: 10 },
  { call: 'feed.list', weight: 10 },
  { call: 'race.list', weight: 8 },
  { call: 'quest.getBoard', weight: 7 },
  { call: 'league.getStanding', weight: 5 },
  { call: 'reading.getState', weight: 5 },
];

export const BOOK = 'crime';

export interface Sample {
  readonly call: string;
  readonly ok: boolean;
  /** The HTTP status, or 0 when the call never got an answer. */
  readonly status: number;
  /** The API's own time (`Server-Timing`), or the round trip when the header is missing. */
  readonly serverMs: number;
  readonly roundTripMs: number;
}

export interface Summary {
  readonly calls: number;
  readonly failed: number;
  readonly p50: number;
  readonly p95: number;
  readonly p99: number;
  readonly roundTripP95: number;
  readonly byCall: Readonly<Record<string, { calls: number; p95: number }>>;
  /** Failed calls by call and status, to say what went wrong. */
  readonly failures: Readonly<Record<string, number>>;
  readonly withinBudget: boolean;
}

/** The nearest-rank percentile of sorted values. */
export function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))] ?? 0;
}

export function summarise(samples: readonly Sample[]): Summary {
  const server = samples.map((s) => s.serverMs).sort((a, b) => a - b);
  const trips = samples.map((s) => s.roundTripMs).sort((a, b) => a - b);
  const byCall: Record<string, { calls: number; p95: number }> = {};
  for (const call of new Set(samples.map((s) => s.call))) {
    const own = samples
      .filter((s) => s.call === call)
      .map((s) => s.serverMs)
      .sort((a, b) => a - b);
    byCall[call] = { calls: own.length, p95: percentile(own, 95) };
  }
  const failed = samples.filter((s) => !s.ok).length;
  const failures: Record<string, number> = {};
  for (const s of samples) if (!s.ok) failures[`${s.call} ${s.status}`] = (failures[`${s.call} ${s.status}`] ?? 0) + 1;
  const p95 = percentile(server, 95);
  const p99 = percentile(server, 99);
  return {
    calls: samples.length,
    failed,
    p50: percentile(server, 50),
    p95,
    p99,
    roundTripP95: percentile(trips, 95),
    byCall,
    failures,
    withinBudget: p95 <= BUDGET.p95 && p99 <= BUDGET.p99 && failed <= samples.length * 0.01,
  };
}

/** The call at a point of the weighted mix, for `r` in [0, 1). */
export function pick(r: number): string {
  const total = MIX.reduce((n, m) => n + m.weight, 0);
  let at = r * total;
  for (const m of MIX) {
    if (at < m.weight) return m.call;
    at -= m.weight;
  }
  return MIX[MIX.length - 1]?.call ?? 'inbox.unreadCount';
}

export interface RunOptions {
  readonly url: string;
  readonly tokens: readonly string[];
  readonly rps: number;
  readonly seconds: number;
  readonly core: string;
  readonly fetch?: typeof fetch;
  readonly clock?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly random?: () => number;
}

const serverTime = (res: Response): number | null => {
  const m = /app;dur=([\d.]+)/.exec(res.headers.get('server-timing') ?? '');
  return m === null ? null : Number(m[1]);
};

/** Fires the mix at a steady rate, not waiting for answers (an open load), and gathers every answer. */
export async function runLoad(options: RunOptions): Promise<Sample[]> {
  const fetchImpl = options.fetch ?? fetch;
  const clock = options.clock ?? (() => performance.now());
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const random = options.random ?? Math.random;
  const pages = new Map<string, number>();
  const samples: Sample[] = [];
  const pending: Promise<void>[] = [];
  const total = Math.round(options.rps * options.seconds);
  const start = clock();
  for (let i = 0; i < total; i++) {
    const due = start + (i * 1000) / options.rps;
    const wait = due - clock();
    if (wait > 0) await sleep(wait);
    const token = options.tokens[i % options.tokens.length] ?? '';
    const call = pick(random());
    let path = call;
    let args: unknown[] = [];
    if (call === 'turn') {
      const page = (pages.get(token) ?? 1) + 1;
      pages.set(token, page);
      path = 'reading.recordPageTurn';
      args = [BOOK, Math.min(page, 400)];
    } else if (call === 'reading.getState') args = [BOOK];
    else if (call === 'shelf.getLibrary') args = ['day'];
    const [repo, method] = path.split('.');
    const sent = clock();
    pending.push(
      fetchImpl(`${options.url}/rpc/${repo}/${method}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${token}`,
          'x-cread-core': options.core,
          'x-time-zone': 'Africa/Addis_Ababa',
        },
        body: JSON.stringify({ args }),
      })
        .then(async (res) => {
          await res.arrayBuffer();
          const trip = clock() - sent;
          samples.push({ call: path, ok: res.ok, status: res.status, serverMs: serverTime(res) ?? trip, roundTripMs: trip });
        })
        .catch(() => void samples.push({ call: path, ok: false, status: 0, serverMs: 0, roundTripMs: clock() - sent })),
    );
  }
  await Promise.all(pending);
  return samples;
}

/** Signs the load-test readers in and puts the test's book on their reading shelf. */
export async function signIn(url: string, readers: number, core: string, fetchImpl: typeof fetch = fetch): Promise<string[]> {
  const tokens: string[] = [];
  for (let n = 1; n <= readers; n++) {
    const headers = { 'content-type': 'application/json', 'x-cread-core': core, 'x-time-zone': 'Africa/Addis_Ababa' };
    const res = await fetchImpl(`${url}/rpc/auth/logIn`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ args: [loadEmail(n), LOAD_PASSWORD] }),
    });
    const token = res.headers.get('set-auth-token');
    if (!res.ok || token === null) throw new Error(`load reader ${n} could not sign in (${res.status}); run seed:demo with --load-readers`);
    await fetchImpl(`${url}/rpc/shelf/addToReading`, {
      method: 'POST',
      headers: { ...headers, authorization: `Bearer ${token}` },
      body: JSON.stringify({ args: [BOOK] }),
    });
    tokens.push(token);
  }
  return tokens;
}
