/**
 * `POST /rpc/uploads/requestUrl` and `POST /rpc/uploads/confirm` (Requirements 27.1, 27.2; design component
 * 9): the two RPC extensions beside the contract, in the RPC_Routes' envelope (`{ args }` in, `{ ok, value }`
 * or `{ ok: false, error }` out), each in one transaction. The Client_Adapter calls them (task 16).
 */
import type { Hono } from 'hono';

import type { Db } from '../db/client';
import type { Authenticator } from '../rpc/dispatch';
import { errorBody, RepoError, STATUS_OF } from '../rpc/errors';
import type { ServerClock } from '../services/clock';
import { confirmUpload, requestUpload } from '../services/uploads';
import type { UploadStore } from '../storage/uploads';

export interface UploadDeps {
  readonly db: Db;
  readonly clock: ServerClock;
  readonly authenticate: Authenticator;
  readonly store: UploadStore;
}

export function mountUploads(app: Hono, deps: UploadDeps): void {
  app.post('/rpc/uploads/:method', async (c) => {
    const token = /^Bearer (.+)$/i.exec(c.req.header('authorization') ?? '')?.[1];
    const session = token === undefined ? null : await deps.authenticate(token);
    if (session === null) return c.json(errorBody('invalid_input', 'Sign in again'), 401);
    const body = (await c.req.json().catch(() => null)) as { args?: unknown } | null;
    const args = Array.isArray(body?.args) ? (body.args as unknown[]) : null;
    if (args === null) return c.json(errorBody('invalid_input', 'The body is { args: [...] }'), 400);
    const now = deps.clock.now();
    try {
      const value = await deps.db.transaction(async (tx) => {
        switch (c.req.param('method')) {
          case 'requestUrl':
            return requestUpload(tx, deps.store, session.reader, String(args[0]), String(args[1]), Number(args[2]), now);
          case 'confirm':
            return confirmUpload(tx, deps.store, session.reader, String(args[0]), now);
          default:
            throw new RepoError('not_found', 'Unknown method');
        }
      });
      return c.json({ ok: true, value });
    } catch (error) {
      if (error instanceof RepoError) return c.json(errorBody(error.code, error.message), STATUS_OF[error.code]);
      throw error;
    }
  });
}
