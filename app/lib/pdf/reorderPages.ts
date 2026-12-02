import { loadPdfLib } from './pdfErrors';
import { planKeep, pruneUnreachableObjects, rearrangePages } from './pageOps';

/**
 * Put the pages of a PDF into a new order.
 *
 * Works IN PLACE on the loaded document (page objects keep their refs), so bookmarks, internal
 * links, metadata, forms and attachments survive and shared fonts/images are not duplicated.
 *
 * @param file PDF file
 * @param order 0-based ORIGINAL page indices in the new order; must list every page exactly once
 * @returns PDF bytes with the pages rearranged
 */
export async function reorderPages(file: File, order: number[]): Promise<Uint8Array> {
  if (order.length === 0) {
    throw new Error('Please arrange the pages before saving');
  }

  const doc = await loadPdfLib(file, { updateMetadata: false });
  const totalPages = doc.getPageCount();

  if (order.length !== totalPages) {
    throw new Error(`The new order lists ${order.length} pages but the PDF has ${totalPages}`);
  }
  const seen = new Set<number>();
  for (const index of order) {
    if (!Number.isInteger(index) || index < 0 || index >= totalPages || seen.has(index)) {
      throw new Error('The new order must contain every page of the PDF exactly once');
    }
    seen.add(index);
  }

  rearrangePages(doc, planKeep(order));
  pruneUnreachableObjects(doc);
  return doc.save();
}

export { downloadPdf } from './deletePages';
