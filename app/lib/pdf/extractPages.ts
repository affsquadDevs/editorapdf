import { parsePageRange } from './splitPdf';
import { downloadPdf } from './deletePages';
import { loadPdfLib, PdfToolError } from './pdfErrors';
import { planKeep, pruneUnreachableObjects, rearrangePages } from './pageOps';

/**
 * Extract pages from a PDF into a new PDF.
 *
 * The output is the source document reduced to the selected pages: links between extracted pages,
 * their form fields, bookmarks, named destinations, hidden layers and metadata survive, and the
 * pages that were not selected are not left behind in the bytes (no orphan page objects).
 * @param file PDF file
 * @param pageRangeString Page range string (e.g., "1-3, 5, 8-10")
 * @returns PDF bytes with extracted pages
 */
export async function extractPages(
  file: File,
  pageRangeString: string
): Promise<Uint8Array> {
  if (!pageRangeString.trim()) {
    throw new PdfToolError('INVALID_PAGE_RANGE', 'Please specify which pages to extract');
  }

  const doc = await loadPdfLib(file, { updateMetadata: false });
  const totalPages = doc.getPageCount();

  const pagesToExtract = parsePageRange(pageRangeString, totalPages);

  // INVALID_PAGE_RANGE so the UI shows the text verbatim instead of a generic fallback.
  if (pagesToExtract.length === 0) {
    throw new PdfToolError('INVALID_PAGE_RANGE', 'No valid pages found in the specified range');
  }

  rearrangePages(doc, planKeep(pagesToExtract));
  // The prune is what removes the non-selected pages' objects from the file; not optional.
  pruneUnreachableObjects(doc);
  return doc.save();
}

export { downloadPdf };
