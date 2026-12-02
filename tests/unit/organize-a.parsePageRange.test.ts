import { describe, it, expect } from 'vitest';
import { parsePageRange } from '@/app/lib/pdf/splitPdf';

/**
 * parsePageRange lives in splitPdf.ts and is shared by split, delete-pages, extract-pages and by
 * every free-text "page range" input in the app (duplicate-pages, crop, resize, page-numbers,
 * watermark, stamp, bates, QR, barcode).
 */

/** Runs the parser and reports either the 1-based pages it selected or the error it threw. */
function run(range: string, total: number): { pages: number[] } | { error: string } {
  try {
    return { pages: parsePageRange(range, total).map((i) => i + 1) };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

describe('parsePageRange - behaviour that works', () => {
  it('parses the documented "1-3, 5, 8-10" syntax into 0-based indices', () => {
    expect(parsePageRange('1-3, 5, 8-10', 10)).toEqual([0, 1, 2, 4, 7, 8, 9]);
  });

  it('tolerates spaces around numbers, dashes and commas, and empty segments', () => {
    expect(parsePageRange('  1 - 3 ,, 5 ,', 10)).toEqual([0, 1, 2, 4]);
  });

  it('de-duplicates overlapping segments and returns ascending order', () => {
    expect(parsePageRange('5, 1-3, 2-4, 5', 10)).toEqual([0, 1, 2, 3, 4]);
  });

  it('returns [] for an empty / whitespace-only string', () => {
    expect(parsePageRange('', 10)).toEqual([]);
    expect(parsePageRange('   ', 10)).toEqual([]);
  });

  it('handles a single-page document', () => {
    expect(parsePageRange('1', 1)).toEqual([0]);
    expect(parsePageRange('1-1', 1)).toEqual([0]);
  });

  it('throws a readable error for a reversed range "5-2"', () => {
    expect(() => parsePageRange('5-2', 10)).toThrow(/5.*2|range/i);
  });

  it('throws for plain garbage and half-open ranges', () => {
    expect(() => parsePageRange('abc', 10)).toThrow();
    expect(() => parsePageRange('3-', 10)).toThrow();
    expect(() => parsePageRange('-3', 10)).toThrow();
    expect(() => parsePageRange('1-x', 10)).toThrow();
  });
});

describe('parsePageRange - out-of-range numbers must never be redirected to a different page', () => {
  it('page "7" of a 5-page PDF is rejected, never turned into page 5', () => {
    const r = run('7', 5);
    // Acceptable: an error, or no page at all. NOT acceptable: operating on page 5 instead.
    if ('pages' in r) expect(r.pages).not.toContain(5);
  });

  it('range "10-20" of a 5-page PDF is rejected, never turned into page 5', () => {
    const r = run('10-20', 5);
    if ('pages' in r) expect(r.pages).toEqual([]);
  });

  it('page "0" is rejected, never turned into page 1', () => {
    const r = run('0', 5);
    if ('pages' in r) expect(r.pages).not.toContain(1);
  });

  it('"2, 99" on a 5-page PDF is rejected instead of selecting page 5', () => {
    const r = run('2, 99', 5);
    if ('pages' in r) expect(r.pages).toEqual([2]);
  });
});

describe('parsePageRange - malformed input must be rejected, not half-parsed', () => {
  it('en-dash range "1–3" (what macOS / Word auto-correct types) selects pages 1-3', () => {
    const r = run('1–3', 10);
    // Either treat the en dash as a dash (pages 1-3) or reject it - never just "page 1".
    if ('pages' in r) expect(r.pages).toEqual([1, 2, 3]);
  });

  it('"1-2-3" is rejected instead of dropping the third number', () => {
    expect(run('1-2-3', 10)).toHaveProperty('error');
  });

  it('"3abc", "2.5" and "1;3" are rejected (no parseInt prefix matching)', () => {
    expect(run('3abc', 10)).toHaveProperty('error');
    expect(run('2.5', 10)).toHaveProperty('error');
    expect(run('1;3', 10)).toHaveProperty('error');
  });
});
