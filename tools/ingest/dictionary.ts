/**
 * The Wiktionary dictionary's import (decision I77): `tools/ingest/data/dictionary.json`, built by
 * `tools/dictionary/build.ts`, into the `dictionary` table. The Prototype's own entries, which the
 * catalogue import writes, keep their hand-written wording: an imported word never replaces one.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { sql } from 'drizzle-orm';

import type { Db } from '../../src/db/client';
import { dictionary } from '../../src/db/schema';

export interface DictionaryRow {
  readonly word: string;
  readonly pos: string;
  readonly definition: string;
  readonly context: string;
}

export const DICTIONARY_FILE = resolve(process.cwd(), 'tools/ingest/data/dictionary.json');
const BATCH = 500;

export function readDictionary(file = DICTIONARY_FILE): DictionaryRow[] {
  return JSON.parse(readFileSync(file, 'utf8')) as DictionaryRow[];
}

/** Adds the entries the table lacks, in batches; returns how many were new. Running it again adds none. */
export async function importDictionary(db: Db, rows: readonly DictionaryRow[]): Promise<number> {
  let added = 0;
  for (let i = 0; i < rows.length; i += BATCH) {
    const batch = rows.slice(i, i + BATCH).map((r) => ({ ...r, word: r.word.trim().toLowerCase() }));
    const inserted = await db.insert(dictionary).values(batch).onConflictDoNothing().returning({ word: dictionary.word });
    added += inserted.length;
  }
  return added;
}

/** How many entries the table holds, for the ingest's report. */
export async function dictionarySize(db: Db): Promise<number> {
  const [row] = await db.select({ n: sql<number>`count(*)::int` }).from(dictionary);
  return row?.n ?? 0;
}
