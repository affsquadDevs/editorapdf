import { degrees } from 'pdf-lib';
import { loadPdfLib } from './pdfErrors';
import { pruneUnreachableObjects } from './pageOps';

const VALID_ANGLES = [0, 90, 180, 270];

/**
 * Rotate pages in a PDF.
 *
 * The rotation is applied IN PLACE on the loaded document: only the /Rotate entry of the chosen
 * pages changes, so bookmarks, metadata, forms, attachments, internal links and shared resources
 * all stay exactly as they were (rebuilding the file with copyPages dropped all of that and
 * duplicated shared fonts/images once per page).
 *
 * @param file PDF file
 * @param rotations Map of page number (1-based) to the rotation to ADD (0, 90, 180, 270)
 * @returns PDF bytes with rotated pages
 */
export async function rotatePages(
  file: File,
  rotations: { [pageNumber: number]: number }
): Promise<Uint8Array> {
  if (Object.keys(rotations).length === 0) {
    throw new Error('Please select at least one page to rotate');
  }

  const doc = await loadPdfLib(file, { updateMetadata: false });
  const totalPages = doc.getPageCount();

  for (const pageNumberStr of Object.keys(rotations)) {
    const pageNumber = parseInt(pageNumberStr, 10);
    if (isNaN(pageNumber) || pageNumber < 1 || pageNumber > totalPages) {
      throw new Error(`Invalid page number: ${pageNumber}`);
    }
    const rotation = rotations[pageNumber];
    if (!VALID_ANGLES.includes(rotation)) {
      throw new Error(`Invalid rotation angle: ${rotation}. Must be 0, 90, 180, or 270.`);
    }
  }

  for (const pageNumberStr of Object.keys(rotations)) {
    const pageNumber = parseInt(pageNumberStr, 10);
    const delta = rotations[pageNumber];
    if (delta === 0) continue;
    const page = doc.getPage(pageNumber - 1);
    // getRotation() resolves a /Rotate inherited from a parent /Pages node; the new value is
    // written on the leaf itself. Normalised to 0..359 (a negative or >=360 /Rotate confuses viewers).
    const current = page.getRotation().angle;
    page.setRotation(degrees((((current + delta) % 360) + 360) % 360));
  }

  pruneUnreachableObjects(doc);
  return doc.save();
}

export { downloadPdf } from './deletePages';
