/**
 * `POST /rpc/push/register` and `POST /rpc/push/unregister` (Requirement 29.1; decision I67): the phone's
 * Push_Token, in the RPC_Routes' envelope, beside the contract like the uploads extensions. The
 * Client_Adapter calls them once the reader allows notifications, and on log-out (task 16.4).
 */
import type { ReaderId } from '@core/domain';
import type { Hono } from 'hono';

import type { Db } from '../db/client';
import { registerPushToken, unregisterPushToken } from '../push/send';
import type { Authenticator } from '../rpc/dispatch';
import { errorBody, RepoError, STATUS_OF } from '../rpc/errors';
import type { ServerClock } from '../services/clock';

export interface PushRouteDeps {
  readonly db: Db;
  readonly clock: ServerClock;
  readonly authenticate: Authenticator;
}

export function mountPush(app: Hono, deps: PushRouteDeps): void {
  app.post('/rpc/push/:method', async (c) => {
    const token = /^Bearer (.+)$/i.exec(c.req.header('authorization') ?? '')?.[1];
    const session = token === undefined ? null : await deps.authenticate(token);
    if (session === null) return c.json(errorBody('invalid_input', 'Sign in again'), 401);
    const body = (await c.req.json().catch(() => null)) as { args?: unknown } | null;
    const args = Array.isArray(body?.args) ? (body.args as unknown[]) : null;
    if (args === null || typeof args[0] !== 'string') return c.json(errorBody('invalid_input', 'The body is { args: [token, ...] }'), 400);
    const me = session.reader as ReaderId;
    const pushToken = args[0];
    try {
      await deps.db.transaction(async (tx) => {
        switch (c.req.param('method')) {
          case 'register':
            return registerPushToken(tx, me, pushToken, String(args[1]), deps.clock.now());
          case 'unregister':
            return unregisterPushToken(tx, me, pushToken);
          default:
            throw new RepoError('not_found', 'Unknown method');
        }
      });
      return c.json({ ok: true });
    } catch (error) {
      if (error instanceof RepoError) return c.json(errorBody(error.code, error.message), STATUS_OF[error.code]);
      throw error;
    }
  });
}
