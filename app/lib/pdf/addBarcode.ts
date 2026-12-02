import { drawCodeOnPage, resolveCodePages } from './addQrCode';
import { loadPdfLib, toUserMessage } from './pdfErrors';

export type BarcodeFormat =
  | 'CODE128'
  | 'CODE39'
  | 'EAN13'
  | 'UPC'
  | 'ITF14'
  | 'QR';

export interface BarcodeOptions {
  data: string;
  type?: BarcodeFormat;
  pageRange?: string;
  /** Normalized center: x,y in [0,1]; y=0 top, y=1 bottom (see CODE_PAGE_MARGIN_PT in addQrCode). */
  position?: { x: number; y: number };
  /** Width and height in PDF points (72 pt = 1 inch). */
  width?: number;
  height?: number;
  pageNumber?: number;
}

export type BarcodeErrorCode =
  | 'EMPTY'
  | 'EAN13_LENGTH'
  | 'UPC_LENGTH'
  | 'ITF14_LENGTH'
  | 'CHECK_DIGIT'
  | 'CODE39_CHARSET'
  | 'CODE128_ASCII'
  | 'RENDER_FAILED';

const BARCODE_ERROR_MESSAGES: Record<BarcodeErrorCode, string> = {
  EMPTY: 'Barcode data is required',
  EAN13_LENGTH: 'EAN-13 requires 12 or 13 digits',
  UPC_LENGTH: 'UPC-A requires 11 or 12 digits',
  ITF14_LENGTH: 'ITF-14 requires 13 or 14 digits',
  CHECK_DIGIT:
    'Wrong check digit: for "{data}" the last digit should be {expected}. Enter the first {length} digits only and it will be added for you.',
  CODE39_CHARSET: 'Code 39 can only contain digits, letters A-Z, space and - . $ / + % (not allowed: {chars})',
  CODE128_ASCII: 'Code 128 can only encode ASCII characters, not {chars}',
  RENDER_FAILED: 'Could not generate this barcode for the given data',
};

function interpolate(template: string, params: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (m, key: string) => (key in params ? String(params[key]) : m));
}

/** Validation / generation failure with a stable code (+ params) so the UI can localise it. */
export class BarcodeError extends Error {
  readonly code: BarcodeErrorCode;
  readonly params: Record<string, string | number>;
  readonly cause?: unknown;

  constructor(code: BarcodeErrorCode, params: Record<string, string | number> = {}, options?: { cause?: unknown }) {
    super(interpolate(BARCODE_ERROR_MESSAGES[code], params));
    this.name = 'BarcodeError';
    this.code = code;
    this.params = params;
    if (options && 'cause' in options) this.cause = options.cause;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/** Duck-typed: class identity is unreliable across minified chunks. */
export function isBarcodeError(err: unknown): err is BarcodeError {
  return err instanceof Error && err.name === 'BarcodeError' && typeof (err as { code?: unknown }).code === 'string';
}

/**
 * User-facing message for anything addBarcode / renderBarcodeToPngBytes can throw. `t(key,
 * fallback)` is the translator; keys are `tools.barcode.err.<CODE>` and may use the same `{param}`
 * placeholders as the English text. Unknown errors become `fallback` (never a raw stack).
 */
export function barcodeErrorMessage(err: unknown, t: (key: string, fallback: string) => string, fallback: string): string {
  if (isBarcodeError(err)) return interpolate(t(`tools.barcode.err.${err.code}`, err.message), err.params);
  return toUserMessage(err, fallback);
}

const DIGITS_ONLY = /^\d+$/;
// JsBarcode's own rules (CODE39/index.js, CODE128.js): Code 39 after upper-casing, Code 128 ASCII.
const CODE39_CHARSET = /^[0-9A-Z\-. $/+%]+$/;
const CODE128_CHARSET = /^[\x00-\x7F]+$/;

/** GS1 modulo-10 check digit (EAN-13, UPC-A, ITF-14): weights 3,1,3,1,... from the right. */
export function gs1CheckDigit(digits: string): number {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    const weight = (digits.length - i) % 2 === 1 ? 3 : 1;
    sum += Number(digits[i]) * weight;
  }
  return (10 - (sum % 10)) % 10;
}

function distinctChars(text: string, allowed: RegExp): string {
  const bad = Array.from(new Set(Array.from(text).filter((ch) => !allowed.test(ch))));
  return bad.map((ch) => `"${ch}"`).join(' ');
}

function validateGs1(t: string, lengthCode: BarcodeErrorCode, short: number): void {
  if (!DIGITS_ONLY.test(t) || (t.length !== short && t.length !== short + 1)) {
    throw new BarcodeError(lengthCode);
  }
  if (t.length === short + 1) {
    const expected = gs1CheckDigit(t.slice(0, short));
    if (Number(t[short]) !== expected) {
      throw new BarcodeError('CHECK_DIGIT', { data: t, expected, length: short });
    }
  }
}

/** Throws a BarcodeError when JsBarcode (or the QR encoder) would reject `data` for `format`. */
export function validateBarcodeData(data: string, format: BarcodeFormat): void {
  const t = data.trim();
  if (!t) throw new BarcodeError('EMPTY');
  switch (format) {
    case 'EAN13':
      validateGs1(t, 'EAN13_LENGTH', 12);
      break;
    case 'UPC':
      validateGs1(t, 'UPC_LENGTH', 11);
      break;
    case 'ITF14':
      validateGs1(t, 'ITF14_LENGTH', 13);
      break;
    case 'CODE39': {
      const upper = t.toUpperCase();
      if (!CODE39_CHARSET.test(upper)) {
        throw new BarcodeError('CODE39_CHARSET', { chars: distinctChars(upper, CODE39_CHARSET) });
      }
      break;
    }
    case 'CODE128':
      if (!CODE128_CHARSET.test(t)) {
        throw new BarcodeError('CODE128_ASCII', { chars: distinctChars(t, CODE128_CHARSET) });
      }
      break;
    default:
      break;
  }
}

/**
 * Size the code is actually drawn at inside the user's `width x height` box: a QR must stay
 * square (side = the smaller box side, centred), linear symbologies fill the box. Shared with the
 * preview so both show the same thing.
 */
export function barcodeDrawSize(format: BarcodeFormat, width: number, height: number): { width: number; height: number } {
  if (format === 'QR') {
    const side = Math.min(width, height);
    return { width: side, height: side };
  }
  return { width, height };
}

/**
 * Renders barcode or QR to PNG bytes (browser canvas).
 * Used by addBarcode and the preview component. `targetAspect` (box width / height) makes the
 * linear bitmap match the box it will be stretched into, so bars and digits keep their shape.
 */
export async function renderBarcodeToPngBytes(
  data: string,
  format: BarcodeFormat,
  pixelBarHeight: number,
  targetAspect?: number,
): Promise<Uint8Array> {
  const trimmed = data.trim();
  validateBarcodeData(trimmed, format);

  if (format === 'QR') {
    let dataUrl: string;
    try {
      const { default: QRCode } = await import('qrcode');
      dataUrl = await QRCode.toDataURL(trimmed, {
        errorCorrectionLevel: 'M',
        margin: 1,
        width: Math.min(512, Math.max(128, pixelBarHeight * 4)),
      });
    } catch (e) {
      throw new BarcodeError('RENDER_FAILED', {}, { cause: e });
    }
    const base64Data = dataUrl.split(',')[1];
    return Uint8Array.from(atob(base64Data), (c) => c.charCodeAt(0));
  }

  const canvas = document.createElement('canvas');
  const jsFormat =
    format === 'ITF14' ? 'ITF14' : format === 'UPC' ? 'UPC' : format;

  try {
    const { default: JsBarcode } = await import('jsbarcode');
    const render = (barHeight: number) =>
      JsBarcode(canvas, trimmed, {
        format: jsFormat as string,
        width: 3,
        height: barHeight,
        displayValue: true,
        margin: 10,
        background: '#ffffff',
        lineColor: '#000000',
      });

    const h0 = Math.max(40, Math.min(200, pixelBarHeight));
    render(h0);
    if (targetAspect && Number.isFinite(targetAspect) && targetAspect > 0) {
      // Everything but the bars (margins + human-readable text) has a fixed pixel height, so
      // solve for the bar height that gives the canvas the box's aspect ratio.
      const overhead = canvas.height - h0;
      const h1 = Math.round(Math.max(20, Math.min(600, canvas.width / targetAspect - overhead)));
      if (Math.abs(h1 - h0) > 1) render(h1);
    }
  } catch (e) {
    // JsBarcode throws a plain STRING for invalid input (ErrorHandler.js: `throw e.message`).
    throw new BarcodeError('RENDER_FAILED', {}, { cause: typeof e === 'string' ? new Error(e) : e });
  }

  const barcodeDataUrl = canvas.toDataURL('image/png');
  const base64Data = barcodeDataUrl.split(',')[1];
  return Uint8Array.from(atob(base64Data), (c) => c.charCodeAt(0));
}

/**
 * Add barcode (linear or QR) to PDF pages.
 */
export async function addBarcode(file: File, options: BarcodeOptions): Promise<Uint8Array> {
  const {
    data,
    type = 'CODE128',
    pageRange,
    position = { x: 0.5, y: 0.92 },
    width = 200,
    height = 56,
    pageNumber,
  } = options;

  validateBarcodeData(data, type);

  const drawn = barcodeDrawSize(type, width, height);
  const pixelBarHeight = Math.max(40, Math.min(200, Math.round(height * 1.5)));
  const imageBytes = await renderBarcodeToPngBytes(data, type, pixelBarHeight, drawn.width / drawn.height);

  const pdfDoc = await loadPdfLib(file);
  const pagesToModify = resolveCodePages(pageRange, pageNumber, pdfDoc.getPageCount());

  const barcodeImage = await pdfDoc.embedPng(imageBytes);

  for (const pageIndex of pagesToModify) {
    drawCodeOnPage(pdfDoc.getPage(pageIndex), barcodeImage, position, drawn.width, drawn.height);
  }

  return pdfDoc.save();
}

export function downloadBarcodePdf(pdfBytes: Uint8Array, filename: string): void {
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
