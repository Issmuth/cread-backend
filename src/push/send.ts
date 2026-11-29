/**
 * Push_Tokens, the `push-send` job and the `push-receipts` sweep (Requirements 29.1 to 29.3; decision I67).
 * A push goes to every phone the reader registered, only when its notification setting is on; tickets are
 * kept until their receipt is read, and a token either one reports as no longer registered is removed.
 */
import type { ReaderId } from '@core/domain';
import { and, asc, desc, eq, inArray, lte, notInArray } from 'drizzle-orm';

import type { Db } from '../db/client';
import { readSettings } from '../db/queries/settings';
import type { Executor } from '../db/queries/streak';
import { blocks, books, pushTickets, pushTokens, races, readers, swaps } from '../db/schema';
import { RepoError } from '../rpc/errors';
import { isPushKind, notificationOf, SETTING_OF } from './notifications';
import { NOT_REGISTERED, RECEIPT_CHUNK, SEND_CHUNK, type PushMessage, type PushService } from './service';

/** The app's Android channel for pushes from other readers (`src/device/push.ts` in the app). */
export const PUSH_CHANNEL_ID = 'default';

/** The phones a reader may have registered at once; the oldest goes when an eleventh registers. */
export const TOKENS_PER_READER = 10;
/** Receipts are read this long after sending, and given up on after a day (the Push_Service keeps them a day). */
export const RECEIPT_AFTER_MS = 15 * 60_000;
const RECEIPT_GIVE_UP_MS = 24 * 3_600_000;

const EXPO_TOKEN = /^Expo(nent)?PushToken\[[^\]]+\]$/;

/** Registers the phone's Push_Token for the reader; a token another reader held moves to this one. */
export async function registerPushToken(q: Executor, me: ReaderId, token: string, platform: string, now: number): Promise<void> {
  if (!EXPO_TOKEN.test(token)) throw new RepoError('invalid_input', 'Not an Expo push token');
  if (platform !== 'android' && platform !== 'ios') throw new RepoError('invalid_input', 'The platform is android or ios');
  await q
    .insert(pushTokens)
    .values({ token, reader: me, platform, updatedAt: now })
    .onConflictDoUpdate({ target: pushTokens.token, set: { reader: me, platform, updatedAt: now } });
  const keep = await q
    .select({ token: pushTokens.token })
    .from(pushTokens)
    .where(eq(pushTokens.reader, me))
    .orderBy(desc(pushTokens.updatedAt), desc(pushTokens.token))
    .limit(TOKENS_PER_READER);
  await q.delete(pushTokens).where(
    and(
      eq(pushTokens.reader, me),
      notInArray(
        pushTokens.token,
        keep.map((k) => k.token),
      ),
    ),
  );
}

/** Removes the phone's token (log-out, or notifications turned off on the phone); only the reader's own. */
export async function unregisterPushToken(q: Executor, me: ReaderId, token: string): Promise<void> {
  await q.delete(pushTokens).where(and(eq(pushTokens.token, token), eq(pushTokens.reader, me)));
}

export interface PushDeps {
  readonly db: Db;
  readonly push: PushService;
}

export type PushOutcome = { readonly sent: number } | { readonly skipped: 'unknown' | 'setting' | 'no_phone' | 'blocked' };

const nameOf = async (q: Executor, id: unknown): Promise<string> => {
  if (typeof id !== 'string') return 'A reader';
  const [row] = await q.select({ name: readers.name }).from(readers).where(eq(readers.id, id));
  return row?.name ?? 'A reader';
};

/** The book a push is about: its own title, the book's, or the race's book. */
async function titleOf(q: Executor, data: Readonly<Record<string, unknown>>): Promise<string> {
  if (typeof data.title === 'string') return data.title;
  let bookId = typeof data.bookId === 'string' ? data.bookId : undefined;
  if (bookId === undefined && typeof data.raceId === 'string') {
    const [race] = await q.select({ bookId: races.bookId }).from(races).where(eq(races.id, data.raceId));
    bookId = race?.bookId;
  }
  if (bookId === undefined) return 'a book';
  const [book] = await q.select({ title: books.title }).from(books).where(eq(books.id, bookId));
  return book?.title ?? 'a book';
}

/** The `push-send` job: one notification to each of the reader's phones, as their settings allow. */
export async function sendPush(deps: PushDeps, data: Readonly<Record<string, unknown>>, now: number): Promise<PushOutcome> {
  const { db } = deps;
  const kind = data.kind;
  const reader = typeof data.reader === 'string' ? (data.reader as ReaderId) : undefined;
  if (!isPushKind(kind) || reader === undefined) return { skipped: 'unknown' };
  const settings = await readSettings(db, reader);
  const setting = SETTING_OF[kind];
  if (setting !== null && !settings.notifications[setting]) return { skipped: 'setting' };
  if (kind === 'checkpoint_set' && !settings.privacy.friendsSetCheckpoints) return { skipped: 'setting' };
  // a block made after the push was queued stops it
  if (typeof data.from === 'string' && (await blockedBetween(db, reader, data.from))) return { skipped: 'blocked' };
  const tokens = await db.select({ token: pushTokens.token }).from(pushTokens).where(eq(pushTokens.reader, reader));
  if (tokens.length === 0) return { skipped: 'no_phone' };
  // the other member of a swap is the sender when the job names only the swap
  const from = await nameOf(db, data.from ?? (await otherInSwap(db, reader, data.swapId)));
  const note = notificationOf({ kind, from, title: await titleOf(db, data), data });

  let sent = 0;
  for (let i = 0; i < tokens.length; i += SEND_CHUNK) {
    const chunk = tokens.slice(i, i + SEND_CHUNK);
    const messages: PushMessage[] = chunk.map((t) => ({ to: t.token, ...note, channelId: PUSH_CHANNEL_ID }));
    const tickets = await deps.push.send(messages);
    const ok: { id: string; token: string; sentAt: number }[] = [];
    const gone: string[] = [];
    tickets.forEach((ticket, j) => {
      const token = chunk[j]?.token;
      if (token === undefined) return;
      if (ticket.status === 'ok') ok.push({ id: ticket.id, token, sentAt: now });
      else if (ticket.error === NOT_REGISTERED) gone.push(token);
    });
    if (ok.length > 0) await db.insert(pushTickets).values(ok).onConflictDoNothing();
    if (gone.length > 0) await db.delete(pushTokens).where(inArray(pushTokens.token, gone));
    sent += ok.length;
  }
  return { sent };
}

async function blockedBetween(q: Executor, x: string, y: string): Promise<boolean> {
  const rows = await q
    .select({ blocker: blocks.blocker })
    .from(blocks)
    .where(and(inArray(blocks.blocker, [x, y]), inArray(blocks.blocked, [x, y])));
  return rows.length > 0;
}

async function otherInSwap(q: Executor, reader: string, swapId: unknown): Promise<string | undefined> {
  if (typeof swapId !== 'string') return undefined;
  const [swap] = await q.select({ a: swaps.a, b: swaps.b }).from(swaps).where(eq(swaps.id, swapId));
  return swap === undefined ? undefined : swap.a === reader ? swap.b : swap.a;
}

/** The `push-receipts` sweep: reads the receipts of tickets 15 minutes old, removing tokens gone from phones. */
export async function readPushReceipts(deps: PushDeps, now: number): Promise<number> {
  const { db } = deps;
  let done = 0;
  for (;;) {
    const due = await db
      .select()
      .from(pushTickets)
      .where(lte(pushTickets.sentAt, now - RECEIPT_AFTER_MS))
      .orderBy(asc(pushTickets.sentAt), asc(pushTickets.id))
      .limit(RECEIPT_CHUNK);
    if (due.length === 0) return done;
    const receipts = await deps.push.receipts(due.map((t) => t.id));
    const gone = due.filter((t) => {
      const r = receipts[t.id];
      return r?.status === 'error' && r.error === NOT_REGISTERED;
    });
    // a ticket with its receipt is done; one without is tried again until a day has passed
    const finished = due.filter((t) => receipts[t.id] !== undefined || t.sentAt <= now - RECEIPT_GIVE_UP_MS);
    if (gone.length > 0)
      await db.delete(pushTokens).where(
        inArray(
          pushTokens.token,
          gone.map((t) => t.token),
        ),
      );
    if (finished.length > 0)
      await db.delete(pushTickets).where(
        inArray(
          pushTickets.id,
          finished.map((t) => t.id),
        ),
      );
    done += finished.length;
    // the rest are not ready yet; the next tick reads them
    if (finished.length < due.length) return done;
  }
}
