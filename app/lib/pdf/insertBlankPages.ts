import { loadPdfLib } from './pdfErrors';
import { blankPageLike, planInsertBlank, pruneUnreachableObjects, rearrangePages } from './pageOps';

export type InsertPosition = 'beginning' | 'end' | 'after';

/**
 * Insert blank pages into a PDF.
 *
 * Works IN PLACE on the loaded document so bookmarks, metadata, forms and internal links survive.
 * The blank pages take the visible size (CropBox) and the /Rotate of the page they are inserted
 * next to - page 1 for 'beginning', the last page for 'end', page N for 'after' N - so a blank
 * added to a landscape scan or next to a differently sized page looks like its neighbour.
 *
 * @param file PDF file
 * @param position Where to insert: 'beginning', 'end', or 'after'
 * @param numberOfPages Number of blank pages to insert
 * @param afterPageNumber If position is 'after', the page number after which to insert (1-based)
 * @returns PDF bytes with blank pages inserted
 */
export async function insertBlankPages(
  file: File,
  position: InsertPosition,
  numberOfPages: number,
  afterPageNumber?: number
): Promise<Uint8Array> {
  if (!Number.isInteger(numberOfPages) || numberOfPages < 1 || numberOfPages > 100) {
    throw new Error('Number of pages must be between 1 and 100');
  }

  const doc = await loadPdfLib(file, { updateMetadata: false });
  const totalPages = doc.getPageCount();

  if (position === 'after') {
    if (
      afterPageNumber === undefined ||
      !Number.isInteger(afterPageNumber) ||
      afterPageNumber < 1 ||
      afterPageNumber > totalPages
    ) {
      throw new Error(`Page number must be between 1 and ${totalPages}`);
    }
  }

  const insertAt = position === 'beginning' ? 0 : position === 'end' ? totalPages : afterPageNumber!;
  const referenceIndex = position === 'beginning' ? 0 : insertAt - 1;
  const blank = blankPageLike(doc.getPage(referenceIndex));

  rearrangePages(doc, planInsertBlank(totalPages, insertAt, numberOfPages, blank));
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
