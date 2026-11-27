/**
 * The Ingest_Tool's art step against the app's own output (Requirement 10.3; decision I36): strips for
 * all 64 bundled covers beside `coverStrips.ts`, and covers cut from the user's photographs beside
 * `assets/covers` when those photographs are present (they live outside the repositories).
 */
import { existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';

import type { CoverStrip } from '@core/domain';
import { spineWidth } from '@core/engines/bookArt';
import sharp from 'sharp';
import { beforeAll, describe, expect, it } from 'vitest';

import { contrast, coverStrip, cut, jpegAtHeight, loadRgb, trimFull, type Box } from '../../tools/ingest/art';

const APP = resolve(process.cwd(), 'vendor/cread');
const PHOTOS = resolve(process.cwd(), '../book covers');

const channelDelta = (a: string, b: string) =>
  Math.max(...[1, 3, 5].map((i) => Math.abs(parseInt(a.slice(i, i + 2), 16) - parseInt(b.slice(i, i + 2), 16))));
const rgbOf = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number];

interface Row {
  readonly key: string;
  readonly got: CoverStrip;
  readonly want: CoverStrip;
}

let rows: Row[] = [];

beforeAll(async () => {
  const books = await readFile(`${APP}/src/data/mock/seed/books.ts`, 'utf8');
  const heights = new Map([...books.matchAll(/^ {2}(\w+): \{ t: .*?, h: (\d+)/gm)].map((m) => [m[1] ?? '', Number(m[2])]));
  const pages = new Map(
    [...books.matchAll(/^ {2}(\w+): \[(?:'[^']*'|"[^"]*"), (?:'[^']*'|"[^"]*"), -?\d+, (\d+),/gm)].map((m) => [m[1] ?? '', Number(m[2])]),
  );
  const strips = await readFile(`${APP}/src/data/assets/coverStrips.ts`, 'utf8');
  const want = new Map(
    [...strips.matchAll(/^ {2}(\w+): (\{.*\}),$/gm)].map((m) => [
      m[1] ?? '',
      JSON.parse((m[2] ?? '').replace(/(\w+):/g, '"$1":').replace(/'/g, '"')) as CoverStrip,
    ]),
  );
  const files = (await readdir(`${APP}/assets/covers`)).filter((f) => f.endsWith('.jpg'));
  rows = await Promise.all(
    files.map(async (f) => {
      const key = f.slice(0, -4);
      const h = heights.get(key) ?? 140;
      const p = pages.get(key);
      const w = p === undefined ? 30 : spineWidth(p);
      const got = await coverStrip(await loadRgb(resolve(APP, 'assets/covers', f)), w, h, key);
      const expected = want.get(key);
      if (expected === undefined) throw new Error(`no strip for ${key} in coverStrips.ts`);
      return { key, got, want: expected };
    }),
  );
}, 600_000);

describe('Cover_Strips beside coverStrips.ts (decision I36)', () => {
  it('covers all 64 books', () => {
    expect(rows).toHaveLength(64);
  });

  it('agrees on every label and aspect', () => {
    for (const r of rows) expect([r.key, Boolean(r.got.label), r.got.aspect]).toEqual([r.key, Boolean(r.want.label), r.want.aspect]);
  });

  it('picks the same window for at least 60, and one within 0.03 for every book', () => {
    const exact = rows.filter((r) => r.got.x === r.want.x && r.got.y === r.want.y && r.got.zoom === r.want.zoom);
    expect(exact.length).toBeGreaterThanOrEqual(60);
    for (const r of rows) {
      expect([r.key, Math.abs(r.got.x - r.want.x) <= 0.03, Math.abs(r.got.y - r.want.y) <= 0.03]).toEqual([r.key, true, true]);
    }
  });

  it('gives the window’s cloth within 4 levels a channel', () => {
    for (const r of rows) expect([r.key, channelDelta(r.got.cloth, r.want.cloth) <= 4]).toEqual([r.key, true]);
  });

  it('inks within 16 levels for most books, and always a readable ink or a label', () => {
    expect(rows.filter((r) => channelDelta(r.got.ink, r.want.ink) <= 16).length).toBeGreaterThanOrEqual(48);
    for (const r of rows)
      expect([r.key, Boolean(r.got.label) || contrast(rgbOf(r.got.cloth), rgbOf(r.got.ink)) >= 3]).toEqual([r.key, true]);
  });
});

/** Book table entries of build-spines.py for three kinds of source. */
const CUTS: { key: string; file: string; cover: Box | 'full' }[] = [
  { key: 'crime', file: 'crime and punishment.jpg', cover: [1382, 0, 2460, 1668] },
  { key: 'annakarenina', file: 'ana-karenina.webp', cover: [480, null, 782, null] },
  { key: 'bovary', file: 'madame-bovary.jpg', cover: 'full' },
];

describe.runIf(existsSync(PHOTOS))('covers cut from the photographs beside assets/covers', () => {
  it.each(CUTS)('cuts $key to the app’s cover size', async ({ key, file, cover }) => {
    const source = await loadRgb(resolve(PHOTOS, file));
    const image = cover === 'full' ? trimFull(source) : cut(source, cover);
    const ours = await sharp(await jpegAtHeight(image, 86)).metadata();
    const theirs = await sharp(resolve(APP, 'assets/covers', `${key}.jpg`)).metadata();
    expect([ours.width, ours.height]).toEqual([theirs.width, theirs.height]);
  });
});
