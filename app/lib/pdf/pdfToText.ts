import type { PDFDocumentProxy } from 'pdfjs-dist';
import { loadPdfDocument } from './pdfRender';
import { PdfToolError, isPdfToolError } from './pdfErrors';
import { isAllPages, parsePageRanges } from './pageRange';
import {
  bandIndexFor,
  detectColumnBands,
  detectColumns,
  detectTable,
  dominantFontSize,
  extractPageItems,
  fontFamilyForName,
  groupIntoLines,
  joinLine,
  joinSeparators,
  hasSingleFontSize,
  headingLevelFor,
  makeLine,
  paragraphs,
  type Line,
  type LineItem,
  type PageItems,
  type Paragraph,
} from './textLayout';

/* ------------------------------------------------------------------ */
/* Shared core of the four text converters (text / word / html / md)   */
/* ------------------------------------------------------------------ */

/** Thrown when none of the converted pages carries a text layer (scanned / image-only PDF). */
export class PdfNoTextError extends Error {
  constructor(message = NO_TEXT_MESSAGE) {
    super(message);
    this.name = 'PdfNoTextError';
  }
}

export const NO_TEXT_MESSAGE =
  'This PDF has no extractable text: it is probably a scanned image or contains only graphics. Run the OCR tool first to make the text selectable, then try again.';

/** Duck-typed so it survives minified chunks, like isPdfToolError. */
export function isPdfNoTextError(err: unknown): err is PdfNoTextError {
  return err instanceof PdfNoTextError || (typeof err === 'object' && err !== null && (err as { name?: unknown }).name === 'PdfNoTextError');
}

/**
 * 1-based page numbers (ascending, de-duplicated) selected by `pageRange` ('' / 'all' = every
 * page). Strict: an out-of-range or malformed selection is an error, never a silently clamped
 * page. The message keeps the historical "No valid pages to convert" prefix and appends the
 * parser's explanation (which names the bad token and the valid range).
 */
export function selectPages(pageRange: string | undefined, totalPages: number): number[] {
  if (totalPages < 1) throw new PdfToolError('PDF_NO_PAGES');
  if (isAllPages(pageRange)) return Array.from({ length: totalPages }, (_, i) => i + 1);
  try {
    return parsePageRanges(pageRange, totalPages, { openRanges: false })
      .map((i) => i + 1)
      .sort((a, b) => a - b);
  } catch (err) {
    const detail = isPdfToolError(err) || err instanceof Error ? err.message : '';
    throw new PdfToolError('INVALID_PAGE_RANGE', detail ? `No valid pages to convert: ${detail}` : 'No valid pages to convert', { cause: err });
  }
}

/** Opens the PDF with pdf.js and always releases its worker/memory afterwards. */
export async function withPdfDocument<T>(file: File | Blob, fn: (pdfDoc: PDFDocumentProxy) => Promise<T>): Promise<T> {
  const pdfDoc = await loadPdfDocument(file);
  try {
    return await fn(pdfDoc);
  } finally {
    await pdfDoc.destroy().catch(() => undefined);
  }
}

export interface ConvertedPage {
  pageNumber: number;
  items: PageItems;
  /** Baseline-grouped rows, top-to-bottom (input for table/column detection). */
  rows: Line[];
  /** True when the page has no visible text (blank or scanned). */
  empty: boolean;
}

/**
 * Extracts the selected pages. Throws PdfNoTextError when every selected page is textless,
 * so a scanned PDF ends in an error instead of a "successful" empty file.
 */
export async function extractPages(pdfDoc: PDFDocumentProxy, pages: number[], opts: { resolveFonts?: boolean } = {}): Promise<ConvertedPage[]> {
  const out: ConvertedPage[] = [];
  for (const pageNumber of pages) {
    const page = await pdfDoc.getPage(pageNumber);
    try {
      const items = await extractPageItems(page, { resolveFonts: opts.resolveFonts ?? false });
      const empty = !items.items.some((it) => it.str.trim());
      out.push({ pageNumber, items, rows: empty ? [] : groupIntoLines(items.items), empty });
    } finally {
      if (opts.resolveFonts) {
        // resolveFonts parses the operator list (images included); free it per page.
        try {
          page.cleanup();
        } catch {
          // nothing to release
        }
      }
    }
  }
  if (out.every((p) => p.empty)) throw new PdfNoTextError();
  return out;
}

export interface DocumentStyle {
  /** Character-weighted dominant font size over the whole document (the body size). */
  bodyFontSize: number;
  /** All text of the document shares one size: heading levels fall back to absolute thresholds. */
  singleSize: boolean;
}

export function documentStyle(pages: ConvertedPage[]): DocumentStyle {
  const lines = pages.flatMap((p) => p.rows);
  return { bodyFontSize: dominantFontSize(lines), singleSize: hasSingleFontSize(lines) };
}

export interface TableBlockRow {
  /** One entry per column; empty cells are []. Items carry gapBefore/spaceBefore for joinSeparators(). */
  cells: LineItem[][];
}

export type PageBlock =
  | { kind: 'paragraph'; paragraph: Paragraph }
  | { kind: 'table'; rows: TableBlockRow[]; columns: number };

/** A row is tabular when at least two of its cells carry text. */
function isTabularRow(cells: string[]): boolean {
  return cells.filter((c) => c.trim()).length >= 2;
}

function toParagraphBlocks(lines: Line[], style: DocumentStyle): PageBlock[] {
  return paragraphs(lines, { bodyFontSize: style.bodyFontSize }).map((paragraph) => ({
    kind: 'paragraph' as const,
    paragraph: {
      ...paragraph,
      // Heading levels are relative to the DOCUMENT body size, not to the lines of one block.
      headingLevel: headingLevelFor(paragraph.fontSize, style.bodyFontSize, style.singleSize),
    },
  }));
}

function toTableBlock(lines: Line[]): PageBlock {
  const bands = detectColumnBands(lines);
  const columns = Math.max(1, bands.length);
  const rows = lines.map((line) => {
    const cells: LineItem[][] = Array.from({ length: columns }, () => []);
    for (const it of line.items) cells[bands.length ? bandIndexFor(it, bands) : 0].push(it);
    return { cells: cells.map((c) => (c.length ? makeLine(c).items : [])) };
  });
  return { kind: 'table', rows, columns };
}

/**
 * Reading-order blocks of a page: multi-column text is read column by column, runs of at
 * least two tabular rows become a table, everything else paragraphs with heading levels.
 */
export function pageBlocks(page: ConvertedPage, style: DocumentStyle): PageBlock[] {
  const out: PageBlock[] = [];
  for (const block of detectColumns(page.rows, page.items.width)) {
    if (block.columns > 1) {
      // Newspaper columns look like 2-column tables to detectTable; they are flowing text.
      out.push(...toParagraphBlocks(block.lines, style));
      continue;
    }
    const filled = block.lines.filter((l) => l.items.length);
    const table = detectTable(filled);
    if (!table) {
      out.push(...toParagraphBlocks(filled, style));
      continue;
    }
    const tabular = table.rows.map(isTabularRow);
    let prose: Line[] = [];
    const flushProse = () => {
      if (prose.length) out.push(...toParagraphBlocks(prose, style));
      prose = [];
    };
    let i = 0;
    while (i < filled.length) {
      if (!tabular[i]) {
        prose.push(filled[i]);
        i++;
        continue;
      }
      // Extend through tabular rows; a single non-tabular row between two tabular ones is a
      // spanning row of the same table.
      let end = i + 1;
      while (end < filled.length && (tabular[end] || (end + 1 < filled.length && tabular[end + 1]))) end++;
      const run = filled.slice(i, end);
      if (run.filter((_, k) => tabular[i + k]).length >= 2) {
        flushProse();
        out.push(toTableBlock(run));
      } else {
        prose.push(...run);
      }
      i = end;
    }
    flushProse();
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Styled runs (word / html / markdown)                                */
/* ------------------------------------------------------------------ */

export interface StyledRun {
  /** Text including the word gap before it (' ' or '\t'); whitespace already normalised. */
  text: string;
  bold: boolean;
  italic: boolean;
  fontSize: number;
  /** Real font family (Arial, Times New Roman, ...) - never a pdf.js loader id. */
  fontFamily: string;
}

export interface StyledRunOptions {
  /** false: everything is one plain run per style-independent merge (no bold/italic/font). Default true. */
  formatting?: boolean;
  /** Gaps wider than this many em become a tab (table-like lines). Default 2. */
  tabGapEm?: number;
}

/**
 * Items of one line (or table cell) as runs merged by style, with the module's single
 * word-gap rule (joinSeparators) deciding the whitespace between fragments, so
 * "Hel"+"lo" stays "Hello" while "This is"+"important"+"text" gets its spaces back.
 */
export function styledRuns(items: LineItem[], opts: StyledRunOptions = {}): StyledRun[] {
  const formatting = opts.formatting ?? true;
  const seps = joinSeparators(items, { tabGapEm: opts.tabGapEm ?? 2 });
  const runs: StyledRun[] = [];
  items.forEach((it, i) => {
    const bold = formatting && it.bold;
    const italic = formatting && it.italic;
    const fontFamily = formatting ? fontFamilyForName(it.realFontName, it.fontFamily) : '';
    const fontSize = Math.round(it.fontSize * 2) / 2;
    const text = seps[i] + it.str;
    const prev = runs[runs.length - 1];
    if (prev && prev.bold === bold && prev.italic === italic && prev.fontSize === fontSize && prev.fontFamily === fontFamily) {
      prev.text += text;
    } else {
      runs.push({ text, bold, italic, fontSize, fontFamily });
    }
  });
  // Same whitespace normalisation as joinLine(), applied across run boundaries.
  for (let i = 0; i < runs.length; i++) {
    let t = runs[i].text.replace(/[  ]+/g, ' ').replace(/ ?\t ?/g, '\t');
    if (i === 0) t = t.replace(/^\s+/, '');
    else if (/\s$/.test(runs[i - 1].text) && /^\s/.test(t)) t = t.slice(1);
    if (i === runs.length - 1) t = t.replace(/\s+$/, '');
    runs[i].text = t;
  }
  return runs.filter((r) => r.text.length > 0);
}

/* ------------------------------------------------------------------ */
/* Plain text                                                          */
/* ------------------------------------------------------------------ */

export interface PdfToTextOptions {
  pageRange?: string; // Optional page range (e.g., "1-5", "1,3,5", "all")
  preserveLineBreaks?: boolean; // Keep one output line per PDF line (false: reflow paragraphs)
  includePageNumbers?: boolean; // Include page numbers in output
  separator?: string; // Separator between pages (default: "\n\n")
}

/**
 * Convert PDF to plain text: lines in reading order, a blank line between paragraphs,
 * table rows tab-separated, pages separated by `separator`.
 */
export async function pdfToText(file: File, options: PdfToTextOptions = {}): Promise<string> {
  const { pageRange, preserveLineBreaks = true, includePageNumbers = false, separator = '\n\n' } = options;

  return withPdfDocument(file, async (pdfDoc) => {
    const pages = await extractPages(pdfDoc, selectPages(pageRange, pdfDoc.numPages));
    const style = documentStyle(pages);
    const lineJoiner = preserveLineBreaks ? '\n' : ' ';

    const pageTexts = pages.map((page) => {
      const parts: string[] = [];
      if (includePageNumbers) parts.push(`[Page ${page.pageNumber}]`);
      if (page.empty) {
        if (includePageNumbers) parts.push('(No text content found)');
        return parts.join('\n');
      }
      for (const block of pageBlocks(page, style)) {
        if (block.kind === 'table') {
          parts.push(block.rows.map((row) => row.cells.map((cell) => makeLine(cell).text).join('\t')).join('\n'));
        } else {
          // A lone wide gap inside a prose line (chapter ..... page) is kept as a tab.
          parts.push(block.paragraph.lines.map((l) => joinLine(l.items, { tabGapEm: 2 })).join(lineJoiner));
        }
      }
      return parts.join('\n\n');
    });

    return pageTexts.join(separator);
  });
}

/**
 * Convert text string to Uint8Array (UTF-8 encoded)
 */
export function textToUint8Array(text: string): Uint8Array {
  const encoder = new TextEncoder();
  return encoder.encode(text);
}

/**
 * Download text file
 */
export function downloadText(text: string, filename: string): void {
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename.endsWith('.txt') ? filename : `${filename}.txt`;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
