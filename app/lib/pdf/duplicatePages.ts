import { parsePageRange } from './splitPdf';
import { loadPdfLib } from './pdfErrors';
import { planDuplicate, pruneUnreachableObjects, rearrangePages } from './pageOps';

/**
 * Duplicate pages in a PDF.
 *
 * Works IN PLACE on the loaded document: every copy becomes an independent page object (the old
 * output listed the same page object several times in /Kids, which pdf.js rejects as a circular
 * page tree and which made edits on a "copy" change the original), content streams and resources
 * are shared by reference (no size bloat), and bookmarks, metadata, forms and internal links stay.
 *
 * @param file PDF file
 * @param pageRangeString Page range string (e.g., "1-3, 5, 8-10")
 * @param numberOfCopies Number of times to duplicate each selected page (default: 1)
 * @returns PDF bytes with duplicated pages
 */
export async function duplicatePages(
  file: File,
  pageRangeString: string,
  numberOfCopies: number = 1
): Promise<Uint8Array> {
  if (!pageRangeString.trim()) {
    throw new Error('Please specify which pages to duplicate');
  }

  if (!Number.isInteger(numberOfCopies) || numberOfCopies < 1 || numberOfCopies > 10) {
    throw new Error('Number of copies must be between 1 and 10');
  }

  const doc = await loadPdfLib(file, { updateMetadata: false });
  const totalPages = doc.getPageCount();

  const pagesToDuplicate = parsePageRange(pageRangeString, totalPages);

  if (pagesToDuplicate.length === 0) {
    throw new Error('No valid pages found in the specified range');
  }

  rearrangePages(doc, planDuplicate(totalPages, pagesToDuplicate, numberOfCopies));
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
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 100);
  } catch (error) {
    console.error('Error downloading PDF:', error);
    throw error;
  }
}
