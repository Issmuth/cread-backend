/**
 * The art step of the Ingest_Tool (Requirement 10.3), ported from the app's `scripts/build-spines.py`
 * with every constant kept: covers and spines cut from source images by the boxes of the book table
 * (trimmed to the book on a white ground where a box leaves the rows open), and the Cover_Strip a
 * spine-less book's Spine is cut from: the plainest window at either edge, its median colour, a title
 * ink from the cover's own palette, and whether the title needs a label.
 *
 * Pillow's bicubic resize is ported exactly (`Resample.c`), so the analysis sees the script's own pixels;
 * its median-cut quantizer is re-implemented, and strips agree with the app's `coverStrips.ts` within
 * the tolerances of decision I36.
 */
import type { CoverStrip } from '@core/domain';
import sharp from 'sharp';

/** An RGB image in memory, 3 bytes a pixel, rows top to bottom. */
export interface Rgb {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
}

type Colour = readonly [number, number, number];

/** The height covers and spines are written at. */
export const HEIGHT = 600;

// ---- loading, cutting and writing -------------------------------------------------------------

export async function loadRgb(input: string | Buffer): Promise<Rgb> {
  const { data, info } = await sharp(input, { failOn: 'none' })
    .flatten({ background: '#ffffff' })
    .toColourspace('srgb')
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height, data: new Uint8Array(data) };
}

/** Pillow's bicubic filter (a = -0.5), support 2. */
function bicubic(x: number): number {
  const a = -0.5;
  const t = Math.abs(x);
  if (t < 1) return ((a + 2) * t - (a + 3)) * t * t + 1;
  if (t < 2) return (((t - 5) * t + 8) * t - 4) * a;
  return 0;
}

/** Pillow's 8-bit fixed point: coefficients and sums carry 22 fraction bits (`Resample.c`). */
const PRECISION_BITS = 32 - 8 - 2;

/** Pillow's `precompute_coeffs` and `normalize_coeffs_8bpc` for one axis. */
function coefficients(inSize: number, outSize: number): { bounds: Int32Array; kk: Int32Array; ksize: number } {
  const scale = inSize / outSize;
  const filterscale = Math.max(scale, 1);
  const support = 2 * filterscale;
  const ksize = Math.ceil(support) * 2 + 1;
  const bounds = new Int32Array(outSize * 2);
  const kk = new Int32Array(outSize * ksize);
  const pre = new Float64Array(ksize);
  for (let xx = 0; xx < outSize; xx += 1) {
    const center = (xx + 0.5) * scale;
    const ss = 1 / filterscale;
    let xmin = Math.trunc(center - support + 0.5);
    if (xmin < 0) xmin = 0;
    let xmax = Math.trunc(center + support + 0.5);
    if (xmax > inSize) xmax = inSize;
    xmax -= xmin;
    let ww = 0;
    pre.fill(0);
    for (let x = 0; x < xmax; x += 1) {
      const w = bicubic((x + xmin - center + 0.5) * ss);
      pre[x] = w;
      ww += w;
    }
    for (let x = 0; x < xmax; x += 1) {
      const k = ww !== 0 ? (pre[x] ?? 0) / ww : (pre[x] ?? 0);
      kk[xx * ksize + x] = k < 0 ? Math.trunc(-0.5 + k * (1 << PRECISION_BITS)) : Math.trunc(0.5 + k * (1 << PRECISION_BITS));
    }
    bounds[xx * 2] = xmin;
    bounds[xx * 2 + 1] = xmax;
  }
  return { bounds, kk, ksize };
}

const clip8 = (v: number): number => (v >= 1 << (PRECISION_BITS + 8) ? 255 : v <= 0 ? 0 : Math.floor(v / (1 << PRECISION_BITS)));

/**
 * Pillow's `Image.resize` with its default bicubic filter, ported from `Resample.c` so the detail maps
 * and palettes are the script's own: a horizontal pass then a vertical one, in 8-bit fixed point.
 */
export async function resize(im: Rgb, width: number, height: number): Promise<Rgb> {
  let cur = im;
  if (width !== cur.width) {
    const { bounds, kk, ksize } = coefficients(cur.width, width);
    const out = new Uint8Array(width * cur.height * 3);
    for (let y = 0; y < cur.height; y += 1) {
      for (let xx = 0; xx < width; xx += 1) {
        const xmin = bounds[xx * 2] ?? 0;
        const xmax = bounds[xx * 2 + 1] ?? 0;
        for (let c = 0; c < 3; c += 1) {
          let ss = 1 << (PRECISION_BITS - 1);
          for (let x = 0; x < xmax; x += 1) ss += (cur.data[(y * cur.width + x + xmin) * 3 + c] ?? 0) * (kk[xx * ksize + x] ?? 0);
          out[(y * width + xx) * 3 + c] = clip8(ss);
        }
      }
    }
    cur = { width, height: cur.height, data: out };
  }
  if (height !== cur.height) {
    const { bounds, kk, ksize } = coefficients(cur.height, height);
    const out = new Uint8Array(cur.width * height * 3);
    for (let yy = 0; yy < height; yy += 1) {
      const ymin = bounds[yy * 2] ?? 0;
      const ymax = bounds[yy * 2 + 1] ?? 0;
      for (let x = 0; x < cur.width; x += 1) {
        for (let c = 0; c < 3; c += 1) {
          let ss = 1 << (PRECISION_BITS - 1);
          for (let y = 0; y < ymax; y += 1) ss += (cur.data[((y + ymin) * cur.width + x) * 3 + c] ?? 0) * (kk[yy * ksize + y] ?? 0);
          out[(yy * cur.width + x) * 3 + c] = clip8(ss);
        }
      }
    }
    cur = { width: cur.width, height, data: out };
  }
  return cur;
}

export function crop(im: Rgb, x0: number, y0: number, x1: number, y1: number): Rgb {
  const width = x1 - x0;
  const height = y1 - y0;
  const data = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    const from = ((y0 + y) * im.width + x0) * 3;
    data.set(im.data.subarray(from, from + width * 3), y * width * 3);
  }
  return { width, height, data };
}

function transpose(im: Rgb): Rgb {
  const data = new Uint8Array(im.data.length);
  for (let y = 0; y < im.height; y += 1) {
    for (let x = 0; x < im.width; x += 1) {
      const from = (y * im.width + x) * 3;
      const to = (x * im.height + y) * 3;
      data[to] = im.data[from] ?? 0;
      data[to + 1] = im.data[from + 1] ?? 0;
      data[to + 2] = im.data[from + 2] ?? 0;
    }
  }
  return { width: im.height, height: im.width, data };
}

const pixel = (im: Rgb, x: number, y: number): Colour => {
  const i = (y * im.width + x) * 3;
  return [im.data[i] ?? 0, im.data[i + 1] ?? 0, im.data[i + 2] ?? 0];
};

/** Not the white ground (nor its faint shadow). */
const isInk = (px: Colour): boolean => Math.min(px[0], px[1], px[2]) < 190;

/** The first and last rows in which most of [x0, x1) is the book rather than the white ground. */
export function trimRows(im: Rgb, x0: number, x1: number): [number, number] {
  const w = x1 - x0;
  const step = Math.max(1, Math.floor(w / 40));
  const samples: number[] = [];
  for (let x = 0; x < w; x += step) samples.push(x);
  const rows: number[] = [];
  for (let y = 0; y < im.height; y += 1) {
    let n = 0;
    for (const x of samples) if (isInk(pixel(im, x0 + x, y))) n += 1;
    if (n > 0.85 * samples.length) rows.push(y);
  }
  return rows.length > 0 ? [rows[0] ?? 0, (rows[rows.length - 1] ?? 0) + 1] : [0, im.height];
}

/** A lone cover with the white ground around it trimmed. */
export function trimFull(im: Rgb): Rgb {
  const [y0, y1] = trimRows(im, Math.floor(im.width / 4), Math.floor((im.width * 3) / 4));
  const t = transpose(im);
  const [x0, x1] = trimRows(t, y0 + Math.floor((y1 - y0) / 4), y0 + Math.floor(((y1 - y0) * 3) / 4));
  // a pale cover reads as ground; keep it whole rather than cut into it
  if (x1 - x0 < 0.8 * im.width || y1 - y0 < 0.8 * im.height) return im;
  return crop(im, x0, y0, x1, y1);
}

/** A box `(left, top, right, bottom)`; a null top or bottom is trimmed to the book on a white ground. */
export type Box = readonly [number, number | null, number, number | null];

export function cut(im: Rgb, box: Box): Rgb {
  const [x0, top, x1, bottom] = box;
  let y0 = top;
  let y1 = bottom;
  if (y0 === null || y1 === null) {
    const [t0, t1] = trimRows(im, x0, x1);
    y0 ??= t0;
    y1 ??= t1;
  }
  return crop(im, x0, y0, x1, y1);
}

/** A JPEG `HEIGHT` px tall, as the app's assets are written (quality 86 for covers, 88 for spines). */
export async function jpegAtHeight(im: Rgb, quality: number): Promise<Buffer> {
  const w = Math.max(1, Math.round((im.width * HEIGHT) / im.height));
  return sharp(Buffer.from(im.data), { raw: { width: im.width, height: im.height, channels: 3 } })
    .resize(w, HEIGHT, { fit: 'fill', kernel: 'lanczos3' })
    .jpeg({ quality, progressive: true, mozjpeg: true })
    .toBuffer();
}

// ---- colour ----------------------------------------------------------------------------------

export function luminance(c: Colour): number {
  const lin = (v: number) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
}

export function contrast(a: Colour, b: Colour): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return ((hi ?? 0) + 0.05) / ((lo ?? 0) + 0.05);
}

/** `colorsys.rgb_to_hsv` saturation of a 0..255 colour. */
function saturation(c: Colour): number {
  const max = Math.max(...c);
  const min = Math.min(...c);
  return max === 0 ? 0 : (max - min) / max;
}

function rgbToHls(c: Colour): [number, number, number] {
  const [r, g, b] = c.map((v) => v / 255) as [number, number, number];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (min + max) / 2;
  if (min === max) return [0, l, 0];
  const s = l <= 0.5 ? (max - min) / (max + min) : (max - min) / (2 - max - min);
  const rc = (max - r) / (max - min);
  const gc = (max - g) / (max - min);
  const bc = (max - b) / (max - min);
  let h = r === max ? bc - gc : g === max ? 2 + rc - bc : 4 + gc - rc;
  h = (((h / 6) % 1) + 1) % 1;
  return [h, l, s];
}

function hlsToRgb(h: number, l: number, s: number): [number, number, number] {
  if (s === 0) return [l, l, l];
  const m2 = l <= 0.5 ? l * (1 + s) : l + s - l * s;
  const m1 = 2 * l - m2;
  const v = (hue: number) => {
    const hh = ((hue % 1) + 1) % 1;
    if (hh < 1 / 6) return m1 + (m2 - m1) * hh * 6;
    if (hh < 0.5) return m2;
    if (hh < 2 / 3) return m1 + (m2 - m1) * (2 / 3 - hh) * 6;
    return m1;
  };
  return [v(h + 1 / 3), v(h), v(h - 1 / 3)];
}

export const hex = (c: Colour): string => `#${c.map((v) => v.toString(16).padStart(2, '0')).join('')}`;

/**
 * Median cut to `n` colours, as Pillow's `quantize(method=MEDIANCUT)`: the box with the most pixels is
 * split at the median of its widest channel until there are `n`; each pixel then counts for its box.
 * Returns each colour's share of the pixels, largest first.
 */
export function medianCut(im: Rgb, n: number): { share: number; colour: Colour }[] {
  const total = im.width * im.height;
  type Box = Uint32Array;
  const all = new Uint32Array(total);
  for (let i = 0; i < total; i += 1) all[i] = i;
  let boxes: Box[] = [all];
  const at = (i: number, ch: number) => im.data[i * 3 + ch] ?? 0;
  const range = (box: Box): [number, number] => {
    let best = -1;
    let channel = 0;
    for (let ch = 0; ch < 3; ch += 1) {
      let lo = 255;
      let hi = 0;
      for (const i of box) {
        const v = at(i, ch);
        lo = Math.min(lo, v);
        hi = Math.max(hi, v);
      }
      if (hi - lo > best) [best, channel] = [hi - lo, ch];
    }
    return [best, channel];
  };
  while (boxes.length < n) {
    const candidates = boxes.map((b, i) => ({ b, i, r: range(b) })).filter((c) => c.r[0] > 0 && c.b.length > 1);
    if (candidates.length === 0) break;
    candidates.sort((x, y) => y.b.length - x.b.length || y.r[0] - x.r[0]);
    const { b, i, r } = candidates[0] as (typeof candidates)[number];
    const ch = r[1];
    const sorted = Array.from(b).sort((p, q) => at(p, ch) - at(q, ch));
    const mid = Math.floor(sorted.length / 2);
    boxes = [...boxes.slice(0, i), Uint32Array.from(sorted.slice(0, mid)), Uint32Array.from(sorted.slice(mid)), ...boxes.slice(i + 1)];
  }
  const palette = boxes.map((box) => {
    const sum = [0, 0, 0];
    for (const i of box) for (let ch = 0; ch < 3; ch += 1) sum[ch] = (sum[ch] ?? 0) + at(i, ch);
    return sum.map((s) => Math.floor(s / box.length)) as unknown as Colour;
  });
  // each pixel to its nearest palette colour, as Pillow maps them
  const counts = new Array<number>(palette.length).fill(0);
  for (let i = 0; i < total; i += 1) {
    let best = 0;
    let bestD = Infinity;
    palette.forEach((c, k) => {
      const d = (at(i, 0) - c[0]) ** 2 + (at(i, 1) - c[1]) ** 2 + (at(i, 2) - c[2]) ** 2;
      if (d < bestD) [best, bestD] = [k, d];
    });
    counts[best] = (counts[best] ?? 0) + 1;
  }
  return palette
    .map((colour, k) => ({ share: (counts[k] ?? 0) / total, colour, count: counts[k] ?? 0 }))
    .filter((e) => e.count > 0)
    .sort((a, b) => b.count - a.count || hex(b.colour).localeCompare(hex(a.colour)))
    .map(({ share, colour }) => ({ share, colour }));
}

/** The dominant colour and the most standing-out colour: a book's cloth and title colours. */
export async function colours(im: Rgb): Promise<[string, string]> {
  const cols = medianCut(await resize(im, 48, 96), 8);
  const cloth = cols[0]?.colour ?? ([0, 0, 0] as Colour);
  const score = ({ share, colour }: { share: number; colour: Colour }) =>
    share < 0.02 ? 0 : contrast(cloth, colour) * (1 + 0.5 * saturation(colour));
  let accent: Colour = cols.length > 1 ? cols.slice(1).reduce((a, b) => (score(b) > score(a) ? b : a)).colour : [255, 255, 255];
  if (contrast(cloth, accent) < 2.5) accent = luminance(cloth) < 0.3 ? [245, 238, 220] : [30, 24, 20];
  return [hex(cloth), hex(accent)];
}

// ---- cover strips ----------------------------------------------------------------------------

/** The cover's outer margin left out of the analysis (scan borders, photographed edges). */
export const MARGIN = 0.03;
/** How far in from the cover's edge a strip may move to dodge lettering, as a share of the width. */
export const EDGE_ROOM = 0.08;
/** A gradient this strong between neighbouring pixels counts as fine detail. */
export const DETAIL = 38;
/** Zooms tried, as is first. */
export const ZOOMS = [1.0, 1.15, 1.3, 1.5, 1.8] as const;
/** What a step of zoom costs against the detail it avoids. */
export const ZOOM_COST = 0.03;
/** Windows set by eye where a full-bleed picture is as busy as the lettering under it: key -> (x, y, zoom). */
export const STRIP_OVERRIDES: Readonly<Record<string, readonly [number, number, number]>> = {
  phantom: [0.88, 0.36, 1.5],
  treasure: [0.86, 0.42, 1.3],
  kinginyellow: [0.88, 0.42, 1.3],
};
/** The title's column on a Spine, in points. */
export const TITLE_COLUMN = 16;
/** Under a title even faint detail clashes, so its column is read at a finer gradient. */
export const TITLE_DETAIL = 22;
/** How far above the column's median gradient (its weave) a gradient must rise to count as detail. */
export const WEAVE_RISE = 4.0;
/** A median gradient this high is a pattern or picture all over, under the whole title. */
export const PATTERN_FLOOR = 14;
/** A row of the title's column with at least this share of fine detail carries something the title crosses. */
export const ROW_DETAIL = 0.08;
/** A window is too busy for a bare title when this share of the title's rows carry detail. */
export const LABEL_ROWS = 0.04;
/** ...or when the ink falls below this contrast against any stretch of the column. */
export const LABEL_CONTRAST = 3.0;

/** Luminance and the summed neighbour gradients of a cover shrunk to 300 px tall. */
interface Analysis {
  readonly rgb: Rgb;
  /** Gradient grid of (H - 1) rows by (W - 1) columns. */
  readonly grad: Float64Array;
  readonly gw: number;
  readonly gh: number;
}

async function analyse(cover: Rgb): Promise<Analysis> {
  const rgb = await resize(cover, Math.round((300 * cover.width) / cover.height), 300);
  const W = rgb.width;
  const H = rgb.height;
  const lum = new Float64Array(W * H);
  for (let i = 0; i < W * H; i += 1)
    lum[i] = 0.299 * (rgb.data[i * 3] ?? 0) + 0.587 * (rgb.data[i * 3 + 1] ?? 0) + 0.114 * (rgb.data[i * 3 + 2] ?? 0);
  const gw = W - 1;
  const gh = H - 1;
  const grad = new Float64Array(gw * gh);
  for (let y = 0; y < gh; y += 1) {
    for (let x = 0; x < gw; x += 1) {
      const here = lum[y * W + x] ?? 0;
      grad[y * gw + x] = Math.abs((lum[y * W + x + 1] ?? 0) - here) + Math.abs((lum[(y + 1) * W + x] ?? 0) - here);
    }
  }
  return { rgb, grad, gw, gh };
}

/** numpy's default (linear) percentile. */
function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  return (sorted[lo] ?? 0) + ((sorted[hi] ?? 0) - (sorted[lo] ?? 0)) * (rank - lo);
}

/** numpy's median of each channel over a block, truncated to integers as the script does. */
function medianColour(im: Rgb, a: number, b: number, t: number, u: number): Colour {
  const ch: number[][] = [[], [], []];
  for (let y = t; y < u; y += 1)
    for (let x = a; x < b; x += 1) for (let c = 0; c < 3; c += 1) ch[c]?.push(im.data[(y * im.width + x) * 3 + c] ?? 0);
  return ch.map((vs) => Math.trunc(percentile(vs, 50))) as unknown as Colour;
}

const range = (from: number, to: number, step: number): number[] => {
  const out: number[] = [];
  for (let k = 0; from + k * step <= to + 1e-9; k += 1) out.push(from + k * step);
  return out;
};

/** The plainest window at either edge: its centre, zoom and median colour (`strip_of`). */
export async function stripOf(cover: Rgb, share: number): Promise<{ x: number; y: number; zoom: number; cloth: Colour }> {
  const { rgb, grad, gw, gh } = await analyse(cover);
  let best: { cost: number; x: number; y: number; zoom: number; a: number; b: number; t: number; u: number } | undefined;
  for (const zoom of ZOOMS) {
    const sw = Math.min(share / zoom, 1 - 2 * MARGIN);
    const sh = 1 / zoom;
    const xlo = MARGIN + sw / 2;
    const xhi = 1 - MARGIN - sw / 2;
    const xsAll = range(xlo, xhi, 0.01).filter((c) => c - xlo <= EDGE_ROOM || xhi - c <= EDGE_ROOM);
    const xs = xsAll.length > 0 ? xsAll : [xlo];
    const ys = zoom === 1.0 ? [0.5] : range(sh / 2, 1 - sh / 2, 0.02);
    for (const x of xs) {
      const a = Math.trunc((x - sw / 2) * gw);
      const b = Math.max(Math.trunc((x + sw / 2) * gw), a + 1);
      const rows: number[] = [];
      for (let yy = 0; yy < gh; yy += 1) {
        let busy = 0;
        for (let xx = a; xx < b; xx += 1) if ((grad[yy * gw + xx] ?? 0) > DETAIL) busy += 1;
        rows.push(busy / (b - a));
      }
      for (const y of ys) {
        const t = Math.trunc(Math.max(MARGIN, y - sh / 2) * gh);
        const u = Math.trunc(Math.min(1 - MARGIN, y + sh / 2) * gh);
        const detail = percentile(rows.slice(t, u), 99);
        const cost = detail + (ZOOM_COST * (zoom - 1)) / 0.15 + 0.02 * Math.min(x - xlo, xhi - x);
        if (best === undefined || cost < best.cost) best = { cost, x, y, zoom, a, b, t, u };
      }
    }
  }
  if (best === undefined) throw new Error('no window');
  return { x: round(best.x, 3), y: round(best.y, 3), zoom: best.zoom, cloth: medianColour(rgb, best.a, best.b, best.t, best.u) };
}

/** The median colour of the window at `x`, `y`, `zoom` on the full-size cover (`window_colour`). */
export function windowColour(cover: Rgb, share: number, x: number, y: number, zoom: number): Colour {
  const sw = share / zoom;
  const sh = 1 / zoom;
  const a = Math.trunc(Math.max(0, x - sw / 2) * cover.width);
  const b = Math.trunc(Math.min(1, x + sw / 2) * cover.width);
  const t = Math.trunc(Math.max(0, y - sh / 2) * cover.height);
  const u = Math.trunc(Math.min(1, y + sh / 2) * cover.height);
  return medianColour(cover, a, b, t, u);
}

/** What the printed title would run over in the window (`title_clash`). */
export async function titleClash(
  cover: Rgb,
  w: number,
  h: number,
  x: number,
  y: number,
  zoom: number,
  ink: Colour,
): Promise<{ busyRows: number; lowest: number; floor: number }> {
  const share = w / ((h * cover.width) / cover.height);
  const { rgb, grad, gw, gh } = await analyse(cover);
  const sw = share / zoom;
  const sh = 1 / zoom;
  const x0 = Math.min(Math.max(x - sw / 2, 0), 1 - sw);
  const y0 = Math.min(Math.max(y - sh / 2, 0), 1 - sh);
  const col = Math.min(0.8, TITLE_COLUMN / w) * sw;
  const a = Math.trunc((x0 + sw / 2 - col / 2) * gw);
  const b = Math.max(Math.trunc((x0 + sw / 2 + col / 2) * gw), a + 1);
  const t = Math.trunc((y0 + sh * 0.12) * gh);
  const u = Math.trunc((y0 + sh * 0.88) * gh);
  const column: number[] = [];
  for (let yy = t; yy < u; yy += 1) for (let xx = a; xx < b; xx += 1) column.push(grad[yy * gw + xx] ?? 0);
  const floor = percentile(column, 50);
  const threshold = Math.max(TITLE_DETAIL, WEAVE_RISE * floor);
  const cols = b - a;
  let busyRowCount = 0;
  for (let r = 0; r < u - t; r += 1) {
    let n = 0;
    for (let k = 0; k < cols; k += 1) if ((column[r * cols + k] ?? 0) > threshold) n += 1;
    if (n / cols >= ROW_DETAIL) busyRowCount += 1;
  }
  const busyRows = u > t ? busyRowCount / (u - t) : 0;
  // the column's colour in stretches of a twentieth of its length
  const n = Math.max(1, Math.floor((u - t) / 20));
  let lowest = Infinity;
  for (let i = 0; i < u - t; i += n) {
    const sum = [0, 0, 0];
    let count = 0;
    for (let yy = t + i; yy < Math.min(u, t + i + n); yy += 1) {
      for (let xx = a; xx < b; xx += 1) {
        for (let c = 0; c < 3; c += 1) sum[c] = (sum[c] ?? 0) + (rgb.data[(yy * rgb.width + xx) * 3 + c] ?? 0);
        count += 1;
      }
    }
    lowest = Math.min(lowest, contrast(sum.map((s) => s / count) as unknown as Colour, ink));
  }
  return { busyRows, lowest, floor };
}

/** The cover colour that reads best on `cloth` (`ink_for`). */
export async function inkFor(cover: Rgb, cloth: Colour): Promise<Colour> {
  const cols = medianCut(await resize(cover, 60, 90), 10).filter((e) => e.share >= 0.015);
  for (const need of [4.5, 3.0]) {
    const ok = cols.filter((e) => contrast(cloth, e.colour) >= need);
    if (ok.length > 0)
      return ok.reduce((p, q) => (q.share * (1 + saturation(q.colour)) > p.share * (1 + saturation(p.colour)) ? q : p)).colour;
  }
  let c: Colour = cols.reduce((p, q) => (contrast(cloth, q.colour) > contrast(cloth, p.colour) ? q : p)).colour;
  const [hh, l0, s] = rgbToHls(c);
  let l = l0;
  const up = luminance(cloth) < 0.18;
  for (let k = 0; k < 40; k += 1) {
    if (contrast(cloth, c) >= 4.5) break;
    l = up ? Math.min(1, l + 0.025) : Math.max(0, l - 0.025);
    c = hlsToRgb(hh, l, s).map((v) => Math.round(v * 255)) as unknown as Colour;
  }
  return c;
}

function round(v: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}

/** A cover's `CoverStrip` for a Spine `w` × `h` points (`write_strips`, one book). */
export async function coverStrip(cover: Rgb, w: number, h: number, key: string): Promise<CoverStrip> {
  const share = w / ((h * cover.width) / cover.height);
  let { x, y, zoom, cloth } = await stripOf(cover, share);
  const override = STRIP_OVERRIDES[key];
  if (override !== undefined) {
    [x, y, zoom] = override;
    cloth = windowColour(cover, share, x, y, zoom);
  }
  const ink = await inkFor(cover, cloth);
  const { busyRows, lowest, floor } = await titleClash(cover, w, h, x, y, zoom, ink);
  const label = busyRows >= LABEL_ROWS || lowest < LABEL_CONTRAST || floor >= PATTERN_FLOOR;
  return { x, y, zoom, aspect: round(cover.width / cover.height, 4), cloth: hex(cloth), ink: hex(ink), ...(label ? { label: true } : {}) };
}
