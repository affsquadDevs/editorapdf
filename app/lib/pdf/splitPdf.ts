import { parsePageRanges } from './pageRange';
import { loadPdfLib, PdfToolError, toPdfBytes } from './pdfErrors';
import { applyPagePlan, planKeep } from './pageOps';

/**
 * Parse page range string (e.g., "1-3, 5, 8-10") into array of page indices.
 *
 * Compatibility wrapper around the strict shared parser in ./pageRange: out-of-range numbers,
 * garbage like "3abc"/"2.5"/"1;3"/"1-2-3" and "0" are rejected (PdfToolError INVALID_PAGE_RANGE)
 * instead of being clamped to the first/last page. Kept for its current callers: "" -> [],
 * empty comma segments are ignored, the result is sorted ascending and de-duplicated, and
 * "5-" / "-3" / "5-2" still throw. New code should call parsePageRanges() directly.
 * @param rangeString Page range string
 * @param totalPages Total number of pages in PDF
 * @returns Array of page indices (0-based)
 */
export function parsePageRange(rangeString: string, totalPages: number): number[] {
  return parsePageRanges(rangeString, totalPages, {
    allowEmpty: true,
    allowEmptySegments: true,
    openRanges: false,
    reversedRanges: 'error',
  }).sort((a, b) => a - b);
}

/**
 * Build the page ranges for the "split every N pages" mode: consecutive chunks of `pagesPerFile`
 * pages that together cover the whole document (the last chunk may be shorter).
 * @returns 0-based page indices per output file, in document order
 */
export function everyNPagesRanges(totalPages: number, pagesPerFile: number): number[][] {
  if (!Number.isInteger(totalPages) || totalPages < 1) {
    throw new Error('The PDF has no pages to split');
  }
  if (!Number.isInteger(pagesPerFile) || pagesPerFile < 1) {
    throw new Error('Pages per file must be a whole number of at least 1');
  }
  const ranges: number[][] = [];
  for (let start = 0; start < totalPages; start += pagesPerFile) {
    const end = Math.min(start + pagesPerFile, totalPages);
    ranges.push(Array.from({ length: end - start }, (_, i) => start + i));
  }
  return ranges;
}

/**
 * Same as everyNPagesRanges but as the "1-3, 4-6, 7" string the page-range UI and
 * parsePageRangeGroups() understand (one comma part per output file).
 */
export function everyNPagesRangeString(totalPages: number, pagesPerFile: number): string {
  return everyNPagesRanges(totalPages, pagesPerFile)
    .map((range) => (range.length === 1 ? `${range[0] + 1}` : `${range[0] + 1}-${range[range.length - 1] + 1}`))
    .join(', ');
}

/**
 * Split a PDF into multiple PDFs based on page ranges.
 *
 * Every part is the source document reduced to its own pages (loaded afresh per part), so a part
 * never carries hidden content of pages that belong to another part, while links between pages of
 * the same part, their form fields, bookmarks and metadata survive.
 * @param file PDF file to split
 * @param ranges Array of page ranges (each range is an array of page indices)
 * @returns Array of PDF bytes (Uint8Array) for each split
 */
export async function splitPdf(
  file: File,
  ranges: number[][]
): Promise<Uint8Array[]> {
  // Selection guards are INVALID_PAGE_RANGE so the UI shows them verbatim instead of a generic text.
  if (ranges.length === 0) {
    throw new PdfToolError('INVALID_PAGE_RANGE', 'At least one page range is required');
  }

  // Validating load: friendly errors for encrypted / corrupt / empty input.
  const bytes = await toPdfBytes(file);
  const sourcePdf = await loadPdfLib(bytes, { updateMetadata: false });
  const totalPages = sourcePdf.getPageCount();

  for (const range of ranges) {
    if (range.length === 0) {
      throw new PdfToolError('INVALID_PAGE_RANGE', 'Each page range must contain at least one page');
    }
    for (const pageIdx of range) {
      if (!Number.isInteger(pageIdx) || pageIdx < 0 || pageIdx >= totalPages) {
        throw new PdfToolError('INVALID_PAGE_RANGE', `Page index ${pageIdx + 1} is out of range (1-${totalPages})`);
      }
    }
  }

  const splitPdfs: Uint8Array[] = [];
  for (const range of ranges) {
    // Reloads the bytes for every part on purpose: the rearrange is destructive and no part may
    // see the pruning done for another one.
    splitPdfs.push(await applyPagePlan(bytes, planKeep(range)));
  }

  return splitPdfs;
}

/**
 * Download multiple PDF files one by one
 * @param pdfFiles Array of objects with bytes and filename
 * @param delayMs Delay between downloads in milliseconds (default: 1500ms)
 */
export async function downloadSplitPdfs(
  pdfFiles: Array<{ bytes: Uint8Array; filename: string }>,
  delayMs: number = 1500
): Promise<void> {
  // Browsers only let a page start one download at a time; space them out.
  for (let i = 0; i < pdfFiles.length; i++) {
    const file = pdfFiles[i];

    try {
      // @ts-ignore - Uint8Array is compatible with Blob constructor
      const blob = new Blob([file.bytes], { type: 'application/pdf' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = file.filename;
      link.style.display = 'none';
      document.body.appendChild(link);
      link.click();

      setTimeout(() => {
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
      }, 100);

      if (i < pdfFiles.length - 1) {
        await new Promise(resolve => setTimeout(resolve, delayMs));
      }
    } catch (error) {
      console.error(`Error downloading ${file.filename}:`, error);
      // Continue with next file even if one fails
    }
  }
}

/**
 * Download a single PDF file
 * @param pdfBytes PDF bytes to download
 * @param filename Filename for the download
 */
export function downloadSplitPdf(pdfBytes: Uint8Array, filename: string): void {
  try {
    // @ts-ignore - Uint8Array is compatible with Blob constructor
    const blob = new Blob([pdfBytes as BlobPart], { type: 'application/pdf' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 100);
  } catch (error) {
    console.error('Error downloading PDF:', error);
    throw error;
  }
}
