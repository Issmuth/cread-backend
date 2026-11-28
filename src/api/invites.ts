/**
 * `POST /invites/{code}` (Requirement 20.5; decision I56): a signed-in reader who opens an invite link
 * (`cread://invite/{code}`) becomes the inviter's friend. The contract has no method for it, so the
 * Client_Adapter calls this route beside the RPC_Routes. A code works for any number of readers and never
 * makes a reader their own friend or a blocked reader's.
 */
import { eq, or, and } from 'drizzle-orm';
import type { Hono } from 'hono';

import type { Db } from '../db/client';
import { blocks, inviteCodes } from '../db/schema';
import type { Authenticator, EventPublisher } from '../rpc/dispatch';
import { errorBody } from '../rpc/errors';
import type { ServerClock } from '../services/clock';
import { befriend } from '../services/friend';

export interface InviteDeps {
  readonly db: Db;
  readonly clock: ServerClock;
  readonly authenticate: Authenticator;
  readonly events: EventPublisher;
}

export function mountInvites(app: Hono, deps: InviteDeps): void {
  app.post('/invites/:code', async (c) => {
    const token = /^Bearer (.+)$/i.exec(c.req.header('authorization') ?? '')?.[1];
    const session = token === undefined ? null : await deps.authenticate(token);
    if (session === null) return c.json(errorBody('invalid_input', 'Sign in again'), 401);
    const [invite] = await deps.db
      .select()
      .from(inviteCodes)
      .where(eq(inviteCodes.code, c.req.param('code')));
    if (invite === undefined) return c.json(errorBody('not_found', 'This invite link is not known'), 404);
    const me = session.reader;
    if (invite.reader === me) return c.json({ ok: true, value: { friend: null } });
    const [blocked] = await deps.db
      .select({ x: blocks.blocker })
      .from(blocks)
      .where(
        or(and(eq(blocks.blocker, me), eq(blocks.blocked, invite.reader)), and(eq(blocks.blocker, invite.reader), eq(blocks.blocked, me))),
      );
    if (blocked !== undefined) return c.json(errorBody('conflict', 'This invite link cannot be used'), 409);
    await befriend(deps.db, me, invite.reader, deps.clock.now());
    // the friendship is saved; a lost event costs only a refetch when the phone reconnects (decision I65)
    await deps.events.publish([me, invite.reader], ['friend', 'feed', 'profile']).catch(() => undefined);
    return c.json({ ok: true, value: { friend: invite.reader } });
  });
}
