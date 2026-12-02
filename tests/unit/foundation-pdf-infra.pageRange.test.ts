import { describe, it, expect } from 'vitest';
import { parsePageRanges, parsePageRangeGroups, isAllPages } from '@/app/lib/pdf/pageRange';
import { parsePageRange } from '@/app/lib/pdf/splitPdf';
import { PdfToolError, isPdfToolError } from '@/app/lib/pdf/pdfErrors';

/** 1-based view of the parser output, or the thrown error. */
function run(input: string, total: number, opts?: Parameters<typeof parsePageRanges>[2]) {
  try {
    return { pages: parsePageRanges(input, total, opts).map((i) => i + 1) };
  } catch (e) {
    return { error: e as Error };
  }
}

function expectInvalid(input: string, total: number, messageRe: RegExp, opts?: Parameters<typeof parsePageRanges>[2]) {
  const r = run(input, total, opts);
  expect(r, `"${input}" should have been rejected`).toHaveProperty('error');
  const err = (r as { error: Error }).error;
  expect(isPdfToolError(err)).toBe(true);
  expect((err as PdfToolError).code).toBe('INVALID_PAGE_RANGE');
  expect(err.message).toMatch(messageRe);
  return err;
}

describe('parsePageRanges - accepted syntax', () => {
  it('single pages, ranges and comma lists -> 0-based indices in the order given', () => {
    expect(parsePageRanges('1-3, 5, 8-10', 10)).toEqual([0, 1, 2, 4, 7, 8, 9]);
    expect(parsePageRanges('5, 1-2', 10)).toEqual([4, 0, 1]);
    expect(parsePageRanges('3', 3)).toEqual([2]);
  });

  it('"all" in any case, with surrounding spaces', () => {
    for (const s of ['all', 'ALL', 'All', '  all  ', '\tAll\n']) {
      expect(parsePageRanges(s, 4), s).toEqual([0, 1, 2, 3]);
    }
  });

  it('spaces anywhere around numbers, dashes and commas', () => {
    expect(parsePageRanges(' 1 - 3 , 5 ', 10)).toEqual([0, 1, 2, 4]);
    expect(parsePageRanges('1 -3,5- 6', 10)).toEqual([0, 1, 2, 4, 5]);
    expect(parsePageRanges('2 ,3', 10)).toEqual([1, 2]);
  });

  it('en dash, em dash, minus sign and unicode hyphens are range separators', () => {
    expect(parsePageRanges('1–3', 10)).toEqual([0, 1, 2]); // –
    expect(parsePageRanges('1—3', 10)).toEqual([0, 1, 2]); // —
    expect(parsePageRanges('1−3', 10)).toEqual([0, 1, 2]); // −
    expect(parsePageRanges('1‐3', 10)).toEqual([0, 1, 2]); // ‐
    expect(parsePageRanges('1‑3', 10)).toEqual([0, 1, 2]); // ‑
    expect(parsePageRanges('1 – 3', 10)).toEqual([0, 1, 2]);
  });

  it('open ranges: "5-" runs to the last page, "-3" starts at page 1', () => {
    expect(parsePageRanges('5-', 7)).toEqual([4, 5, 6]);
    expect(parsePageRanges('-3', 7)).toEqual([0, 1, 2]);
    expect(parsePageRanges('7-', 7)).toEqual([6]);
    expect(parsePageRanges('-1', 7)).toEqual([0]);
    expect(parsePageRanges('–3, 6–', 7)).toEqual([0, 1, 2, 5, 6]);
  });

  it('reversed ranges are treated as ascending ("5-2" = 2-5)', () => {
    expect(parsePageRanges('5-2', 10)).toEqual([1, 2, 3, 4]);
    expect(parsePageRanges('3-3', 10)).toEqual([2]);
  });

  it('leading zeros are plain numbers', () => {
    expect(parsePageRanges('01, 002-03', 10)).toEqual([0, 1, 2]);
  });

  it('duplicates are removed by default and kept with allowDuplicates', () => {
    expect(parsePageRanges('2, 1-3, 2', 5)).toEqual([1, 0, 2]);
    expect(parsePageRanges('2, 1-3, 2', 5, { allowDuplicates: true })).toEqual([1, 0, 1, 2, 1]);
  });

  it('a single-page document', () => {
    expect(parsePageRanges('1', 1)).toEqual([0]);
    expect(parsePageRanges('1-1', 1)).toEqual([0]);
    expect(parsePageRanges('all', 1)).toEqual([0]);
    expect(parsePageRanges('-1', 1)).toEqual([0]);
    expect(parsePageRanges('1-', 1)).toEqual([0]);
  });

  it('a full-document range covers every page exactly once', () => {
    expect(parsePageRanges('1-250', 250)).toHaveLength(250);
    expect(parsePageRanges('1-250', 250)[249]).toBe(249);
  });
});

describe('parsePageRanges - rejected input (never clamped, never half-parsed)', () => {
  it('page numbers beyond the document name the page and the valid range', () => {
    const err = expectInvalid('7', 5, /7/);
    expect(err.message).toMatch(/1-5/);
    expect(err.message).toMatch(/5 pages/);
  });

  it('a range entirely outside the document is rejected, not clamped to the last page', () => {
    expectInvalid('10-20', 5, /10-20/);
    expectInvalid('6-', 5, /6-/);
  });

  it('a range that starts inside the document and runs past its end means "to the end" (clamped end)', () => {
    expect(parsePageRanges('3-9', 5)).toEqual([2, 3, 4]);
    expect(parsePageRanges('-9', 5)).toEqual([0, 1, 2, 3, 4]);
    expect(parsePageRanges('9-3', 5)).toEqual([2, 3, 4]);
    expect(parsePageRanges('3-99', 5)).toEqual([2, 3, 4]);
    expect(parsePageRanges('5-6', 5)).toEqual([4]);
  });

  it('...unless endPastLast: "error" asks for the strict reading', () => {
    expectInvalid('3-9', 5, /Page 9 does not exist/, { endPastLast: 'error' });
    expectInvalid('-9', 5, /Page 9 does not exist/, { endPastLast: 'error' });
    expectInvalid('9-3', 5, /Page 9 does not exist/, { endPastLast: 'error' });
    expect(parsePageRanges('3-5', 5, { endPastLast: 'error' })).toEqual([2, 3, 4]);
  });

  it('a range that starts past the last page is rejected even with the lenient end', () => {
    expectInvalid('6-7', 5, /outside the document/);
    expectInvalid('6-', 5, /outside the document/);
    expectInvalid('7-6', 5, /outside the document/);
  });

  it('page 0 is rejected (page numbers start at 1), not mapped to page 1', () => {
    expectInvalid('0', 5, /start at 1/);
    expectInvalid('0-2', 5, /start at 1/);
    expectInvalid('2-0', 5, /start at 1/);
    expectInvalid('-0', 5, /start at 1/);
  });

  it('out-of-range page in a list does not silently select another page', () => {
    expectInvalid('2, 99', 5, /99/);
    expectInvalid('1, 0', 5, /0/);
  });

  it('decimals', () => {
    expectInvalid('2.5', 10, /2\.5/);
    expectInvalid('1-2.5', 10, /1-2\.5/);
    expectInvalid('.5', 10, /\.5/);
  });

  it('letters and mixed tokens', () => {
    expectInvalid('abc', 10, /abc/);
    expectInvalid('3abc', 10, /3abc/);
    expectInvalid('1-x', 10, /1-x/);
    expectInvalid('x-3', 10, /x-3/);
    expectInvalid('page 3', 10, /page 3/);
    expectInvalid('1 2', 10, /1 2/);
    expectInvalid('+3', 10, /\+3/);
    expectInvalid('3+', 10, /3\+/);
  });

  it('"1-2-3" and other multi-dash tokens', () => {
    expectInvalid('1-2-3', 10, /Invalid page range "1-2-3"/);
    expectInvalid('1--3', 10, /Invalid page range "1--3"/);
    expectInvalid('1––3', 10, /Invalid page range/);
  });

  it('a lone dash', () => {
    expectInvalid('-', 10, /Invalid page range "-"/);
    expectInvalid('–', 10, /Invalid page range/);
    expectInvalid('1, -', 10, /Invalid page range "-"/);
  });

  it('semicolons and other separators', () => {
    expectInvalid('1;3', 10, /commas/);
    expectInvalid('1/3', 10, /1\/3/);
    expectInvalid('1:3', 10, /1:3/);
  });

  it('empty tokens (double or trailing comma) are rejected by default', () => {
    expectInvalid('1,,3', 10, /empty entry/);
    expectInvalid('1,3,', 10, /empty entry/);
    expectInvalid(',1', 10, /empty entry/);
    expectInvalid(',', 10, /empty entry/);
  });

  it('empty tokens are ignored with allowEmptySegments', () => {
    expect(parsePageRanges('1,,3,', 10, { allowEmptySegments: true })).toEqual([0, 2]);
  });

  it('blank input is rejected unless allowEmpty', () => {
    expectInvalid('', 10, /No pages selected/);
    expectInvalid('   ', 10, /No pages selected/);
    expect(parsePageRanges('', 10, { allowEmpty: true })).toEqual([]);
    expect(parsePageRanges('  \n ', 10, { allowEmpty: true })).toEqual([]);
  });

  it('"all" cannot be mixed with other pages', () => {
    expectInvalid('all, 3', 10, /"all" cannot be combined/);
    expectInvalid('1, all', 10, /"all" cannot be combined/);
  });

  it('open ranges can be turned off', () => {
    expectInvalid('5-', 10, /Invalid page range "5-"/, { openRanges: false });
    expectInvalid('-3', 10, /Invalid page range "-3"/, { openRanges: false });
    expect(parsePageRanges('2-3', 10, { openRanges: false })).toEqual([1, 2]);
  });

  it('reversed ranges can be turned into an error', () => {
    const err = expectInvalid('5-2', 10, /5.*2/, { reversedRanges: 'error' });
    expect(err.message).toMatch(/start \(5\) must be <= end \(2\)/);
  });

  it('a document without pages', () => {
    for (const total of [0, -1, 2.5, NaN]) {
      let err: unknown;
      try {
        parsePageRanges('1', total);
      } catch (e) {
        err = e;
      }
      expect(isPdfToolError(err), String(total)).toBe(true);
      expect((err as PdfToolError).code).toBe('PDF_NO_PAGES');
    }
  });

  it('the single-page wording', () => {
    expectInvalid('2', 1, /only valid page is 1/);
  });

  it('errors are PdfToolErrors that survive a minified `instanceof`', () => {
    const err = expectInvalid('x', 3, /x/);
    expect(err).toBeInstanceOf(PdfToolError);
    expect(err.name).toBe('PdfToolError');
  });
});

describe('parsePageRangeGroups - one group per comma part (Split)', () => {
  it('keeps each part separate, in the order given', () => {
    expect(parsePageRangeGroups('1-3, 5, 8-', 10)).toEqual([[0, 1, 2], [4], [7, 8, 9]]);
    expect(parsePageRangeGroups('5, 1-2', 10)).toEqual([[4], [0, 1]]);
  });

  it('"all" is one group with every page', () => {
    expect(parsePageRangeGroups('ALL', 3)).toEqual([[0, 1, 2]]);
  });

  it('overlapping groups are allowed (each becomes its own output), reversed parts are ascending', () => {
    expect(parsePageRangeGroups('1-3, 2-4, 3-1', 5)).toEqual([
      [0, 1, 2],
      [1, 2, 3],
      [0, 1, 2],
    ]);
  });

  it('rejects the same input as parsePageRanges', () => {
    expect(() => parsePageRangeGroups('9-12', 5)).toThrow(PdfToolError);
    expect(() => parsePageRangeGroups('1-2-3', 5)).toThrow(/Invalid page range/);
    expect(() => parsePageRangeGroups('', 5)).toThrow(/No pages selected/);
    expect(parsePageRangeGroups('', 5, { allowEmpty: true })).toEqual([]);
  });
});

describe('isAllPages', () => {
  it('blank or "all" means every page', () => {
    expect(isAllPages('')).toBe(true);
    expect(isAllPages('  ')).toBe(true);
    expect(isAllPages(undefined)).toBe(true);
    expect(isAllPages(null)).toBe(true);
    expect(isAllPages(' All ')).toBe(true);
    expect(isAllPages('1-3')).toBe(false);
    expect(isAllPages('allx')).toBe(false);
  });
});

describe('splitPdf.parsePageRange - compatibility wrapper for the existing callers', () => {
  it('same return shape as before: sorted, de-duplicated, 0-based; "" -> []; empty segments ignored', () => {
    expect(parsePageRange('1-3, 5, 8-10', 10)).toEqual([0, 1, 2, 4, 7, 8, 9]);
    expect(parsePageRange('5, 1-3, 2-4, 5', 10)).toEqual([0, 1, 2, 3, 4]);
    expect(parsePageRange('  1 - 3 ,, 5 ,', 10)).toEqual([0, 1, 2, 4]);
    expect(parsePageRange('', 10)).toEqual([]);
    expect(parsePageRange('   ', 10)).toEqual([]);
    expect(parsePageRange('1', 1)).toEqual([0]);
  });

  it('still throws for reversed and half-open ranges (its callers expect that)', () => {
    expect(() => parsePageRange('5-2', 10)).toThrow(/5.*2|range/i);
    expect(() => parsePageRange('3-', 10)).toThrow();
    expect(() => parsePageRange('-3', 10)).toThrow();
  });

  it('is strict now: out-of-range pages are errors, not the first/last page', () => {
    expect(() => parsePageRange('7', 5)).toThrow(/7/);
    expect(() => parsePageRange('10-20', 5)).toThrow(/10-20/);
    expect(() => parsePageRange('0', 5)).toThrow(/start at 1/);
    expect(() => parsePageRange('2, 99', 5)).toThrow(/99/);
    expect(() => parsePageRange('9', 5)).toThrow(/9/);
  });

  it('keeps "3-99" of 5 as 3..5 (a range that starts inside the document; other groups rely on it)', () => {
    expect(parsePageRange('3-99', 5)).toEqual([2, 3, 4]);
    expect(parsePageRange('2-99', 4)).toEqual([1, 2, 3]);
  });

  it('messages mention "invalid" for garbage, as the existing tool tests expect', () => {
    expect(() => parsePageRange('abc', 10)).toThrow(/Invalid page number/);
    expect(() => parsePageRange('two', 10)).toThrow(/invalid/i);
    expect(() => parsePageRange('1-2-3', 10)).toThrow(/invalid/i);
  });

  it('is strict now: garbage is rejected instead of half-parsed', () => {
    expect(parsePageRange('1–3', 10)).toEqual([0, 1, 2]);
    expect(() => parsePageRange('1-2-3', 10)).toThrow();
    expect(() => parsePageRange('3abc', 10)).toThrow();
    expect(() => parsePageRange('2.5', 10)).toThrow();
    expect(() => parsePageRange('1;3', 10)).toThrow();
    expect(() => parsePageRange('abc', 10)).toThrow();
    expect(() => parsePageRange('1-x', 10)).toThrow();
  });

  it('errors carry the INVALID_PAGE_RANGE code so ToolView can localise them', () => {
    try {
      parsePageRange('7', 5);
      throw new Error('did not throw');
    } catch (e) {
      expect(isPdfToolError(e)).toBe(true);
      expect((e as PdfToolError).code).toBe('INVALID_PAGE_RANGE');
    }
  });
});
