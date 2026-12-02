import { loadPdfLib } from './pdfErrors';
import { isAllPages, parsePageRanges } from './pageRange';
import { getPageView, viewRectToPdfRect } from './pageGeometry';
import { PT_TO_MM } from './pdfUnits';

/** Margins in points, measured from the edges of the page AS DISPLAYED (top = what the viewer shows on top). */
export interface CropMargins {
  top?: number;
  right?: number;
  bottom?: number;
  left?: number;
}

export interface CropOptions {
  /** Pages to crop ("2, 4-6"); empty or "all" = every page. */
  pageRange?: string;
  margins?: CropMargins;
}

export type CropMarginsErrorCode = 'MARGINS_INVALID' | 'MARGINS_TOO_LARGE';

/**
 * Thrown before any page is touched when the margins cannot be applied. `pageNumber` and the
 * page size (mm) are set for MARGINS_TOO_LARGE so the UI can localise the message.
 */
export class CropMarginsError extends Error {
  readonly code: CropMarginsErrorCode;
  readonly pageNumber?: number;
  readonly pageWidthMm?: number;
  readonly pageHeightMm?: number;

  constructor(code: CropMarginsErrorCode, message: string, page?: { pageNumber: number; widthMm: number; heightMm: number }) {
    super(message);
    this.name = 'CropMarginsError';
    this.code = code;
    if (page) {
      this.pageNumber = page.pageNumber;
      this.pageWidthMm = page.widthMm;
      this.pageHeightMm = page.heightMm;
    }
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/** The smallest visible page we still accept after cropping, in points. */
const MIN_REMAINING_PT = 1;

function normalizeMargins(margins: CropMargins | undefined): Required<CropMargins> {
  const pick = (v: number | undefined) => (v === undefined || v === null ? 0 : v);
  const m = { top: pick(margins?.top), right: pick(margins?.right), bottom: pick(margins?.bottom), left: pick(margins?.left) };
  for (const [side, value] of Object.entries(m)) {
    if (!Number.isFinite(value) || value < 0) {
      throw new CropMarginsError('MARGINS_INVALID', `The ${side} crop margin must be a number of 0 or more.`);
    }
  }
  return m;
}

/**
 * Crop PDF pages by trimming margins from the visible page (CropBox ∩ MediaBox). Only the CropBox
 * is written, so the content underneath survives and the crop can be undone in a PDF editor.
 * Margins are given in the orientation the page is displayed in, so "top" on a /Rotate 90 page
 * trims the edge the user sees on top.
 */
export async function cropPages(file: File, options: CropOptions = {}): Promise<Uint8Array> {
  const { pageRange } = options;
  const margins = normalizeMargins(options.margins);

  const pdfDoc = await loadPdfLib(file, { updateMetadata: false });
  const totalPages = pdfDoc.getPageCount();

  const pagesToCrop = isAllPages(pageRange)
    ? Array.from({ length: totalPages }, (_, i) => i)
    : parsePageRanges(pageRange, totalPages);

  const hasMargins = margins.top > 0 || margins.right > 0 || margins.bottom > 0 || margins.left > 0;
  if (!hasMargins) {
    // Nothing to trim: leave every page box exactly as it was (rewriting the CropBox would
    // un-crop files that already carry one).
    return pdfDoc.save();
  }

  // Validate every page first so a mixed-size document fails atomically.
  const planned: Array<{ index: number; rect: [number, number, number, number] }> = [];
  for (const pageIndex of pagesToCrop) {
    const page = pdfDoc.getPage(pageIndex);
    const view = getPageView(page);
    const rect = {
      x: margins.left,
      y: margins.top,
      width: view.viewWidth - margins.left - margins.right,
      height: view.viewHeight - margins.top - margins.bottom,
    };
    if (rect.width < MIN_REMAINING_PT || rect.height < MIN_REMAINING_PT) {
      const widthMm = Math.round(view.viewWidth * PT_TO_MM * 10) / 10;
      const heightMm = Math.round(view.viewHeight * PT_TO_MM * 10) / 10;
      throw new CropMarginsError(
        'MARGINS_TOO_LARGE',
        `The crop margins are larger than page ${pageIndex + 1} (${widthMm} x ${heightMm} mm). Reduce the margins so part of the page remains.`,
        { pageNumber: pageIndex + 1, widthMm, heightMm },
      );
    }
    planned.push({ index: pageIndex, rect: viewRectToPdfRect(view, rect) });
  }

  for (const { index, rect } of planned) {
    const [x1, y1, x2, y2] = rect;
    pdfDoc.getPage(index).setCropBox(x1, y1, x2 - x1, y2 - y1);
  }

  return pdfDoc.save();
}

/**
 * Download cropped PDF
 */
export function downloadCroppedPdf(pdfBytes: Uint8Array, filename: string): void {
  const blob = new Blob([pdfBytes as BlobPart], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename.endsWith('.pdf') ? filename : `${filename}.pdf`;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
