import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { buildText, sourceFileName, type TextSource } from '../../tools/ingest/text';

const APP = resolve(process.cwd(), 'vendor/cread');
const source = (id: string) => readFile(resolve(APP, 'src/books/generated', `${id}.json`), 'utf8').then((s) => JSON.parse(s) as unknown);
const gutenberg = (n: number) => readFile(resolve(APP, 'scripts/books-src', sourceFileName(n)), 'utf8');

// entries of the app's src/books/manifest.ts
const BOOKS: TextSource[] = [
  { id: 'amontillado', gutenbergId: 1063, pages: 12 },
  { id: 'reddeath', gutenbergId: 1064, pages: 10 },
  { id: 'wallpaper', gutenbergId: 1952, pages: 28 },
  { id: 'happyprince', gutenbergId: 902, pages: 64 },
];

describe('Ingest_Tool text step (Requirements 10.1, 10.2, 11.2)', () => {
  it.each(BOOKS)('builds $id exactly as the app’s bundled text', async (entry) => {
    const built = buildText(entry, await gutenberg(entry.gutenbergId));
    expect(built.ok).toBe(true);
    if (built.ok) expect(built.book).toEqual(await source(entry.id));
  });

  it('refuses a book whose pages fall outside the tolerance, saying how far', async () => {
    const built = buildText({ id: 'amontillado', gutenbergId: 1063, pages: 4000 }, await gutenberg(1063));
    expect(built.ok).toBe(false);
    if (!built.ok) expect(built.reason).toMatch(/^amontillado \(Gutenberg #1063, P = 4000\): /);
  });

  it('refuses a file that is not a Gutenberg book', () => {
    const built = buildText({ id: 'x', gutenbergId: 1, pages: 3 }, 'just some words');
    expect(built.ok).toBe(false);
    if (!built.ok) expect(built.reason).toContain('START OF THE PROJECT GUTENBERG');
  });
});
