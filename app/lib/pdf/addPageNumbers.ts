import { rgb } from 'pdf-lib';
import { loadPdfLib, PdfToolError } from './pdfErrors';
import { isAllPages, parsePageRanges } from './pageRange';
import { getPageView, placeTextInView } from './pageGeometry';
import { prepareText, UnsupportedCharactersError } from './unicodeText';

export type PageNumberPosition = 'top-left' | 'top-center' | 'top-right' | 'bottom-left' | 'bottom-center' | 'bottom-right';

export interface PageNumberOptions {
  position?: PageNumberPosition;
  /** Format string with `{page}` and `{total}` placeholders, e.g. "Page {page} of {total}". */
  format?: string;
  /** Number printed on the first numbered page (default 1). */
  startNumber?: number;
  fontSize?: number;
  /** Pages to number (default: all). */
  pageRange?: string;
  /** Leave the first N pages (cover sheet, table of contents) without a number. */
  skipFirst?: number;
  /**
   * Distance in points between the number and the page edges (both axes). When omitted the
   * legacy insets are used: 50pt from the left/right edge, 30pt from the top/bottom edge.
   */
  margin?: number;
}

/** Format presets offered by the UI; the value is the `format` string the lib understands. */
export const PAGE_NUMBER_FORMATS = {
  number: '{page}',
  pageNumber: 'Page {page}',
  numberOfTotal: '{page} / {total}',
  pageNumberOfTotal: 'Page {page} of {total}',
} as const;
export type PageNumberFormatKey = keyof typeof PAGE_NUMBER_FORMATS;

export const PAGE_NUMBER_FONT_SIZE = { min: 6, max: 72, default: 12 } as const;
export const PAGE_NUMBER_MARGIN = { min: 0, max: 200, default: 30 } as const;

const LEGACY_MARGIN_X = 50;
const LEGACY_MARGIN_Y = 30;

/**
 * Add page numbers to PDF
 */
export async function addPageNumbers(
  file: File,
  options: PageNumberOptions = {}
): Promise<Uint8Array> {
  const {
    position = 'bottom-center',
    format = PAGE_NUMBER_FORMATS.number,
    startNumber = 1,
    fontSize = PAGE_NUMBER_FONT_SIZE.default,
    pageRange,
    skipFirst = 0,
    margin,
  } = options;

  const pdfDoc = await loadPdfLib(file);
  const totalPages = pdfDoc.getPageCount();

  const inRange = isAllPages(pageRange)
    ? Array.from({ length: totalPages }, (_, i) => i)
    : parsePageRanges(pageRange, totalPages);
  const skip = Number.isFinite(skipFirst) ? Math.max(0, Math.floor(skipFirst)) : 0;
  const pagesToNumber = inRange.filter((index) => index >= skip);
  if (pagesToNumber.length === 0) {
    throw new PdfToolError(
      'INVALID_PAGE_RANGE',
      `Every page is skipped (the document has ${totalPages} page${totalPages === 1 ? '' : 's'}). Lower "Skip first pages" or change the page selection.`,
    );
  }

  const size = Number.isFinite(fontSize) && fontSize > 0 ? fontSize : PAGE_NUMBER_FONT_SIZE.default;
  const start = Number.isFinite(startNumber) ? Math.floor(startNumber) : 1;
  // "of {total}" is the last number printed, so "Page 2 of 10" stays right when a cover is skipped.
  const total = start + pagesToNumber.length - 1;
  const labels = pagesToNumber.map((_, i) =>
    format.replace(/{page}/g, String(start + i)).replace(/{total}/g, String(total)),
  );

  // The format may carry localised words ("Сторінка 3"), so the font is chosen per document.
  const { font, texts, missing } = await prepareText(pdfDoc, labels, { singleLine: true });
  if (missing.length > 0) throw new UnsupportedCharactersError(missing);

  const marginX = margin !== undefined && Number.isFinite(margin) ? Math.max(0, margin) : LEGACY_MARGIN_X;
  const marginY = margin !== undefined && Number.isFinite(margin) ? Math.max(0, margin) : LEGACY_MARGIN_Y;

  pagesToNumber.forEach((pageIndex, i) => {
    const page = pdfDoc.getPage(pageIndex);
    // Everything is computed in the displayed frame (CropBox, /Rotate applied) so the number sits
    // at the edge the reader sees, upright, on rotated scans and cropped pages alike.
    const view = getPageView(page);
    const text = texts[i];
    const textWidth = font.widthOfTextAtSize(text, size);

    let x: number;
    switch (position) {
      case 'top-left':
      case 'bottom-left':
        x = marginX;
        break;
      case 'top-right':
      case 'bottom-right':
        x = view.viewWidth - marginX - textWidth;
        break;
      default:
        x = (view.viewWidth - textWidth) / 2;
    }
    // Top positions: baseline `marginY` below the top edge; bottom: `marginY` above the bottom edge.
    let baseline = position.startsWith('top') ? marginY : view.viewHeight - marginY;

    // Never off the page, whatever the margins or page size.
    x = Math.min(Math.max(0, x), Math.max(0, view.viewWidth - textWidth));
    baseline = Math.min(Math.max(size * 0.75, baseline), view.viewHeight);

    const place = placeTextInView(view, { x, baseline });
    page.drawText(text, {
      x: place.x,
      y: place.y,
      size,
      font,
      color: rgb(0, 0, 0),
      rotate: place.rotate,
    });
  });

  return await pdfDoc.save();
}

/**
 * Download numbered PDF
 */
export function downloadNumberedPdf(pdfBytes: Uint8Array, filename: string): void {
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
