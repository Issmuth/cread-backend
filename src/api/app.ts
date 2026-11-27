/**
 * The Cread_API's Hono app. Later tasks mount the RPC_Routes, the Auth_Service and the Live_Channel
 * here; this one serves the Health_Endpoints (Requirement 33.2) and the version (Requirement 2.4).
 *
 * - `GET /healthz`: the process is up. Never touches a dependency, so a slow database cannot get a
 *   healthy instance restarted.
 * - `GET /readyz`: every dependency answers within its timeout; otherwise `503` with the failing ones.
 * - `GET /version`: the service version and the Shared_Core commit it was built against.
 */
import { Hono } from 'hono';

/** A dependency check: resolves when the dependency answers, rejects or hangs when it does not. */
export type Probe = () => Promise<unknown>;

export interface AppDeps {
  readonly probes: Readonly<Record<string, Probe>>;
  readonly version: { readonly service: string; readonly core: string };
  /** How long a probe may take before it counts as down. */
  readonly probeTimeoutMs?: number;
}

const DEFAULT_PROBE_TIMEOUT_MS = 1_000;

async function check(probe: Probe, timeoutMs: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs);
  });
  try {
    return await Promise.race([probe().then(() => true), timeout]);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export function createApp(deps: AppDeps): Hono {
  const app = new Hono();
  const timeoutMs = deps.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;

  app.get('/healthz', (c) => c.json({ ok: true }));

  app.get('/readyz', async (c) => {
    const names = Object.keys(deps.probes);
    const results = await Promise.all(
      names.map(async (name) => [name, await check(deps.probes[name] ?? (() => Promise.reject()), timeoutMs)] as const),
    );
    const down = results.filter(([, up]) => !up).map(([name]) => name);
    return c.json({ ok: down.length === 0, down }, down.length === 0 ? 200 : 503);
  });

  app.get('/version', (c) => c.json(deps.version));

  return app;
}
