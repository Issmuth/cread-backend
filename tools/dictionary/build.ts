/**
 * Builds `tools/ingest/data/dictionary.json` from Wiktionary, as extracted by kaikki.org (decision I77):
 * the words worth looking up in the books Cread publishes, each with its part of speech, its first sense
 * (an inflected form takes its base word's) and the sentence it stands in. Run it when the books change:
 *
 *   npx tsx tools/dictionary/build.ts
 *
 * A word is a candidate when it appears in one book only, at most 3 times, at least once in lower case
 * (so names are left out), and has 7 letters or more. Wiktionary's tags then rank the candidates: words
 * marked archaic, obsolete, dated, literary, rare, formal, poetic or dialectal first, then the longest;
 * the best 2,500 are kept, so the Reader_Screen marks the words a reader may not know rather than all.
 *
 * kaikki.org serves one file per word; responses are cached in the system's temp folder, so a re-run
 * fetches only what is new. Wiktionary's text is CC BY-SA 4.0 (and GFDL): `tools/ingest/data/LICENSE.md`.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { defineFrom, kaikkiUrl, parseEntries, type WiktionaryEntry } from '../../src/storage/wiktionary';

const BOOKS = resolve(process.cwd(), 'vendor/cread/src/books/generated');
const OUT = resolve(process.cwd(), 'tools/ingest/data/dictionary.json');
const CACHE = join(tmpdir(), 'cread-kaikki');
const KEEP = 2500;
const CONCURRENCY = 4;

export interface BuiltEntry {
  readonly word: string;
  readonly pos: string;
  readonly definition: string;
  readonly context: string;
}

interface Found {
  count: number;
  lower: number;
  books: Set<string>;
  /** The first sentence it stands in. */
  sentence: string;
}

/** The sentence around `at` in `text`, at most 160 characters. */
export function sentenceAround(text: string, at: number): string {
  let start = at;
  while (start > 0 && !/[.!?\n]/.test(text[start - 1] ?? '')) start--;
  let end = at;
  while (end < text.length && !/[.!?\n]/.test(text[end] ?? '')) end++;
  const s = text.slice(start, Math.min(text.length, end + 1)).trim().replace(/\s+/g, ' ');
  if (s.length <= 160) return s;
  const from = Math.max(0, at - start - 70);
  return `…${s.slice(from, from + 150).trim()}…`;
}

export function countWords(books: readonly { id: string; text: string }[]): Map<string, Found> {
  const found = new Map<string, Found>();
  for (const book of books)
    for (const m of book.text.matchAll(/[A-Za-z]+/g)) {
      const word = m[0];
      const key = word.toLowerCase();
      let f = found.get(key);
      if (f === undefined) {
        f = { count: 0, lower: 0, books: new Set(), sentence: sentenceAround(book.text, m.index ?? 0) };
        found.set(key, f);
      }
      f.count++;
      f.books.add(book.id);
      if (word === key) f.lower++;
    }
  return found;
}

export const isCandidate = (word: string, f: Found): boolean => word.length >= 7 && f.books.size === 1 && f.count <= 3 && f.lower > 0;

async function entriesOf(word: string): Promise<WiktionaryEntry[]> {
  const file = join(CACHE, `${word}.jsonl`);
  let body: string;
  if (existsSync(file)) body = readFileSync(file, 'utf8');
  else {
    const res = await fetch(kaikkiUrl(word), { headers: { 'user-agent': 'cread-dictionary-build' } });
    // only a page or its absence is kept: a passing server error is tried again on the next run
    if (res.status !== 200 && res.status !== 404) throw new Error(`kaikki.org answered ${res.status}`);
    body = res.status === 200 ? await res.text() : '';
    writeFileSync(file, body);
  }
  return parseEntries(body);
}

export interface Scored extends BuiltEntry {
  readonly hard: boolean;
}

/** The entry for a word from Wiktionary, its base word's sense for an inflected form; null when none. */
export async function lookUp(
  word: string,
  sentence: string,
  fetchEntries: (w: string) => Promise<readonly WiktionaryEntry[]> = entriesOf,
): Promise<Scored | null> {
  const found = await defineFrom(word, fetchEntries);
  return found === null ? null : { word, pos: found.pos, definition: found.definition, context: sentence, hard: found.hard };
}

/** Hard words first, then the longest, then alphabetical; the best `keep`. */
export function rank(entries: readonly Scored[], keep = KEEP): BuiltEntry[] {
  return [...entries]
    .sort((a, b) => Number(b.hard) - Number(a.hard) || b.word.length - a.word.length || a.word.localeCompare(b.word))
    .slice(0, keep)
    .map(({ word, pos, definition, context }) => ({ word, pos, definition, context }))
    .sort((a, b) => a.word.localeCompare(b.word));
}

async function main(): Promise<void> {
  mkdirSync(CACHE, { recursive: true });
  const books = readdirSync(BOOKS)
    .filter((f) => f.endsWith('.json'))
    .map((f) => {
      const book = JSON.parse(readFileSync(join(BOOKS, f), 'utf8')) as { id: string; paragraphs: string[] };
      return { id: book.id, text: book.paragraphs.join('\n') };
    });
  const candidates = [...countWords(books)].filter(([word, f]) => isCandidate(word, f));
  process.stdout.write(`${candidates.length} candidates from ${books.length} books\n`);
  const found: Scored[] = [];
  let next = 0;
  let done = 0;
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      while (next < candidates.length) {
        const [word, f] = candidates[next++] ?? ['', null];
        if (f === null) continue;
        try {
          const entry = await lookUp(word, f.sentence);
          if (entry !== null) found.push(entry);
        } catch (error) {
          process.stderr.write(`${word}: ${error instanceof Error ? error.message : String(error)}\n`);
        }
        if (++done % 250 === 0) process.stdout.write(`${done}/${candidates.length}, ${found.length} with a sense\n`);
      }
    }),
  );
  const kept = rank(found);
  writeFileSync(OUT, `${JSON.stringify(kept, null, 1)}\n`);
  process.stdout.write(`kept ${kept.length} of ${found.length} (${found.filter((e) => e.hard).length} tagged hard) in ${OUT}\n`);
}

if (process.argv[1]?.replaceAll('\\', '/').endsWith('tools/dictionary/build.ts')) void main();
