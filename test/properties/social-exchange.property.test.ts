import type { ExchangeBook, ExchangeState, SwapRequest } from '@core/domain';
import { invariant, LAPSE_MS } from '@core/engines/exchangeRules';
import { and, eq } from 'drizzle-orm';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  blocks,
  chatEntries,
  clubMembers,
  clubs,
  feedItems,
  friendRequests,
  friendships,
  notes,
  paperBooks,
  readers,
  readingStates,
  swapRequests,
  swaps,
} from '../../src/db/schema';
import { lapseExchange, toSwap } from '../../src/rules/exchange';
import type { ServiceContext } from '../../src/services/context';
import { exchangeService } from '../../src/services/exchange';
import { feedService } from '../../src/services/feed';
import { friendService } from '../../src/services/friend';
import { noteService } from '../../src/services/note';
import { swapService } from '../../src/services/swap';
import { DEMO_NOW, testContext } from '../support/context';
import { openTestDb, type TestDb } from '../support/db';
import { friendshipRow, insertBook } from '../support/fixtures';

const PEOPLE = ['r-a', 'r-b', 'r-c', 'r-d'];
let test: TestDb;

beforeAll(async () => {
  test = await openTestDb();
  await test.db.insert(readers).values(
    PEOPLE.map((id, i) => ({
      id,
      name: `${id}-name`,
      nameLower: `${id}-name`,
      readerNo: 500 + i,
      memberSince: '2027-01-01',
      admitted: '2027-01-01',
      face: { kind: 'colour' as const, colour: 'coal' as const },
      avatar: { kind: 'letter' as const, letter: 'R' },
      timeZone: 'UTC',
      createdAt: DEMO_NOW,
    })),
  );
  await insertBook(test, 'book', { pages: 50 });
});
afterAll(async () => {
  await test.close();
});

async function resetExchange(): Promise<void> {
  for (const table of [
    chatEntries,
    swaps,
    swapRequests,
    paperBooks,
    friendships,
    blocks,
    friendRequests,
    feedItems,
    notes,
    clubMembers,
    clubs,
    readingStates,
  ])
    await test.db.delete(table);
}

/** Runs a service call in its own transaction, as the dispatcher does; a refusal is just an outcome. */
async function as<T>(reader: string, now: number, run: (ctx: ServiceContext) => Promise<T>): Promise<T | undefined> {
  try {
    return await test.db.transaction((tx) => run(testContext(tx, { reader, now, zone: 'UTC' })));
  } catch {
    return undefined;
  }
}

/** The whole exchange as the engine sees it. */
async function wholeState(): Promise<ExchangeState<ExchangeBook>> {
  const open = await test.db.select().from(swapRequests).where(eq(swapRequests.state, 'open'));
  return {
    books: (await test.db.select().from(paperBooks)).map((b) => ({ id: b.id, owner: b.owner, openToSwap: b.openToSwap })),
    requests: open.map((r): SwapRequest => ({ id: r.id, from: r.from, to: r.to, book: r.book, madeAt: r.madeAt })),
    swaps: (await test.db.select().from(swaps)).map(toSwap),
    friends: [],
    clubs: [],
  };
}

const op = fc.oneof(
  fc.record({ kind: fc.constant('ask' as const), by: fc.nat(3), owner: fc.nat(3), book: fc.nat(1) }),
  fc.record({ kind: fc.constant('withdraw' as const), by: fc.nat(3) }),
  fc.record({ kind: fc.constant('answer' as const), by: fc.nat(3), accept: fc.boolean(), pick: fc.nat(1) }),
  fc.record({ kind: fc.constant('handover' as const), by: fc.nat(3), me: fc.boolean() }),
  fc.record({ kind: fc.constant('wait' as const), days: fc.integer({ min: 1, max: 8 }) }),
);

describe('Property 10: Exchange invariants under concurrency (Requirements 21.3, 21.4, 21.5)', () => {
  it('keeps the request limits and one owner a book under any interleaving, lapsing exactly at 7 days', async () => {
    // the runs really ask and agree, so the invariants hold on a busy exchange, not an idle one
    const made = { asks: 0, swaps: 0 };
    await fc.assert(
      fc.asyncProperty(fc.array(fc.array(op, { minLength: 1, maxLength: 3 }), { minLength: 1, maxLength: 8 }), async (batches) => {
        await resetExchange();
        // everyone is everyone's friend, with two books open to swap each
        const pairs = PEOPLE.flatMap((x, i) => PEOPLE.slice(i + 1).map((y) => friendshipRow(x, y, DEMO_NOW)));
        await test.db.insert(friendships).values(pairs);
        await test.db.insert(paperBooks).values(
          PEOPLE.flatMap((owner) =>
            [0, 1].map((n) => ({
              id: `${owner}-p${n}`,
              owner,
              title: `T${n}`,
              author: 'A',
              condition: 'Good' as const,
              openToSwap: true,
              spine: { w: 30, h: 140, title: 'T', cloth: '#000000', titleColour: '#ffffff' },
              addedOn: '2027-04-13',
            })),
          ),
        );
        let now = DEMO_NOW;
        for (const batch of batches) {
          await Promise.all(
            batch.map(async (o) => {
              if (o.kind === 'wait') {
                now += o.days * 86_400_000;
                return;
              }
              const by = PEOPLE[o.by] ?? 'r-a';
              if (o.kind === 'ask') {
                const owner = PEOPLE[o.owner] ?? 'r-b';
                if ((await as(by, now, (ctx) => exchangeService(ctx).ask(owner, `${owner}-p${o.book}`))) !== undefined) made.asks += 1;
              } else if (o.kind === 'withdraw') {
                const [r] = await test.db
                  .select()
                  .from(swapRequests)
                  .where(and(eq(swapRequests.from, by), eq(swapRequests.state, 'open')));
                if (r !== undefined) await as(by, now, (ctx) => exchangeService(ctx).withdraw(r.id));
              } else if (o.kind === 'answer') {
                const [r] = await test.db
                  .select()
                  .from(swapRequests)
                  .where(and(eq(swapRequests.to, by), eq(swapRequests.state, 'open')));
                const answer = o.accept
                  ? ({ accept: true, pickedBookId: `${r?.from ?? ''}-p${o.pick}` } as const)
                  : ({ accept: false } as const);
                if (r !== undefined && (await as(by, now, (ctx) => exchangeService(ctx).answer(r.id, answer)))) made.swaps += 1;
              } else {
                const [s] = await test.db.select().from(swaps).where(eq(swaps.a, by));
                if (s !== undefined) await as(by, now, (ctx) => exchangeService(ctx).recordHandover(s.id, o.me ? 'me' : 'them'));
              }
            }),
          );
          // after the clock step, the engine's invariant holds over the whole exchange
          await test.db.transaction((tx) => lapseExchange(tx, now));
          const state = await wholeState();
          expect(invariant(state, now)).toEqual([]);
          const books = await test.db.select({ id: paperBooks.id, owner: paperBooks.owner }).from(paperBooks);
          expect(new Set(books.map((b) => b.id)).size).toBe(books.length);
          for (const b of books) expect(PEOPLE).toContain(b.owner);
          // nothing open and untouched is 7 days old, and nothing lapsed early
          for (const s of state.swaps) {
            const untouched = !s.handover.a && !s.handover.b;
            if (s.state === 'open' && untouched) expect(now - s.agreedAt).toBeLessThan(LAPSE_MS);
            if (s.state === 'lapsed') expect(now - s.agreedAt).toBeGreaterThanOrEqual(LAPSE_MS);
          }
        }
      }),
      { numRuns: 100 },
    );
    // only a guard against a vacuous run: the counts vary with the seed (one seed made 4 swaps)
    expect(made.asks).toBeGreaterThan(10);
    expect(made.swaps).toBeGreaterThan(0);
  }, 600_000);
});

describe('Property 11: Blocking hides both ways (Requirements 17.2, 20.3, 20.6)', () => {
  it('leaves each out of the other’s friends, feed, notes, suggestions, search and Paper_Shelf browsing, and calls off their Swaps', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(0, 1, 2, 3), fc.constantFrom(0, 1, 2, 3), fc.boolean(), async (x, y, clubToo) => {
        fc.pre(x !== y);
        const [a, b] = [PEOPLE[x] ?? 'r-a', PEOPLE[y] ?? 'r-b'];
        await resetExchange();
        await test.db.insert(friendships).values(friendshipRow(a, b, DEMO_NOW));
        if (clubToo) {
          await test.db.insert(clubs).values({
            id: 'club',
            name: 'Club',
            bookId: 'book',
            week: 'w',
            due: { kind: 'note', text: '' },
            founder: a,
            openToAnyone: false,
            createdAt: DEMO_NOW,
          });
          await test.db.insert(clubMembers).values([a, b].map((reader, i) => ({ club: 'club', reader, joinedAt: DEMO_NOW + i })));
        }
        await test.db.insert(paperBooks).values(
          [a, b].map((owner) => ({
            id: `${owner}-p`,
            owner,
            title: 'T',
            author: 'A',
            condition: 'Good' as const,
            openToSwap: true,
            spine: { w: 30, h: 140, title: 'T', cloth: '#000000', titleColour: '#ffffff' },
            addedOn: '2027-04-13',
          })),
        );
        await test.db.insert(readingStates).values([a, b].map((reader) => ({ reader, bookId: 'book', furthestPage: 50 })));
        await test.db.insert(notes).values(
          [a, b].map((author) => ({
            id: `n-${author}`,
            bookId: 'book',
            page: 1,
            author,
            audience: 'everyone' as const,
            text: 'Hi.',
            createdAt: DEMO_NOW,
          })),
        );
        await test.db
          .insert(feedItems)
          .values([a, b].map((actor) => ({ id: `f-${actor}`, actor, event: { kind: 'streak' as const, days: 7 }, at: DEMO_NOW })));
        const request = await as(a, DEMO_NOW, (ctx) => exchangeService(ctx).ask(b, `${b}-p`));
        const swap =
          request === undefined
            ? undefined
            : await as(b, DEMO_NOW, (ctx) => exchangeService(ctx).answer(request.id, { accept: true, pickedBookId: `${a}-p` }));
        expect(swap?.state).toBe('open');

        await as(a, DEMO_NOW, (ctx) => friendService(ctx).block(b));

        for (const [me, them] of [
          [a, b],
          [b, a],
        ] as const) {
          const seen = await test.db.transaction(async (tx) => {
            const ctx = testContext(tx, { reader: me, zone: 'UTC' });
            return {
              friends: (await friendService(ctx).list()).map((f) => f.reader.id),
              feed: (await feedService(ctx).list()).map((f) => f.from.id),
              notes: (await noteService(ctx).forBook('book')).shown.map((v) => v.note.author),
              suggestions: (await friendService(ctx).suggestions()).map((s) => s.reader.id),
              search: (await friendService(ctx).searchReaders(`${them}-name`)).map((r) => r.id),
              shelves: (await exchangeService(ctx).shelvesToBrowse()).map((o) => o.reader.id),
            };
          });
          for (const list of Object.values(seen)) expect(list).not.toContain(them);
        }
        const after = await as(a, DEMO_NOW, (ctx) => swapService(ctx).get(swap?.id ?? ''));
        expect(after?.swap.state).toBe('called_off');
      }),
    );
  }, 600_000);
});
