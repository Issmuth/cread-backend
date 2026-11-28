/**
 * The Ingest_Tool's first run (Requirements 9.5, 10.6): the Cread_App's catalogue, read from its export
 * (`scripts/generated/catalogue.json`, decision I31), its bundled covers and photographed spines
 * (`assets/covers`, `assets/spines`) and the Gutenberg sources of its bundled texts
 * (`scripts/books-src`), all from local disk. Each book is published as a Book_Version; the drawers,
 * featured shelves and first-book options are replaced together in one transaction.
 */
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import type { ContentVariant, DictionaryEntry, DrawerId, Hex, HuntLine, PublicPlace, Seal } from '@core/domain';
import { spineWidth } from '@core/engines/bookArt';

import type { DrawerEntry } from '../../src/db/schema';
import { dictionary, drawers, featured, firstBooks, hunts, sealDefs, venues } from '../../src/db/schema';
import { huntLineId } from '../../src/db/queries/hunt';
import { coverStrip, loadRgb } from './art';
import { publishBook, type PublishDeps, type PublishResult } from './publish';
import { buildText, sourceFileName } from './text';

/** The shape of the app's `scripts/generated/catalogue.json`. */
export interface CatalogueExport {
  readonly books: readonly {
    readonly id: string;
    readonly title: string;
    readonly author: string;
    readonly surname: string;
    readonly year: number;
    readonly pages: number;
    readonly readMinutes: number;
    readonly description: string;
    readonly chapters?: number;
    readonly spineTitle: string;
    readonly spineHeight: number;
    readonly colours: readonly [Hex, Hex];
    readonly pictured: boolean;
  }[];
  readonly drawers: readonly { readonly id: DrawerId; readonly variant: ContentVariant; readonly entries: readonly DrawerEntry[] }[];
  readonly featured: readonly { readonly variant: ContentVariant; readonly theme: string; readonly bookIds: readonly string[] }[];
  readonly firstBooks: readonly { readonly variant: ContentVariant; readonly bookIds: readonly string[] }[];
  readonly bundled: readonly { readonly id: string; readonly gutenbergId: number; readonly pages: number }[];
  readonly seals: readonly Omit<Seal, 'progress' | 'pressed'>[];
  readonly hunt: readonly Omit<HuntLine, 'found'>[];
  readonly dictionary: readonly DictionaryEntry[];
  readonly venues: readonly PublicPlace[];
}

/**
 * The week the app's featured shelves start: a Monday before both the real date and the Demo_Date, so
 * the shelf shows from the first run until a curated week replaces it (decision I37).
 */
export const FEATURED_SINCE = '2026-01-05';

export interface ImportReport {
  readonly published: string[];
  readonly unchanged: string[];
  readonly metadata: string[];
  /** Books refused with the reason; their earlier version, if any, stays served. */
  readonly refused: { readonly id: string; readonly reason: string }[];
}

export interface ImportOptions {
  /** The app's checkout (the backend's `vendor/cread`). */
  readonly appRoot: string;
  /** Only these books; every book when absent. The shelves are imported either way. */
  readonly only?: readonly string[];
  readonly log?: (line: string) => void;
}

export async function readExport(appRoot: string): Promise<CatalogueExport> {
  return JSON.parse(await readFile(resolve(appRoot, 'scripts/generated/catalogue.json'), 'utf8')) as CatalogueExport;
}

export async function importCatalogue(deps: PublishDeps, options: ImportOptions): Promise<ImportReport> {
  const data = await readExport(options.appRoot);
  const log = options.log ?? (() => undefined);
  const bundled = new Map(data.bundled.map((b) => [b.id, b]));
  const report: ImportReport = { published: [], unchanged: [], metadata: [], refused: [] };

  for (const book of data.books) {
    if (options.only !== undefined && !options.only.includes(book.id)) continue;
    const coverPath = resolve(options.appRoot, 'assets/covers', `${book.id}.jpg`);
    const cover = await readFile(coverPath);
    const spine = book.pictured ? await readFile(resolve(options.appRoot, 'assets/spines', `${book.id}.jpg`)) : undefined;
    const strip = book.pictured ? undefined : await coverStrip(await loadRgb(cover), spineWidth(book.pages), book.spineHeight, book.id);

    const entry = bundled.get(book.id);
    let text;
    if (entry !== undefined) {
      const raw = await readFile(resolve(options.appRoot, 'scripts/books-src', sourceFileName(entry.gutenbergId)), 'utf8');
      const built = buildText(entry, raw);
      if (!built.ok) {
        report.refused.push({ id: book.id, reason: built.reason });
        log(`refused ${built.reason}`);
        continue;
      }
      text = built.book;
    }

    const result: PublishResult = await publishBook(deps, {
      meta: {
        id: book.id,
        title: book.title,
        author: book.author,
        surname: book.surname,
        spineTitle: book.spineTitle,
        year: book.year,
        pages: book.pages,
        readMinutes: book.readMinutes,
        description: book.description,
        ...(book.chapters !== undefined ? { chapters: book.chapters } : {}),
        spineHeight: book.spineHeight,
        cloth: book.colours[0],
        titleColour: book.colours[1],
      },
      cover,
      ...(spine !== undefined ? { spine } : {}),
      ...(strip !== undefined ? { strip } : {}),
      ...(text !== undefined ? { text } : {}),
    });
    report[result.status].push(book.id);
    log(`${result.status.padEnd(9)} ${book.id} ${result.hash}`);
  }

  // the shelves name catalogue books, so they follow the books
  await deps.db.transaction(async (tx) => {
    await tx.delete(drawers);
    await tx.insert(drawers).values(data.drawers.map((d) => ({ id: d.id, variant: d.variant, entries: [...d.entries] })));
    await tx.delete(featured);
    await tx
      .insert(featured)
      .values(data.featured.map((f) => ({ variant: f.variant, week: FEATURED_SINCE, theme: f.theme, bookIds: [...f.bookIds] })));
    await tx.delete(firstBooks);
    await tx.insert(firstBooks).values(data.firstBooks.map((f) => ({ variant: f.variant, bookIds: [...f.bookIds] })));
    await tx.delete(sealDefs);
    await tx.insert(sealDefs).values(data.seals.map((seal, position) => ({ ...seal, position })));
    // the curated hunt, from the first week; later weeks carry it forward until a new one is curated (decision I55)
    const lines = data.hunt.map((l) => ({ ...l, id: huntLineId(FEATURED_SINCE, l.id) }));
    await tx.insert(hunts).values({ week: FEATURED_SINCE, lines }).onConflictDoUpdate({ target: hunts.week, set: { lines } });
    // the Prototype's dictionary and venues until a dataset and a places service are chosen (decision I59)
    for (const entry of data.dictionary) {
      const row = { word: entry.word.trim().toLowerCase(), pos: entry.pos, definition: entry.definition, context: entry.context };
      await tx.insert(dictionary).values(row).onConflictDoUpdate({ target: dictionary.word, set: row });
    }
    await tx.delete(venues);
    if (data.venues.length > 0) await tx.insert(venues).values([...data.venues]);
  });
  return report;
}
