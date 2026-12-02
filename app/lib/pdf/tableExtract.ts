import { loadPdfDocument } from './pdfRender';
import { extractPageItems, groupIntoLines, detectTable, linesAsRows } from './textLayout';
import { isAllPages, parsePageRanges } from './pageRange';

/**
 * Shared extraction step of the PDF -> CSV and PDF -> Excel tools: one string grid per
 * converted page, rows top-to-bottom as displayed (so /Rotate and offset boxes are honoured),
 * cells detected from the gutters between columns (left-/right-aligned and centred columns
 * share a column, 2-column key/value layouts count as a table). Pages without a table fall
 * back to one cell per text line.
 */
export interface PageTable {
  /** 1-based page number in the source PDF. */
  page: number;
  rows: string[][];
  /** false for a page without any selectable text (blank page or scan). */
  hasText: boolean;
}

/** Thrown when none of the converted pages has selectable text (typically a scanned PDF). */
export class NoTextFoundError extends Error {
  readonly code = 'PDF_NO_TEXT' as const;

  constructor(message = 'No selectable text was found in this PDF. If it is a scanned document, run OCR first and try again.') {
    super(message);
    this.name = 'NoTextFoundError';
  }
}

export function isNoTextFoundError(err: unknown): err is NoTextFoundError {
  return err instanceof NoTextFoundError || (!!err && typeof err === 'object' && (err as { code?: unknown }).code === 'PDF_NO_TEXT');
}

/**
 * 1-based page numbers in document order for a user range ("", "all", "1-3,5"). Strict: a
 * page or a whole range outside the document throws PdfToolError('INVALID_PAGE_RANGE').
 */
export function selectPages(pageRange: string | undefined, totalPages: number): number[] {
  if (isAllPages(pageRange)) return Array.from({ length: totalPages }, (_, i) => i + 1);
  const indices = parsePageRanges(pageRange, totalPages, { openRanges: false });
  return Array.from(new Set(indices.map((i) => i + 1))).sort((a, b) => a - b);
}

export async function extractTables(file: File | Blob, pageRange?: string): Promise<PageTable[]> {
  const pdfDoc = await loadPdfDocument(file);
  try {
    const pages = selectPages(pageRange, pdfDoc.numPages);
    const out: PageTable[] = [];
    for (const pageNumber of pages) {
      const page = await pdfDoc.getPage(pageNumber);
      const items = await extractPageItems(page);
      const hasText = items.items.some((it) => it.str.trim() !== '');
      // detectTable wants the raw baseline rows, not the column-ordered reading flow.
      const lines = groupIntoLines(items.items);
      const table = detectTable(lines);
      out.push({ page: pageNumber, rows: table ? table.rows : linesAsRows(lines), hasText });
      page.cleanup();
    }
    if (!out.some((p) => p.hasText)) throw new NoTextFoundError();
    return out;
  } finally {
    // Every pdf.js document owns a worker holding a copy of the file; release it.
    await pdfDoc.destroy();
  }
}
