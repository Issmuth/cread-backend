/**
 * The text step of the Ingest_Tool (Requirements 10.1, 10.2, 11.2), ported from the app's
 * `scripts/build-books.ts`: a Project Gutenberg plain-text file read from local disk becomes a
 * `BundledBook` (paragraphs, part and chapter headings, Canonical_Page offsets) through the Shared_Core's
 * Text_Pipeline and pagination, so the app paginates a downloaded book exactly as a bundled one. A book
 * whose text does not round-trip or whose pages fall outside the tolerance is refused, with the numbers.
 *
 * The Ingest_Tool never fetches from Project Gutenberg: the caller reads the file.
 */
import type { BundledBook } from '@core/domain';
import { CANONICAL_TOLERANCE, canonicalise } from '@core/engines/pagination';
import { joinParagraphs, processBook, splitParagraphs, stripGutenberg } from '@core/engines/textPipeline';

export interface TextSource {
  readonly id: string;
  readonly gutenbergId: number;
  /** The book's Canonical_Page count P. */
  readonly pages: number;
}

export type TextResult =
  { readonly ok: true; readonly book: BundledBook; readonly chars: number } | { readonly ok: false; readonly reason: string };

/** The file name of a Gutenberg book in the sources folder. */
export const sourceFileName = (gutenbergId: number): string => `pg${gutenbergId}.txt`;

/** The shortest and longest Canonical_Page as a signed share of the mean. */
export function pageSpread(offsets: readonly number[]): [number, number] {
  const pages = offsets.length - 1;
  const first = offsets[0] ?? 0;
  const mean = ((offsets[pages] ?? 0) - first) / pages;
  let min = Infinity;
  let max = -Infinity;
  for (let p = 1; p <= pages; p += 1) {
    const dev = ((offsets[p] ?? 0) - (offsets[p - 1] ?? 0) - mean) / mean;
    min = Math.min(min, dev);
    max = Math.max(max, dev);
  }
  return [min, max];
}

const pct = (x: number): string => `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)} %`;

function diagnose(raw: string, pages: number): string {
  try {
    const text = joinParagraphs(splitParagraphs(stripGutenberg(raw)));
    const [min, max] = pageSpread(canonicalise(text, pages));
    return `${text.length} chars, mean page ${(text.length / pages).toFixed(1)} chars, pages range ${pct(min)} to ${pct(max)} (allowed ±${CANONICAL_TOLERANCE * 100} %)`;
  } catch {
    return 'no page statistics (the text did not clean or canonicalise)';
  }
}

export function buildText(source: TextSource, raw: string): TextResult {
  try {
    const { paragraphs, headings, canonicalOffsets, text } = processBook(raw, source.pages);
    return {
      ok: true,
      book: { id: source.id, gutenbergId: source.gutenbergId, paragraphs, headings, canonicalOffsets },
      chars: text.length,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      reason: `${source.id} (Gutenberg #${source.gutenbergId}, P = ${source.pages}): ${message}; ${diagnose(raw, source.pages)}`,
    };
  }
}
