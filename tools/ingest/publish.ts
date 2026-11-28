/**
 * Publishing a Book_Version (Requirements 10.4, 10.5, 11.1). A build's files go to the public bucket
 * under `books/{bookId}/{hash}/`, the hash taken over their contents, with immutable caching; only then
 * does one transaction point the Catalogue row at the new version, so a reader never receives files of
 * two builds. A build whose files and metadata are unchanged writes nothing at all.
 */
import { createHash } from 'node:crypto';

import { PARAGRAPH_SEPARATOR, type BundledBook, type Checkpoint, type CoverStrip, type Hex } from '@core/domain';
import { makeQuestions } from '@core/engines/checkpoints';
import { locate } from '@core/engines/pagination';
import { and, eq, notInArray } from 'drizzle-orm';

import type { Db } from '../../src/db/client';
import { bookVersions, books, checkpoints } from '../../src/db/schema';
import { searchTextOf } from '../../src/services/catalogue';
import { IMMUTABLE, type ObjectStore } from '../../src/storage/objectStore';

/** A Catalogue row's metadata. */
export interface BookMeta {
  readonly id: string;
  readonly title: string;
  readonly author: string;
  readonly surname: string;
  readonly spineTitle: string;
  readonly year: number;
  readonly pages: number;
  readonly readMinutes: number;
  readonly description: string;
  readonly chapters?: number;
  readonly spineHeight: number;
  readonly cloth: Hex;
  readonly titleColour: Hex;
}

export interface BookBuild {
  readonly meta: BookMeta;
  /** The published text, for a book readers can open. */
  readonly text?: BundledBook;
  /** The front cover as a JPEG. */
  readonly cover: Buffer;
  /** The pictured spine as a JPEG, where the book has one. */
  readonly spine?: Buffer;
  /** Where a spine-less book's Spine is cut from its cover. */
  readonly strip?: CoverStrip;
}

export type PublishResult = { readonly status: 'published' | 'unchanged' | 'metadata'; readonly hash: string };

/** The first 16 hex digits of the SHA-256 of a build's files: the Book_Version's name. */
export function buildHash(build: BookBuild): string {
  const h = createHash('sha256');
  const part = (name: string, body: Buffer | string | undefined) => {
    h.update(`${name}:${body === undefined ? -1 : body.length}:`);
    if (body !== undefined) h.update(body);
  };
  part('text', build.text === undefined ? undefined : JSON.stringify(build.text));
  part('cover', build.cover);
  part('spine', build.spine);
  part('strip', build.strip === undefined ? undefined : JSON.stringify(build.strip));
  return h.digest('hex').slice(0, 16);
}

function metaRow(meta: BookMeta) {
  return {
    title: meta.title,
    author: meta.author,
    surname: meta.surname,
    spineTitle: meta.spineTitle,
    year: meta.year,
    pages: meta.pages,
    readMinutes: meta.readMinutes,
    description: meta.description,
    chapters: meta.chapters ?? null,
    spineHeight: meta.spineHeight,
    cloth: meta.cloth,
    titleColour: meta.titleColour,
    searchText: searchTextOf(meta.title, meta.author),
  };
}

const sameMeta = (row: Record<string, unknown>, next: ReturnType<typeof metaRow>) =>
  (Object.keys(next) as (keyof typeof next)[]).every((k) => row[k] === next[k]);

/** The first and last Canonical_Page of each chapter, as the Reference_Implementation reads them (UI 45.1). */
export function chapterPages(text: BundledBook, level: 'chapter' | 'part' = 'chapter'): { from: number; to: number }[] {
  const pages = text.canonicalOffsets.length - 1;
  const chapters = text.headings.filter((h) => h.level === level);
  return chapters.map((heading, i) => {
    const from = locate(text.canonicalOffsets, heading.offset);
    const next = chapters[i + 1];
    return { from, to: next ? Math.max(from, locate(text.canonicalOffsets, next.offset) - 1) : pages };
  });
}

/** The text's automatic Checkpoints from the Shared_Core's Checkpoint_Engine, in page order. */
export function automaticCheckpoints(text: BundledBook): Checkpoint[] {
  return makeQuestions({ id: text.id, text: text.paragraphs.join(PARAGRAPH_SEPARATOR), canonicalOffsets: text.canonicalOffsets }).map(
    (q) => q.checkpoint,
  );
}

export interface PublishDeps {
  readonly db: Db;
  readonly store: ObjectStore;
  /** The CDN's base URL, without a trailing slash. */
  readonly cdnBase: string;
  readonly now: () => number;
}

export async function publishBook({ db, store, cdnBase, now }: PublishDeps, build: BookBuild): Promise<PublishResult> {
  const hash = buildHash(build);
  const meta = metaRow(build.meta);
  const [current] = await db.select().from(books).where(eq(books.id, build.meta.id));
  if (current?.currentVersion === hash) {
    if (sameMeta(current, meta)) return { status: 'unchanged', hash };
    await db.update(books).set(meta).where(eq(books.id, build.meta.id));
    return { status: 'metadata', hash };
  }

  // files first, under keys no reader is pointed at yet; a failure here leaves the old version served
  const prefix = `books/${build.meta.id}/${hash}`;
  const url = (name: string) => `${cdnBase}/${prefix}/${name}`;
  await store.put(`${prefix}/cover.jpg`, build.cover, { contentType: 'image/jpeg', cacheControl: IMMUTABLE });
  if (build.spine !== undefined)
    await store.put(`${prefix}/spine.jpg`, build.spine, { contentType: 'image/jpeg', cacheControl: IMMUTABLE });
  if (build.text !== undefined) {
    await store.put(`${prefix}/text.json`, JSON.stringify(build.text), { contentType: 'application/json', cacheControl: IMMUTABLE });
  }

  // then one switch: the version row and the Catalogue row together
  await db.transaction(async (tx) => {
    await tx
      .insert(books)
      .values({ id: build.meta.id, ...meta, currentVersion: null })
      .onConflictDoNothing();
    await tx
      .insert(bookVersions)
      .values({
        bookId: build.meta.id,
        hash,
        textUrl: build.text === undefined ? null : url('text.json'),
        coverUrl: url('cover.jpg'),
        spineUrl: build.spine === undefined ? null : url('spine.jpg'),
        strip: build.strip ?? null,
        chapters: build.text === undefined ? null : chapterPages(build.text),
        parts: build.text === undefined ? null : chapterPages(build.text, 'part'),
        publishedAt: now(),
      })
      .onConflictDoNothing();
    await tx
      .update(books)
      .set({ ...meta, currentVersion: hash })
      .where(eq(books.id, build.meta.id));
    // the text's own Checkpoints follow it; answers keep their ids where a question stays (`{book}:auto:{k}`)
    const auto = build.text === undefined ? [] : automaticCheckpoints(build.text);
    const ids = auto.map((c) => c.id);
    await tx
      .delete(checkpoints)
      .where(
        and(
          eq(checkpoints.bookId, build.meta.id),
          eq(checkpoints.automatic, true),
          ...(ids.length > 0 ? [notInArray(checkpoints.id, ids)] : []),
        ),
      );
    for (const c of auto) {
      const row = {
        bookId: c.bookId,
        page: c.page,
        question: c.question,
        answers: c.answers,
        rightIndex: c.rightIndex,
        explanation: c.explanation,
        answerPage: c.answerPage,
      };
      await tx
        .insert(checkpoints)
        .values({ id: c.id, ...row, automatic: true, createdAt: now() })
        .onConflictDoUpdate({ target: checkpoints.id, set: row });
    }
  });
  return { status: 'published', hash };
}
