import type { BundledBook } from '@core/domain';
import { mapPosition } from '@core/engines/positionMap';
import { paragraphOffsets } from '@core/engines/textPipeline';
import { and, eq } from 'drizzle-orm';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { bookVersions, books } from '../../src/db/schema';
import { memoryObjectStore, type ObjectStore } from '../../src/storage/objectStore';
import { buildHash, publishBook, type BookBuild } from '../../tools/ingest/publish';
import { DEMO_NOW } from '../support/context';
import { openTestDb, truncateAll, type TestDb } from '../support/db';

let test: TestDb;
beforeAll(async () => {
  test = await openTestDb();
});
afterAll(async () => {
  await test.close();
});

const META = {
  id: 'b-1',
  title: 'A Book',
  author: 'An Author',
  surname: 'Author',
  spineTitle: 'A Book',
  year: 1900,
  pages: 3,
  readMinutes: 5,
  description: '',
  spineHeight: 140,
  cloth: '#000000',
  titleColour: '#ffffff',
} as const;

const buildArb: fc.Arbitrary<BookBuild> = fc
  .record(
    {
      paragraphs: fc.array(fc.string({ minLength: 1, maxLength: 30 }), { minLength: 1, maxLength: 6 }),
      cover: fc.uint8Array({ minLength: 1, maxLength: 40 }),
      spine: fc.option(fc.uint8Array({ minLength: 1, maxLength: 40 }), { nil: undefined }),
      withText: fc.boolean(),
    },
    { requiredKeys: ['paragraphs', 'cover', 'withText'] },
  )
  .map(({ paragraphs, cover, spine, withText }) => {
    const text: BundledBook = {
      id: META.id,
      gutenbergId: 1,
      paragraphs,
      headings: [],
      canonicalOffsets: [0, paragraphs.join('\n').length],
    };
    return {
      meta: META,
      cover: Buffer.from(cover),
      ...(spine !== undefined ? { spine: Buffer.from(spine) } : {}),
      ...(withText ? { text } : {}),
    };
  });

/** The current version's file URLs as a reader would get them. */
async function served(): Promise<(string | null)[]> {
  const [row] = await test.db
    .select({ cover: bookVersions.coverUrl, spine: bookVersions.spineUrl, text: bookVersions.textUrl })
    .from(books)
    .innerJoin(bookVersions, and(eq(bookVersions.bookId, books.id), eq(bookVersions.hash, books.currentVersion)))
    .where(eq(books.id, META.id));
  return row === undefined ? [] : [row.cover, row.spine, row.text];
}

const hashOf = (url: string) => url.split('/')[5];

// each run publishes through the Checkpoint_Engine and PGlite: slower than the default timeout under load
describe('Property 14: Ingest is atomic and idempotent (Requirements 10.4, 10.5)', () => {
  it('gives the same hash twice and changes nothing the second time', async () => {
    await fc.assert(
      fc.asyncProperty(buildArb, async (build) => {
        await truncateAll(test);
        const store = memoryObjectStore();
        const deps = { db: test.db, store, cdnBase: 'https://cdn.test', now: () => DEMO_NOW };
        const first = await publishBook(deps, build);
        const objects = store.objects.size;
        const rows = await test.db.select().from(bookVersions);
        const second = await publishBook(deps, build);
        expect(second).toEqual({ status: 'unchanged', hash: first.hash });
        expect(first.hash).toBe(buildHash(build));
        expect(store.objects.size).toBe(objects);
        expect(await test.db.select().from(bookVersions)).toEqual(rows);
      }),
    );
  }, 120_000);

  it('never lets a read during a publish see files of two Book_Versions', async () => {
    await fc.assert(
      fc.asyncProperty(buildArb, buildArb, async (older, newer) => {
        await truncateAll(test);
        const memory = memoryObjectStore();
        const seen: (string | null)[][] = [];
        // a reader asking for the book while each file of the new build uploads
        const store: ObjectStore = {
          async put(key, body, options) {
            seen.push(await served());
            await memory.put(key, body, options);
          },
          has: (key) => memory.has(key),
        };
        const deps = { db: test.db, store, cdnBase: 'https://cdn.test', now: () => DEMO_NOW };
        await publishBook(deps, older);
        await publishBook(deps, newer);
        seen.push(await served());
        for (const urls of seen) {
          const hashes = new Set(urls.filter((u): u is string => u !== null).map(hashOf));
          expect(hashes.size).toBeLessThanOrEqual(1);
        }
      }),
    );
  }, 120_000);
});

describe('Property 15: Positions survive re-ingest (Requirement 11.4)', () => {
  const scenario = fc.uniqueArray(fc.string({ minLength: 1, maxLength: 20 }), { minLength: 1, maxLength: 12 }).chain((before) =>
    fc.record({
      before: fc.constant(before),
      keep: fc.array(fc.boolean(), { minLength: before.length, maxLength: before.length }),
      inserts: fc.array(fc.tuple(fc.nat(before.length), fc.string({ minLength: 1, maxLength: 20 })), { maxLength: 5 }),
      offset: fc.nat(before.join('\n').length),
    }),
  );

  it('lands on the same paragraph at the same place, or at the start of the next one kept', () => {
    fc.assert(
      fc.property(scenario, ({ before, keep, inserts, offset }) => {
        // the newer text: some paragraphs removed, new distinct ones inserted between
        const taken = new Set(before);
        const fresh: [number, string][] = [];
        for (const [at, p] of inserts) {
          if (taken.has(p)) continue;
          taken.add(p);
          fresh.push([at, p]);
        }
        const after: string[] = [];
        // for each new paragraph, the old paragraph it is, or -1 for an inserted one
        const origin: number[] = [];
        const add = (p: string, from: number) => {
          after.push(p);
          origin.push(from);
        };
        before.forEach((p, i) => {
          for (const [at, q] of fresh) if (at === i) add(q, -1);
          if (keep[i]) add(p, i);
        });
        for (const [at, q] of fresh) if (at === before.length) add(q, -1);
        fc.pre(after.length > 0);

        const oldStarts = paragraphOffsets(before);
        let i = 0;
        while (i + 1 < before.length && (oldStarts[i + 1] ?? Infinity) <= offset) i += 1;
        const into = Math.min(offset - (oldStarts[i] ?? 0), before[i]?.length ?? 0);
        const newStarts = paragraphOffsets(after);
        const mapped = mapPosition(before, after, offset);

        if (keep[i]) {
          const j = origin.indexOf(i);
          expect(mapped).toBe((newStarts[j] ?? 0) + into);
        } else {
          const nextKept = origin.findIndex((o) => o > i);
          const end = (newStarts[after.length - 1] ?? 0) + (after[after.length - 1]?.length ?? 0);
          expect(mapped).toBe(nextKept >= 0 ? (newStarts[nextKept] ?? 0) : end);
        }
      }),
    );
  });
});
