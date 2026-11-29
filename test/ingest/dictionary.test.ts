import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { dictionary } from '../../src/db/schema';
import { countWords, isCandidate, lookUp, rank, sentenceAround } from '../../tools/dictionary/build';
import { importDictionary } from '../../tools/ingest/dictionary';
import { testApi } from '../support/api';
import { openTestDb, type TestDb } from '../support/db';

describe('Choosing the words worth looking up (decision I77)', () => {
  it('takes long words of one book, used rarely and not only as names', () => {
    const found = countWords([
      { id: 'a', text: 'The garret was dim. Raskolnikov climbed. raskolnikov? The garret again.' },
      { id: 'b', text: 'A lugubrious tune. Raskolnikov.' },
    ]);
    expect(isCandidate('lugubrious', found.get('lugubrious') ?? { count: 0, lower: 0, books: new Set(), sentence: '' })).toBe(true);
    // in two books, and mostly a name
    expect(isCandidate('raskolnikov', found.get('raskolnikov') ?? { count: 0, lower: 0, books: new Set(), sentence: '' })).toBe(false);
    // too short
    expect(isCandidate('garret', found.get('garret') ?? { count: 0, lower: 0, books: new Set(), sentence: '' })).toBe(false);
    expect(found.get('lugubrious')?.sentence).toBe('A lugubrious tune.');
  });

  it('cuts a long sentence around the word', () => {
    const text = `${'Long words go on. '.repeat(3)}${'x'.repeat(100)} lugubrious ${'y'.repeat(100)}.`;
    const s = sentenceAround(text, text.indexOf('lugubrious'));
    expect(s.length).toBeLessThanOrEqual(152);
    expect(s).toContain('lugubrious');
    expect(s.startsWith('…')).toBe(true);
  });

  it('defines an inflected form by its base word, and skips names and empty pages', async () => {
    const pages: Record<string, unknown[]> = {
      whispered: [{ word: 'whispered', pos: 'verb', senses: [{ glosses: ['simple past of whisper'], form_of: [{ word: 'whisper' }] }] }],
      whisper: [{ word: 'whisper', pos: 'verb', senses: [{ glosses: ['To speak softly.'], tags: ['literary'] }] }],
      raskolnikov: [{ word: 'Raskolnikov', pos: 'name', senses: [{ glosses: ['A surname'] }] }],
    };
    const fetchEntries = async (w: string) => (pages[w] ?? []) as never;
    expect(await lookUp('whispered', 'She whispered.', fetchEntries)).toEqual({
      word: 'whispered',
      pos: 'verb',
      definition: 'To speak softly.',
      context: 'She whispered.',
      hard: true,
    });
    expect(await lookUp('raskolnikov', '', fetchEntries)).toBeNull();
    expect(await lookUp('nowhere', '', fetchEntries)).toBeNull();
  });

  it('keeps the hard words first, then the longest', () => {
    const e = (word: string, hard: boolean) => ({ word, pos: 'noun', definition: 'd', context: 'c', hard });
    expect(rank([e('bbbbbbbb', false), e('aaaaaaa', true), e('ccccccccc', false)], 2).map((x) => x.word)).toEqual(['aaaaaaa', 'ccccccccc']);
  });
});

describe('Importing the dictionary (decision I77)', () => {
  let test: TestDb;
  beforeAll(async () => {
    test = await openTestDb();
    testApi(test);
  });
  afterAll(async () => {
    await test.close();
  });

  it('adds what is missing, keeps the hand-written entries, and adds nothing the second time', async () => {
    await test.db.insert(dictionary).values({ word: 'garret', pos: 'noun', definition: 'A room under the roof.', context: 'his room…' });
    const rows = [
      { word: 'Garret', pos: 'noun', definition: 'Wiktionary garret', context: 'x' },
      ...Array.from({ length: 1200 }, (_, i) => ({ word: `word${i}`, pos: 'noun', definition: `d${i}`, context: '' })),
    ];
    expect(await importDictionary(test.db, rows)).toBe(1200);
    expect(await importDictionary(test.db, rows)).toBe(0);
    const [garret] = await test.db.select().from(dictionary).where(eq(dictionary.word, 'garret'));
    expect(garret?.definition).toBe('A room under the roof.');
  });
});
