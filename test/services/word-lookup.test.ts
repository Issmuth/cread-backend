import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { dictionary } from '../../src/db/schema';
import { kaikkiWords, rememberMisses, type Definition, type WordSource } from '../../src/storage/wiktionary';
import { testApi, type TestApi } from '../support/api';
import { openTestDb, truncateAll, type TestDb } from '../support/db';

describe('Wiktionary through kaikki.org (decision I84)', () => {
  const page = (lines: unknown[]) => new Response(lines.map((l) => JSON.stringify(l)).join('\n'), { status: 200 });

  it('defines a word by its first real sense, an inflected form by its base word, and none for a missing page', async () => {
    const asked: string[] = [];
    const fake = (async (url: string) => {
      asked.push(url);
      if (url.endsWith('/whispered.jsonl')) return page([{ word: 'whispered', pos: 'verb', senses: [{ glosses: ['past of whisper'], form_of: [{ word: 'whisper' }] }] }]);
      if (url.endsWith('/whisper.jsonl')) return page([{ word: 'whisper', pos: 'verb', senses: [{ glosses: ['To speak softly.'] }] }]);
      if (url.endsWith('/broken.jsonl')) return new Response('', { status: 503 });
      return new Response('', { status: 404 });
    }) as typeof fetch;
    const source = kaikkiWords(fake);
    expect(await source.define('whispered')).toEqual({ pos: 'verb', definition: 'To speak softly.', hard: false });
    expect(asked[0]).toBe('https://kaikki.org/dictionary/English/meaning/w/wh/whispered.jsonl');
    expect(await source.define('zzzz')).toBeNull();
    await expect(source.define('broken')).rejects.toThrow('503');
  });
});

describe('Looking up any word (decision I84)', () => {
  let test: TestDb;
  let api: TestApi;
  let token: string;
  const asked: string[] = [];
  let reachable = true;
  const source: WordSource = {
    async define(word): Promise<Definition | null> {
      asked.push(word);
      if (!reachable) throw new Error('offline');
      return word === 'lugubrious' ? { pos: 'adjective', definition: 'Gloomy, mournful.', hard: false } : null;
    },
  };

  beforeAll(async () => {
    test = await openTestDb();
    api = testApi(test, { words: rememberMisses(source, () => 0) });
  });
  afterAll(async () => {
    await test.close();
  });
  beforeEach(async () => {
    await truncateAll(test);
    await api.reset();
    asked.length = 0;
    reachable = true;
    token = await api.signUp('ada@example.com');
  });

  const lookup = (word: string) => api.rpc('word', 'lookup', [word], { token });

  it('defines a word the table lacks from the source once, then from the table', async () => {
    expect((await lookup(' Lugubrious ')).body).toEqual({ ok: true, value: { word: 'lugubrious', pos: 'adjective', definition: 'Gloomy, mournful.', context: '' } });
    expect((await lookup('lugubrious')).body).toMatchObject({ ok: true });
    expect(asked).toEqual(['lugubrious']);
  });

  it('remembers a word with no definition, and asks only for what could be a word', async () => {
    expect((await lookup('qwxz')).status).toBe(404);
    expect((await lookup('qwxz')).status).toBe(404);
    expect((await lookup('42!')).status).toBe(404);
    expect(asked).toEqual(['qwxz']);
    // a remembered miss is no entry of the dictionary
    expect((await api.rpc<unknown[]>('word', 'dictionary', [], { token })).body).toEqual({ ok: true, value: [] });
  });

  it('answers unavailable while the source cannot be reached, and keeps nothing', async () => {
    reachable = false;
    expect((await lookup('lugubrious')).status).toBe(503);
    expect(await test.db.select().from(dictionary).where(eq(dictionary.word, 'lugubrious'))).toEqual([]);
  });
});
