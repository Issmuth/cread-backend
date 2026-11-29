/**
 * Word definitions from Wiktionary, as extracted by kaikki.org (decisions I77, I84): one JSON Lines file per
 * word, each line an entry with its part of speech and senses. A word's definition is the first sense
 * that is not just "form of"; an inflected form ("whispered") takes its base word's ("whisper").
 *
 * Wiktionary's text is CC BY-SA 4.0; the app credits it in Settings > About.
 */

/** Wiktionary's parts of speech the dictionary shows, and the words the card uses for them. */
export const POS: Readonly<Record<string, string>> = {
  noun: 'noun',
  verb: 'verb',
  adj: 'adjective',
  adv: 'adverb',
  intj: 'interjection',
  prep: 'preposition',
  conj: 'conjunction',
  pron: 'pronoun',
};

export interface WiktionarySense {
  glosses?: string[];
  tags?: string[];
  form_of?: { word: string }[];
}

export interface WiktionaryEntry {
  word: string;
  pos: string;
  senses?: WiktionarySense[];
}

export interface Definition {
  readonly pos: string;
  readonly definition: string;
  /** Some sense is tagged archaic, obsolete, dated, literary, rare, formal, poetic or dialectal. */
  readonly hard: boolean;
}

const HARD_TAGS = new Set(['archaic', 'obsolete', 'dated', 'literary', 'rare', 'formal', 'poetic', 'dialectal']);
const MAX_DEFINITION = 220;

/** The first sense with a gloss that is not just "form of", and its entry. */
function firstSense(entries: readonly WiktionaryEntry[]): { entry: WiktionaryEntry; sense: WiktionarySense } | null {
  for (const entry of entries) {
    if (!(entry.pos in POS)) continue;
    for (const sense of entry.senses ?? []) if ((sense.glosses?.length ?? 0) > 0 && (sense.form_of?.length ?? 0) === 0) return { entry, sense };
  }
  return null;
}

/** The base word an inflected form points to. */
function baseOf(entries: readonly WiktionaryEntry[]): string | null {
  for (const entry of entries) {
    if (!(entry.pos in POS)) continue;
    for (const sense of entry.senses ?? []) {
      const base = sense.form_of?.[0]?.word;
      if (base !== undefined) return base;
    }
  }
  return null;
}

/** The word's definition from its entries (and its base word's, for an inflected form); null when none. */
export async function defineFrom(
  word: string,
  entriesOf: (word: string) => Promise<readonly WiktionaryEntry[]>,
): Promise<Definition | null> {
  let entries = await entriesOf(word);
  let hit = firstSense(entries);
  if (hit === null) {
    const base = baseOf(entries);
    if (base === null || base.toLowerCase() === word) return null;
    entries = await entriesOf(base.toLowerCase());
    hit = firstSense(entries);
  }
  if (hit === null) return null;
  const tags = new Set(entries.flatMap((e) => (e.senses ?? []).flatMap((s) => s.tags ?? [])));
  const gloss = (hit.sense.glosses?.[0] ?? '').trim().replace(/\s+/g, ' ');
  if (gloss === '') return null;
  return {
    pos: POS[hit.entry.pos] ?? hit.entry.pos,
    definition: gloss.length > MAX_DEFINITION ? `${gloss.slice(0, MAX_DEFINITION - 3).trimEnd()}…` : gloss,
    hard: [...tags].some((t) => HARD_TAGS.has(t)),
  };
}

export const kaikkiUrl = (word: string): string =>
  `https://kaikki.org/dictionary/English/meaning/${encodeURIComponent(word[0] ?? '')}/${encodeURIComponent(word.slice(0, 2))}/${encodeURIComponent(word)}.jsonl`;

/** Parses a kaikki.org JSON Lines file; an empty body is a word Wiktionary has no page for. */
export function parseEntries(body: string): WiktionaryEntry[] {
  return body
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as WiktionaryEntry);
}

/** What the WordRepo asks of the dictionary's source for a word it has not stored yet. */
export interface WordSource {
  /** The definition, null when Wiktionary has none; rejects when the source cannot be reached. */
  define(word: string): Promise<Definition | null>;
}

/** kaikki.org over HTTP: a missing page (404) is "no definition", any other failure rejects. */
export function kaikkiWords(fetchImpl: typeof fetch = fetch, timeoutMs = 5000): WordSource {
  const entriesOf = async (word: string): Promise<WiktionaryEntry[]> => {
    const res = await fetchImpl(kaikkiUrl(word), { headers: { 'user-agent': 'cread-dictionary' }, signal: AbortSignal.timeout(timeoutMs) });
    if (res.status === 404) return [];
    if (!res.ok) throw new Error(`the dictionary source answered ${res.status}`);
    return parseEntries(await res.text());
  };
  return { define: (word) => defineFrom(word, entriesOf) };
}

const MISS_DAY_MS = 86_400_000;
const MISSES_KEPT = 10_000;

/**
 * Remembers the words the source has no definition for, for a day, so a reader pressing a name or a typo
 * again does not ask again; a lookup that finds nothing rolls its transaction back, so the table cannot
 * hold the miss. Definitions are kept in the `dictionary` table instead.
 */
export function rememberMisses(source: WordSource, now: () => number): WordSource {
  const misses = new Map<string, number>();
  return {
    async define(word) {
      const at = misses.get(word);
      if (at !== undefined && now() - at < MISS_DAY_MS) return null;
      const found = await source.define(word);
      if (found === null) {
        misses.set(word, now());
        while (misses.size > MISSES_KEPT) misses.delete(misses.keys().next().value as string);
      } else misses.delete(word);
      return found;
    },
  };
}
