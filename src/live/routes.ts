/**
 * `GET /live` (Requirements 28.1, 28.4; design component 7; decision I65): a WebSocket when the request
 * asks to upgrade and the Host allows it, and server-sent events otherwise, both sending
 * `{ areas }` Invalidation_Events and a heartbeat every 25 seconds.
 *
 * The phone authenticates with its Session_Token: in the `Authorization` header (both transports), or for
 * a WebSocket whose client cannot set headers, as the first message `{ "token": "..." }` within 10 seconds.
 * A WebSocket refused for its token closes with code 4401; an SSE request without a valid token is a 401.
 */
import type { Context, Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import type { UpgradeWebSocket, WSContext } from 'hono/ws';

import type { Authenticator } from '../rpc/dispatch';
import { errorBody } from '../rpc/errors';
import type { ServerClock } from '../services/clock';
import type { LiveHub, LiveMessage } from './hub';

export const HEARTBEAT_MS = 25_000;
export const AUTH_WINDOW_MS = 10_000;
/** The close code of a WebSocket whose token is missing or no longer valid. */
export const UNAUTHORISED = 4401;

export interface LiveDeps {
  readonly hub: LiveHub;
  readonly authenticate: Authenticator;
  readonly clock: ServerClock;
  /** From `@hono/node-ws`; without it, `/live` serves only server-sent events. */
  readonly upgradeWebSocket?: UpgradeWebSocket;
  readonly heartbeatMs?: number;
  readonly authWindowMs?: number;
}

const bearer = (c: Context): string | undefined => /^Bearer (.+)$/i.exec(c.req.header('authorization') ?? '')?.[1];

export function mountLive(app: Hono, deps: LiveDeps): void {
  const heartbeatMs = deps.heartbeatMs ?? HEARTBEAT_MS;
  const authWindowMs = deps.authWindowMs ?? AUTH_WINDOW_MS;
  const readerOf = async (token: string | undefined): Promise<string | null> =>
    token === undefined ? null : ((await deps.authenticate(token))?.reader ?? null);

  const upgrade = deps.upgradeWebSocket;
  if (upgrade !== undefined) {
    app.get(
      '/live',
      async (c, next) => {
        if (c.req.header('upgrade')?.toLowerCase() !== 'websocket') return next();
        // a token in the header that does not hold is refused before the upgrade
        const token = bearer(c);
        if (token !== undefined && (await readerOf(token)) === null) return c.json(errorBody('invalid_input', 'Sign in again'), 401);
        return next();
      },
      async (c, next) => {
        if (c.req.header('upgrade')?.toLowerCase() !== 'websocket') return next();
        const fromHeader = await readerOf(bearer(c));
        return upgrade(() => {
          let reader = fromHeader;
          let disconnect: (() => Promise<void>) | undefined;
          let beat: ReturnType<typeof setInterval> | undefined;
          let window: ReturnType<typeof setTimeout> | undefined;
          let closed = false;
          const start = async (ws: WSContext, who: string) => {
            const send = (message: LiveMessage) => {
              if (ws.readyState === 1) ws.send(JSON.stringify(message));
            };
            disconnect = await deps.hub.connect(who, send);
            if (closed) return void (await disconnect());
            beat = setInterval(() => send({ heartbeat: deps.clock.now() }), heartbeatMs);
            send({ heartbeat: deps.clock.now() });
          };
          return {
            onOpen(_event, ws) {
              if (reader !== null) void start(ws, reader);
              else window = setTimeout(() => ws.close(UNAUTHORISED, 'Sign in again'), authWindowMs);
            },
            async onMessage(event, ws) {
              if (reader !== null) return;
              let token: unknown;
              try {
                token = (JSON.parse(String(event.data)) as { token?: unknown }).token;
              } catch {
                token = undefined;
              }
              const who = typeof token === 'string' ? await readerOf(token) : null;
              if (who === null) return ws.close(UNAUTHORISED, 'Sign in again');
              clearTimeout(window);
              reader = who;
              await start(ws, who);
            },
            onClose() {
              closed = true;
              clearTimeout(window);
              clearInterval(beat);
              void disconnect?.();
            },
          };
        })(c, next);
      },
    );
  }

  app.get('/live', async (c) => {
    const reader = await readerOf(bearer(c));
    if (reader === null) return c.json(errorBody('invalid_input', 'Sign in again'), 401);
    return streamSSE(c, async (stream) => {
      const write = (message: LiveMessage) =>
        void stream
          .writeSSE(
            'areas' in message
              ? { event: 'invalidate', data: JSON.stringify(message) }
              : { event: 'heartbeat', data: JSON.stringify(message) },
          )
          .catch(() => undefined);
      const disconnect = await deps.hub.connect(reader, write);
      write({ heartbeat: deps.clock.now() });
      const beat = setInterval(() => write({ heartbeat: deps.clock.now() }), heartbeatMs);
      await new Promise<void>((resolve) => stream.onAbort(resolve));
      clearInterval(beat);
      await disconnect();
    });
  });
}
