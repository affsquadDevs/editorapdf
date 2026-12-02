import { PdfToolError } from './pdfErrors';

/**
 * Strict page-range parser shared by every "pages" text input in the app.
 *
 * Accepts: "all" (any case), single pages ("5"), ranges ("2-5", also with an en/em dash or spaces),
 * open ranges ("5-" = 5 to the end, "-3" = 1 to 3), reversed ranges ("5-2" = 2-5) and comma
 * separated combinations ("1-3, 5, 8-").
 *
 * Rejects (PdfToolError INVALID_PAGE_RANGE with a precise message): 0, pages above the page
 * count, ranges that start past the last page, decimals, letters, double dashes ("1-2-3"), other
 * separators (";"), empty tokens. A page outside the document is NEVER redirected to the first/last
 * page - that silently operated on the wrong page before. The one tolerated case is a range that
 * starts inside the document and runs past its end ("3-99" of 5 = "3 to the end"), see
 * ParsePageRangesOptions.endPastLast.
 */

export interface ParsePageRangesOptions {
  /** Keep repeated pages ("1, 1, 2-3, 2") instead of de-duplicating. */
  allowDuplicates?: boolean;
  /** Return [] for an empty/blank input instead of throwing. */
  allowEmpty?: boolean;
  /** Ignore empty comma segments ("1,,2", trailing comma) instead of rejecting them. */
  allowEmptySegments?: boolean;
  /** Accept "5-" / "-3" (default true). */
  openRanges?: boolean;
  /** "5-2": 'swap' treats it as 2-5 (default), 'error' rejects it. */
  reversedRanges?: 'swap' | 'error';
  /**
   * A range that starts inside the document but ends past its last page ("3-99" of 5):
   * 'clamp' (default) reads it as "3 to the end", 'error' rejects it. A range that starts past
   * the last page ("10-20" of 5) and a single page past it ("99") are always rejected.
   */
  endPastLast?: 'clamp' | 'error';
}

const ALL_TOKEN = /^all$/i;
// Hyphen, non-breaking hyphen, en dash, em dash, minus sign - whatever a word processor or
// keyboard produced.
const DASHES = '-‐‑–—−';
const SINGLE_PAGE = /^\d+$/;
const RANGE = new RegExp(`^(\\d+)?\\s*[${DASHES}]\\s*(\\d+)?$`);

function invalid(message: string): PdfToolError {
  return new PdfToolError('INVALID_PAGE_RANGE', message);
}

function validRange(totalPages: number): string {
  return totalPages === 1 ? 'the only valid page is 1' : `valid pages are 1-${totalPages}`;
}

function assertTotalPages(totalPages: number): void {
  if (!Number.isInteger(totalPages) || totalPages < 1) {
    throw new PdfToolError('PDF_NO_PAGES');
  }
}

function parseNumber(text: string, token: string, totalPages: number, checkMax = true): number {
  const n = Number(text);
  if (n === 0) {
    throw invalid(`Invalid page number "${token}": page numbers start at 1 (${validRange(totalPages)}).`);
  }
  if (checkMax && n > totalPages) {
    // Echo the digits the user typed (minus leading zeros): `${n}` would print "1e+23" for a
    // very long number.
    const shown = text.replace(/^0+(?=\d)/, '');
    throw invalid(
      `Page ${shown} does not exist: this PDF has ${totalPages} page${totalPages === 1 ? '' : 's'} (${validRange(totalPages)}).`,
    );
  }
  return n;
}

/** Parses one comma-separated token into ascending 1-based page numbers. */
function parseToken(raw: string, totalPages: number, opts: ParsePageRangesOptions): number[] {
  const token = raw.trim();

  if (SINGLE_PAGE.test(token)) {
    return [parseNumber(token, token, totalPages)];
  }

  const m = RANGE.exec(token);
  if (m) {
    const [, startText, endText] = m;
    if (startText === undefined && endText === undefined) {
      throw invalid(`Invalid page range "${token}": use the form 2-5 (or 5- for "to the end").`);
    }
    if ((startText === undefined || endText === undefined) && opts.openRanges === false) {
      throw invalid(`Invalid page range "${token}": use the form 2-5 (${validRange(totalPages)}).`);
    }
    let start = startText === undefined ? 1 : parseNumber(startText, token, totalPages, false);
    let end = endText === undefined ? totalPages : parseNumber(endText, token, totalPages, false);
    // Only an explicit "5-2" is a reversed range; "6-" (open end) must fail as "starts past the end".
    if (startText !== undefined && endText !== undefined && start > end) {
      if (opts.reversedRanges === 'error') {
        throw invalid(`Invalid range "${token}": start (${start}) must be <= end (${end}).`);
      }
      [start, end] = [end, start];
    }
    if (start > totalPages) {
      throw invalid(
        `Page range ${token} is outside the document: this PDF has ${totalPages} page${totalPages === 1 ? '' : 's'} (${validRange(totalPages)}).`,
      );
    }
    if (end > totalPages) {
      if (opts.endPastLast === 'error') {
        throw invalid(
          `Page ${end} does not exist: this PDF has ${totalPages} page${totalPages === 1 ? '' : 's'} (${validRange(totalPages)}).`,
        );
      }
      end = totalPages;
    }
    const pages: number[] = [];
    for (let p = start; p <= end; p++) pages.push(p);
    return pages;
  }

  // Precise diagnosis for the common typos.
  const dashCount = Array.from(token).filter((ch) => DASHES.includes(ch)).length;
  if (dashCount > 1) {
    throw invalid(`Invalid page range "${token}": a range is two numbers, like 2-5.`);
  }
  if (/^\d+\.\d*$|^\.\d+$/.test(token)) {
    throw invalid(`Invalid page number "${token}": use a whole page number (${validRange(totalPages)}).`);
  }
  if (/;/.test(token)) {
    throw invalid(`Invalid page selection "${token}": separate pages and ranges with commas, like 1, 3-5.`);
  }
  throw invalid(
    `Invalid page number "${token}": use numbers like 5 or ranges like 2-5 (${validRange(totalPages)}).`,
  );
}

const NO_PAGES_MESSAGE = 'No pages selected. Enter page numbers or ranges such as 1-3, 5, 8-10.';

function splitTokens(input: string, opts: ParsePageRangesOptions): string[] {
  const tokens = input.split(',').map((t) => t.trim());
  if (opts.allowEmptySegments) {
    const kept = tokens.filter((t) => t.length > 0);
    // ", ," is as empty as "" and must not silently select nothing.
    if (kept.length === 0 && !opts.allowEmpty) throw invalid(NO_PAGES_MESSAGE);
    return kept;
  }
  const emptyAt = tokens.findIndex((t) => t.length === 0);
  if (emptyAt !== -1) {
    throw invalid('Invalid page selection: it contains an empty entry (a double or trailing comma).');
  }
  return tokens;
}

/**
 * Groups of 0-based page indices, one group per comma-separated part, in the order given. "all"
 * yields a single group with every page. Used by Split (one output file per group).
 */
export function parsePageRangeGroups(
  input: string | null | undefined,
  totalPages: number,
  opts: ParsePageRangesOptions = {},
): number[][] {
  assertTotalPages(totalPages);
  const text = (input ?? '').trim();

  if (text.length === 0) {
    if (opts.allowEmpty) return [];
    throw invalid(NO_PAGES_MESSAGE);
  }
  // "all" is checked after tokenising so that "all," (tolerated empty segment) still means all.
  const tokens = splitTokens(text, opts);
  if (tokens.length === 1 && ALL_TOKEN.test(tokens[0])) {
    return [Array.from({ length: totalPages }, (_, i) => i)];
  }

  const groups: number[][] = [];
  for (const token of tokens) {
    if (ALL_TOKEN.test(token)) {
      throw invalid('"all" cannot be combined with other pages - use either "all" or a list of pages.');
    }
    const pages = parseToken(token, totalPages, opts).map((p) => p - 1);
    groups.push(pages);
  }
  return groups;
}

/**
 * Flat list of 0-based page indices in the order the user wrote them, duplicates removed unless
 * `opts.allowDuplicates`. Throws PdfToolError (INVALID_PAGE_RANGE) for anything malformed or
 * outside 1..totalPages; "" throws too unless `opts.allowEmpty`.
 */
export function parsePageRanges(
  input: string | null | undefined,
  totalPages: number,
  opts: ParsePageRangesOptions = {},
): number[] {
  const flat = parsePageRangeGroups(input, totalPages, opts).flat();
  if (opts.allowDuplicates) return flat;
  return Array.from(new Set(flat));
}

/** True when the input means "every page" ("all", "ALL", "  all  ", or blank). */
export function isAllPages(input: string | null | undefined): boolean {
  const text = (input ?? '').trim();
  return text.length === 0 || ALL_TOKEN.test(text);
}
