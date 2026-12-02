import type { PDFImage, PDFPage } from 'pdf-lib';
import {
  clampRectToView,
  getPageView,
  normalizedToView,
  placeRectInView,
  type PageView,
  type Point,
  type ViewRect,
} from './pageGeometry';
import { loadPdfLib, PdfToolError, toUserMessage } from './pdfErrors';
import { isAllPages, parsePageRanges } from './pageRange';

export { MM_TO_PT } from './pdfUnits';

/**
 * Anchor semantic shared by add-qr-code and add-barcode (libs AND previews):
 *
 *   `position` is the normalised CENTRE of the code on the page as the user sees it (pdf.js
 *   view: origin top-left, y down, /Rotate and CropBox applied), x/y in 0..1. The code is never
 *   resized to fit; if the requested centre would push it over a page edge it is shifted inward
 *   so the whole code stays on the visible page with CODE_PAGE_MARGIN_PT of white around it, and
 *   a code larger than the page is centred. The stored position is NOT rewritten by that shift,
 *   so quick-position presets keep their highlight and the preview and the output always agree.
 */
export const CODE_PAGE_MARGIN_PT = 4;

/** Rect (view space) the code is drawn into for a centre + size: clamped, never resized. */
export function clampCodeRect(view: PageView, center: Point, width: number, height: number): ViewRect {
  return clampRectToView(
    view,
    { x: center.x - width / 2, y: center.y - height / 2, width, height },
    CODE_PAGE_MARGIN_PT,
  );
}

/** Draws `image` centred on the normalised `position` of the DISPLAYED page, upright on screen. */
export function drawCodeOnPage(
  page: PDFPage,
  image: PDFImage,
  position: { x: number; y: number },
  width: number,
  height: number,
): void {
  const view = getPageView(page);
  const center = normalizedToView(view, position.x, position.y);
  const rect = clampCodeRect(view, center, width, height);
  const p = placeRectInView(view, rect);
  page.drawImage(image, { x: p.x, y: p.y, width: p.width, height: p.height, rotate: p.rotate });
}

/** 0-based page indices for a "pages" input; strict (no silent clamping to the first/last page). */
export function resolveCodePages(pageRange: string | undefined, pageNumber: number | undefined, totalPages: number): number[] {
  if (pageNumber !== undefined) {
    if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > totalPages) {
      throw new PdfToolError(
        'INVALID_PAGE_RANGE',
        `Page ${pageNumber} does not exist: this PDF has ${totalPages} page${totalPages === 1 ? '' : 's'}.`,
      );
    }
    return [pageNumber - 1];
  }
  if (isAllPages(pageRange)) return Array.from({ length: totalPages }, (_, i) => i);
  return parsePageRanges(pageRange, totalPages, { reversedRanges: 'error' });
}

export type QrCodeErrorCode = 'EMPTY' | 'TOO_LONG' | 'RENDER_FAILED';

const QR_ERROR_MESSAGES: Record<QrCodeErrorCode, string> = {
  EMPTY: 'QR code content is required',
  TOO_LONG: 'The amount of data is too big to be stored in a QR code. Shorten the text or URL.',
  RENDER_FAILED: 'Could not generate a QR code for this content.',
};

/** Validation / generation failure with a stable code so the UI can localise it. */
export class QrCodeError extends Error {
  readonly code: QrCodeErrorCode;
  readonly cause?: unknown;

  constructor(code: QrCodeErrorCode, options?: { cause?: unknown }) {
    super(QR_ERROR_MESSAGES[code]);
    this.name = 'QrCodeError';
    this.code = code;
    if (options && 'cause' in options) this.cause = options.cause;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/** Duck-typed: class identity is unreliable across minified chunks. */
export function isQrCodeError(err: unknown): err is QrCodeError {
  return err instanceof Error && err.name === 'QrCodeError' && typeof (err as { code?: unknown }).code === 'string';
}

/**
 * User-facing message for anything addQrCode can throw. `t(key, fallback)` is the translator; keys
 * are `tools.qrCode.err.<CODE>`. Unknown errors become `fallback` (never a raw stack).
 */
export function qrErrorMessage(err: unknown, t: (key: string, fallback: string) => string, fallback: string): string {
  if (isQrCodeError(err)) return t(`tools.qrCode.err.${err.code}`, err.message);
  return toUserMessage(err, fallback);
}

/** A bare scheme ("https://", the input's pre-filled value) carries no information. */
export function isBlankQrContent(content: string): boolean {
  const text = content.trim();
  return text.length === 0 || /^[a-z][a-z0-9+.-]*:\/\/$/i.test(text);
}

export interface QrCodeOptions {
  content: string; // QR code content
  pageRange?: string;
  /** Normalized center: x,y in [0,1]; y=0 top, y=1 bottom of page (see CODE_PAGE_MARGIN_PT). */
  position?: { x: number; y: number };
  /** Square side length in PDF points (72 pt = 1 inch). */
  size?: number;
  pageNumber?: number; // Specific page (1-based)
}

/** PNG bytes of the QR for `content`; the same encoder settings as the preview. */
export async function renderQrToPngBytes(content: string, pixelSize: number): Promise<Uint8Array> {
  const text = content.trim();
  if (isBlankQrContent(text)) throw new QrCodeError('EMPTY');
  let qrDataUrl: string;
  try {
    const { default: QRCode } = await import('qrcode');
    qrDataUrl = await QRCode.toDataURL(text, {
      width: Math.min(2048, Math.max(128, Math.round(pixelSize))),
      margin: 1,
      errorCorrectionLevel: 'M',
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new QrCodeError(/too big|too long|capacity/i.test(msg) ? 'TOO_LONG' : 'RENDER_FAILED', { cause: e });
  }
  const base64Data = qrDataUrl.split(',')[1];
  return Uint8Array.from(atob(base64Data), (c) => c.charCodeAt(0));
}

/**
 * Add QR code to PDF
 */
export async function addQrCode(
  file: File,
  options: QrCodeOptions
): Promise<Uint8Array> {
  const {
    content,
    pageRange,
    position = { x: 0.9, y: 0.9 },
    size = 100,
    pageNumber,
  } = options;

  // 4 px per pt keeps the modules crisp in print at any slider size.
  const imageBytes = await renderQrToPngBytes(content, size * 4);

  const pdfDoc = await loadPdfLib(file);
  const pagesToModify = resolveCodePages(pageRange, pageNumber, pdfDoc.getPageCount());

  const qrImage = await pdfDoc.embedPng(imageBytes);
  for (const pageIndex of pagesToModify) {
    drawCodeOnPage(pdfDoc.getPage(pageIndex), qrImage, position, size, size);
  }

  return await pdfDoc.save();
}

/**
 * Download PDF with QR code
 */
export function downloadQrCodePdf(pdfBytes: Uint8Array, filename: string): void {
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
