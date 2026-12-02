import { parsePageRange } from './splitPdf';
import { loadPdfLib, PdfToolError } from './pdfErrors';
import { planDelete, pruneUnreachableObjects, rearrangePages } from './pageOps';

/**
 * Delete pages from a PDF.
 *
 * Works in place on the loaded document (no copyPages into an empty file), so links between the
 * remaining pages, bookmarks, form fields, named destinations, hidden layers and metadata survive,
 * while the removed pages - and everything only they referenced - are really gone from the bytes.
 * @param file PDF file
 * @param pageRangeString Page range string (e.g., "1-3, 5, 8-10")
 * @returns PDF bytes with pages removed
 */
export async function deletePages(
  file: File,
  pageRangeString: string
): Promise<Uint8Array> {
  if (!pageRangeString.trim()) {
    throw new PdfToolError('INVALID_PAGE_RANGE', 'Please specify which pages to delete');
  }

  const doc = await loadPdfLib(file, { updateMetadata: false });
  const totalPages = doc.getPageCount();

  const pagesToDelete = parsePageRange(pageRangeString, totalPages);

  // Selection guards are INVALID_PAGE_RANGE so the UI shows them verbatim instead of a generic text.
  if (pagesToDelete.length === 0) {
    throw new PdfToolError('INVALID_PAGE_RANGE', 'No valid pages found in the specified range');
  }

  if (pagesToDelete.length === totalPages) {
    throw new PdfToolError('INVALID_PAGE_RANGE', `Cannot delete all ${totalPages} pages. At least one page must remain.`);
  }

  rearrangePages(doc, planDelete(totalPages, pagesToDelete));
  // The prune is what removes the deleted pages' objects from the file; not optional.
  pruneUnreachableObjects(doc);
  return doc.save();
}

/**
 * Download a PDF file
 * @param pdfBytes PDF bytes to download
 * @param filename Filename for the download
 */
export function downloadPdf(pdfBytes: Uint8Array, filename: string): void {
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
    // Clean up after a short delay to ensure the download has started
    setTimeout(() => {
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    }, 100);
  } catch (error) {
    console.error('Error downloading PDF:', error);
    throw error;
  }
}
