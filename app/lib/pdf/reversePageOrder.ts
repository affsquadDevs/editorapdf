import { loadPdfLib } from './pdfErrors';
import { planReverse, pruneUnreachableObjects, rearrangePages } from './pageOps';

/**
 * Reverse the order of all pages in a PDF.
 *
 * Works IN PLACE on the loaded document (page objects keep their refs), so bookmarks, internal
 * links, metadata, forms and attachments survive the flip.
 *
 * @param file PDF file
 * @returns PDF bytes with pages in reversed order
 */
export async function reversePageOrder(
  file: File
): Promise<Uint8Array> {
  const doc = await loadPdfLib(file, { updateMetadata: false });
  const totalPages = doc.getPageCount();

  if (totalPages === 0) {
    throw new Error('PDF has no pages to reverse');
  }

  rearrangePages(doc, planReverse(totalPages));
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
