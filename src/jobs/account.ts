/**
 * The `export-build` and `account-delete` jobs (Requirements 7.1, 7.3, 7.4, 39.3, 39.4; decision I68).
 *
 * An Export_Bundle is the reader's own rows as JSON in the private bucket, emailed as a 7-day link and
 * deleted after 7 days. Deletion removes the reader's Uploads and bundles from the bucket, puts their open
 * Swap_Requests away under the Exchange_Rules, calls off their open Swaps, hands what others keep (Swaps,
 * notes, chat entries, races they started) to the "former reader", drops what they left in other readers'
 * inboxes, and deletes the account: every other row goes with it by cascade, the page log included.
 */
import type { ReaderId } from '@core/domain';
import { and, eq, inArray, lt, or, sql } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';

import type { EmailSender } from '../auth/email';
import type { Db } from '../db/client';
import { FORMER_READER, FORMER_READER_NAME } from '../db/queries/former';
import { friendIds } from '../db/queries/social';
import type { Executor } from '../db/queries/streak';
import {
  activeMinutes,
  authUsers,
  chatEntries,
  clubMembers,
  clubs,
  exportBundles,
  inboxItems,
  notes,
  pageLog,
  paperBooks,
  raceReaders,
  races,
  readers,
  readingStates,
  savedPlaces,
  savedWords,
  sealsPressed,
  settings,
  shelfEntries,
  streakDays,
  streaks,
  swapRequests,
  swaps,
  uploads,
  xpLog,
} from '../db/schema';
import { RepoError } from '../rpc/errors';
import { callOffSwapsBetween } from '../rules/chat';
import { exchangeStep } from '../rules/exchange';
import type { UploadStore } from '../storage/uploads';

export { FORMER_READER, FORMER_READER_NAME };
/** How long an Export_Bundle and its link last (Requirements 7.1, 39.3). */
export const EXPORT_DAYS = 7;
const DAY_MS = 86_400_000;

export interface AccountJobDeps {
  readonly db: Db;
  readonly store: UploadStore;
  readonly mail: EmailSender;
}

/** The reader's rows of each kind the bundle holds (Requirement 7.1). */
const OWN: readonly (readonly [string, PgTable, PgColumn])[] = [
  ['settings', settings, settings.reader],
  ['shelves', shelfEntries, shelfEntries.reader],
  ['readingStates', readingStates, readingStates.reader],
  ['pageLog', pageLog, pageLog.reader],
  ['activeMinutes', activeMinutes, activeMinutes.reader],
  ['streak', streaks, streaks.reader],
  ['streakDays', streakDays, streakDays.reader],
  ['xp', xpLog, xpLog.reader],
  ['seals', sealsPressed, sealsPressed.reader],
  ['notes', notes, notes.author],
  ['savedWords', savedWords, savedWords.reader],
  ['savedPlaces', savedPlaces, savedPlaces.reader],
  ['paperShelf', paperBooks, paperBooks.owner],
];

/** The Export_Bundle's contents: the account and card, the reader's own rows, and what they took part in. */
export async function exportBundle(q: Executor, reader: ReaderId, builtAt: number): Promise<Record<string, unknown> | null> {
  const [card] = await q.select().from(readers).where(eq(readers.id, reader));
  if (card === undefined || card.deletedAt !== null) return null;
  const [user] =
    card.userId === null ? [] : await q.select({ email: authUsers.email }).from(authUsers).where(eq(authUsers.id, card.userId));
  const bundle: Record<string, unknown> = {
    exportedAt: new Date(builtAt).toISOString(),
    account: { email: user?.email ?? null, readerNo: card.readerNo, memberSince: card.memberSince, timeZone: card.timeZone },
    card: { name: card.name, face: card.face, avatar: card.avatar, dailyGoal: card.dailyGoal },
  };
  for (const [label, table, column] of OWN) bundle[label] = await q.select().from(table).where(eq(column, reader));
  bundle.clubs = await q
    .select({ club: clubs.id, name: clubs.name, joinedAt: clubMembers.joinedAt })
    .from(clubMembers)
    .innerJoin(clubs, eq(clubs.id, clubMembers.club))
    .where(eq(clubMembers.reader, reader));
  bundle.races = await q
    .select({ race: races.id, bookId: races.bookId, state: races.state, joined: raceReaders.joined, finishedOn: raceReaders.finishedOn })
    .from(raceReaders)
    .innerJoin(races, eq(races.id, raceReaders.race))
    .where(eq(raceReaders.reader, reader));
  const mySwaps = await q
    .select()
    .from(swaps)
    .where(or(eq(swaps.a, reader), eq(swaps.b, reader)));
  bundle.swaps = mySwaps;
  bundle.swapRequests = await q
    .select()
    .from(swapRequests)
    .where(or(eq(swapRequests.from, reader), eq(swapRequests.to, reader)));
  bundle.chats =
    mySwaps.length === 0
      ? []
      : await q
          .select({ swap: chatEntries.swap, entry: chatEntries.entry, at: chatEntries.at })
          .from(chatEntries)
          .where(
            inArray(
              chatEntries.swap,
              mySwaps.map((s) => s.id),
            ),
          );
  return bundle;
}

/** The `export-build` job: builds the bundle once per request and emails its link (Requirement 7.1). */
export async function buildExport(deps: AccountJobDeps, data: Readonly<Record<string, unknown>>, now: number): Promise<{ built: boolean }> {
  const reader = String(data.reader) as ReaderId;
  const requestedAt = Number(data.requestedAt);
  const key = `exports/${reader}/${requestedAt}.json`;
  const [done] = await deps.db.select({ key: exportBundles.key }).from(exportBundles).where(eq(exportBundles.key, key));
  if (done !== undefined) return { built: false };
  const bundle = await exportBundle(deps.db, reader, now);
  if (bundle === null) return { built: false };
  const email = (bundle.account as { email: string | null }).email;
  await deps.store.put(key, JSON.stringify(bundle, null, 2), 'application/json');
  const url = await deps.store.presignGet(key, EXPORT_DAYS * 24 * 3600);
  if (email !== null)
    await deps.mail.send({
      to: email,
      subject: 'Your Cread data',
      text: `Your Cread data is ready to download for the next ${EXPORT_DAYS} days:\n\n${url}\n\nIf you did not ask for it, you can ignore this email.`,
    });
  await deps.db.insert(exportBundles).values({ key, reader, builtAt: now }).onConflictDoNothing();
  return { built: true };
}

/** Deletes the Export_Bundles 7 days old (Requirement 39.3); part of the daily clean-up. */
export async function cleanupExports(q: Executor, store: UploadStore, now: number): Promise<number> {
  const old = await q
    .select({ key: exportBundles.key })
    .from(exportBundles)
    .where(lt(exportBundles.builtAt, now - EXPORT_DAYS * DAY_MS));
  for (const { key } of old) await store.remove(key);
  if (old.length > 0)
    await q.delete(exportBundles).where(
      inArray(
        exportBundles.key,
        old.map((o) => o.key),
      ),
    );
  return old.length;
}

/** The former reader's row, made once: never listed (its `deleted_at` is set), never signed in. */
async function ensureFormerReader(q: Executor): Promise<void> {
  await q
    .insert(readers)
    .values({
      id: FORMER_READER,
      name: FORMER_READER_NAME,
      nameLower: FORMER_READER_NAME.toLowerCase(),
      readerNo: 0,
      memberSince: '1970-01-01',
      admitted: '1970-01-01',
      face: { kind: 'colour', colour: 'coal' },
      avatar: { kind: 'self' },
      timeZone: 'UTC',
      createdAt: 0,
      deletedAt: 0,
    })
    .onConflictDoNothing();
}

/** Puts the reader's open Swap_Requests away under the Exchange_Rules: theirs withdrawn, those to them declined. */
async function putRequestsAway(q: Executor, reader: ReaderId, now: number): Promise<void> {
  const open = await q
    .select({ id: swapRequests.id, from: swapRequests.from, to: swapRequests.to })
    .from(swapRequests)
    .where(and(eq(swapRequests.state, 'open'), or(eq(swapRequests.from, reader), eq(swapRequests.to, reader))));
  for (const r of open) {
    const action =
      r.from === reader
        ? ({ type: 'withdraw', id: r.id, by: reader } as const)
        : ({ type: 'answer', id: r.id, by: reader, accept: false } as const);
    try {
      await exchangeStep(q, [r.from as ReaderId, r.to as ReaderId], action, now);
    } catch (error) {
      // a request that lapsed meanwhile is already put away
      if (!(error instanceof RepoError)) throw error;
    }
  }
}

export interface Deleted {
  readonly deleted: boolean;
  /** The readers whose screens show something of the deleted reader, to be told. */
  readonly told: readonly ReaderId[];
}

/** The `account-delete` job (Requirement 7.3): idempotent, as a second run finds no reader. */
export async function deleteAccount(deps: Pick<AccountJobDeps, 'db' | 'store'>, reader: ReaderId, now: number): Promise<Deleted> {
  if (reader === FORMER_READER) return { deleted: false, told: [] };
  const { db } = deps;
  const [row] = await db.select({ userId: readers.userId }).from(readers).where(eq(readers.id, reader));
  if (row === undefined) return { deleted: false, told: [] };

  // the bucket first: deleting an object twice is harmless, a row deleted before its object would orphan it
  const objects = [
    ...(await db.select({ key: uploads.key }).from(uploads).where(eq(uploads.reader, reader))),
    ...(await db.select({ key: exportBundles.key }).from(exportBundles).where(eq(exportBundles.reader, reader))),
  ];
  for (const { key } of objects) await deps.store.remove(key);

  return db.transaction(async (tx) => {
    await ensureFormerReader(tx);
    await putRequestsAway(tx, reader, now);
    const partners = [
      ...new Set(
        (
          await tx
            .select({ a: swaps.a, b: swaps.b })
            .from(swaps)
            .where(or(eq(swaps.a, reader), eq(swaps.b, reader)))
        ).map((s) => (s.a === reader ? s.b : s.a) as ReaderId),
      ),
    ];
    for (const partner of partners) await callOffSwapsBetween(tx, reader, partner, now);

    // what others keep is handed to the former reader
    await tx.update(swaps).set({ a: FORMER_READER }).where(eq(swaps.a, reader));
    await tx.update(swaps).set({ b: FORMER_READER }).where(eq(swaps.b, reader));
    await tx.update(notes).set({ author: FORMER_READER }).where(eq(notes.author, reader));
    await tx
      .update(chatEntries)
      .set({ author: FORMER_READER, entry: sql`jsonb_set(${chatEntries.entry}, '{from}', to_jsonb(${FORMER_READER}::text))` })
      .where(eq(chatEntries.author, reader));
    await tx.update(races).set({ startedBy: FORMER_READER }).where(eq(races.startedBy, reader));
    // what they sent to others' inboxes would only point at nobody
    const inboxed = await tx.delete(inboxItems).where(eq(inboxItems.from, reader)).returning({ reader: inboxItems.reader });

    const myRaces = tx.select({ race: raceReaders.race }).from(raceReaders).where(eq(raceReaders.reader, reader));
    const raced = await tx.select({ reader: raceReaders.reader }).from(raceReaders).where(inArray(raceReaders.race, myRaces));
    const friends = await friendIds(tx, reader);
    const told = [
      ...new Set([...partners, ...friends, ...inboxed.map((i) => i.reader as ReaderId), ...raced.map((r) => r.reader as ReaderId)]),
    ].filter((r) => r !== reader && r !== FORMER_READER);

    if (row.userId !== null) await tx.delete(authUsers).where(eq(authUsers.id, row.userId));
    await tx.delete(readers).where(eq(readers.id, reader));
    return { deleted: true, told };
  });
}
