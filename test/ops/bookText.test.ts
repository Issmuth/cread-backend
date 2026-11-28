import { describe, expect, it } from 'vitest';

import { RETRY_FAILED_TEXT_MS, sharedTextFetcher } from '../../src/storage/bookText';

describe('Book texts from the CDN (decision I75)', () => {
  it('shares one fetch between calls that ask at once, then keeps the text', async () => {
    let fetches = 0;
    const get = sharedTextFetcher(async (url) => {
      fetches += 1;
      await new Promise((r) => setTimeout(r, 5));
      return { id: url };
    });
    const books = await Promise.all([get('a'), get('a'), get('a')]);
    expect(books.map((b) => b.id)).toEqual(['a', 'a', 'a']);
    await get('a');
    expect(fetches).toBe(1);
  });

  it('answers a failure again without fetching for 30 seconds, then tries once more', async () => {
    let t = 0;
    let fetches = 0;
    let up = false;
    const get = sharedTextFetcher(
      async () => {
        fetches += 1;
        if (!up) throw new Error('cdn down');
        return { id: 'a' };
      },
      12,
      () => t,
    );
    await expect(get('a')).rejects.toThrow('cdn down');
    await expect(get('a')).rejects.toThrow('cdn down');
    expect(fetches).toBe(1);
    up = true;
    t = RETRY_FAILED_TEXT_MS;
    expect((await get('a')).id).toBe('a');
    expect(fetches).toBe(2);
  });

  it('keeps only the most recent texts', async () => {
    let fetches = 0;
    const get = sharedTextFetcher(async (url) => (fetches++, { id: url }), 2);
    for (const url of ['a', 'b', 'c', 'a']) await get(url);
    expect(fetches).toBe(4);
  });
});
