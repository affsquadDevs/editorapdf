// Type-only: pdfjsLoader (and through it every pdf.js preview component) imports this module, and
// its whole reason to exist is keeping the engines out of the first-load bundle, so pdf-lib is
// loaded on demand inside loadPdfLib().
import type { PDFDocument, LoadOptions } from 'pdf-lib';

/**
 * Friendly, user-facing PDF errors shared by every tool.
 *
 * Both PDF engines used in the app throw developer-oriented messages (pdf-lib: "You can use
 * `PDFDocument.load(..., { ignoreEncryption: true })`", pdf.js: "No password given"). Nothing of
 * that should reach the UI. Every lib loads its input through `loadPdfLib()` (pdf-lib) or
 * `openPdfjsDocument()` (pdf.js, see ./pdfjsLoader) and the UI turns whatever it catches into a
 * sentence with `toUserMessage()`. The stable `code` lets ToolView localise the message later.
 */

export type PdfToolErrorCode =
  | 'PDF_ENCRYPTED'
  | 'PDF_CORRUPT'
  | 'PDF_EMPTY'
  | 'NOT_A_PDF'
  | 'PDF_NO_PAGES'
  | 'UNSUPPORTED_CHARACTERS'
  | 'INVALID_PAGE_RANGE'
  | 'PDF_ENGINE_UNAVAILABLE';

export const PDF_ERROR_MESSAGES: Readonly<Record<PdfToolErrorCode, string>> = {
  // pdf-lib cannot decrypt anything, and many "owner password only" files (bank statements,
  // e-tickets) carry an /Encrypt dictionary although they open without a password - so the only
  // honest advice is to remove the password/restrictions before uploading.
  PDF_ENCRYPTED:
    'This PDF is password-protected or has security restrictions. Remove the password or restrictions first (for example, open it with the password in a PDF viewer and save an unlocked copy), then upload the unlocked file.',
  PDF_CORRUPT:
    'Invalid PDF: the file could not be read. It may be damaged or incomplete - try re-saving or re-exporting it, then upload it again.',
  PDF_EMPTY: 'This file is empty (0 bytes). Please upload a PDF that contains data.',
  NOT_A_PDF: 'Invalid PDF: this file is not a PDF document. Please upload a PDF file.',
  PDF_NO_PAGES: 'This PDF has no pages, so there is nothing to process.',
  UNSUPPORTED_CHARACTERS:
    'Some of the text contains characters that the selected font cannot display. Choose a different font or remove the unsupported characters.',
  INVALID_PAGE_RANGE: 'The page selection is not valid. Use page numbers and ranges such as 1-3, 5, 8-10.',
  PDF_ENGINE_UNAVAILABLE:
    'The PDF engine could not be loaded. Check your connection, reload the page and try again.',
};

export class PdfToolError extends Error {
  readonly code: PdfToolErrorCode;
  readonly cause?: unknown;

  constructor(code: PdfToolErrorCode, message?: string, options?: { cause?: unknown }) {
    super(message ?? PDF_ERROR_MESSAGES[code]);
    this.name = 'PdfToolError';
    this.code = code;
    if (options && 'cause' in options) this.cause = options.cause;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/** `instanceof` is unreliable across bundles/minified chunks, so also accept the duck-typed shape. */
export function isPdfToolError(err: unknown): err is PdfToolError {
  if (err instanceof PdfToolError) return true;
  return (
    err instanceof Error &&
    err.name === 'PdfToolError' &&
    typeof (err as { code?: unknown }).code === 'string'
  );
}

function errorText(err: unknown): { name: string; message: string } {
  if (err instanceof Error) return { name: err.name, message: err.message };
  if (err && typeof err === 'object') {
    const o = err as { name?: unknown; message?: unknown };
    return {
      name: typeof o.name === 'string' ? o.name : '',
      message: typeof o.message === 'string' ? o.message : String(err),
    };
  }
  return { name: '', message: typeof err === 'string' ? err : '' };
}

/**
 * Recognises the raw pdf-lib / pdf.js errors a tool can hit while opening a file and returns the
 * matching code, or null when the error is something else (a tool bug, a font problem, ...).
 * Detection is by error name AND message because class names are mangled in production bundles.
 */
export function classifyPdfError(err: unknown): PdfToolErrorCode | null {
  if (isPdfToolError(err)) return err.code;
  const { name, message } = errorText(err);

  if (
    name === 'PasswordException' ||
    name === 'EncryptedPDFError' ||
    /no password given|incorrect password|is encrypted|ignoreEncryption/i.test(message)
  ) {
    return 'PDF_ENCRYPTED';
  }
  if (/size is zero bytes|file is empty|zero bytes/i.test(message)) return 'PDF_EMPTY';
  if (/Setting up fake worker failed|Cannot load script at/i.test(message)) return 'PDF_ENGINE_UNAVAILABLE';
  if (/No PDF header found/i.test(message)) return 'NOT_A_PDF';
  if (/cannot encode|WinAnsi/i.test(message)) return 'UNSUPPORTED_CHARACTERS';
  if (
    name === 'InvalidPDFException' ||
    name === 'MissingPDFException' ||
    name === 'UnexpectedResponseException' ||
    /Invalid PDF structure|Failed to parse PDF|Trying to parse invalid object|Expected instance of|reading 'Pages'|reading "Pages"|Missing PDF|bad XRef|XRef/i.test(
      message,
    )
  ) {
    return 'PDF_CORRUPT';
  }
  return null;
}

/**
 * Wraps a raw error in a PdfToolError. Known pdf-lib / pdf.js failures get their code; anything
 * unrecognised gets `fallbackCode` (default PDF_CORRUPT - use it only around load/parse steps).
 */
export function toPdfToolError(err: unknown, fallbackCode: PdfToolErrorCode = 'PDF_CORRUPT'): PdfToolError {
  if (isPdfToolError(err)) return err;
  return new PdfToolError(classifyPdfError(err) ?? fallbackCode, undefined, { cause: err });
}

/**
 * The sentence to show the user for any error a tool threw. PdfToolErrors (and recognisable raw
 * engine errors) get their friendly text; everything else gets `fallback`, never a raw stack or
 * library message.
 */
export function toUserMessage(err: unknown, fallback: string): string {
  if (isPdfToolError(err)) return err.message;
  const code = classifyPdfError(err);
  return code ? PDF_ERROR_MESSAGES[code] : fallback;
}

/** Bytes of any input a tool accepts (File/Blob need an async read). Never copies a Uint8Array. */
export async function toPdfBytes(input: File | Blob | ArrayBuffer | Uint8Array): Promise<Uint8Array> {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (typeof Blob !== 'undefined' && input instanceof Blob) return new Uint8Array(await input.arrayBuffer());
  throw new PdfToolError('NOT_A_PDF');
}

const PDF_HEADER = [0x25, 0x50, 0x44, 0x46, 0x2d]; // "%PDF-"
const HEADER_SCAN_LIMIT = 1024; // both pdf.js and Acrobat only look this far for the header

/** True when "%PDF-" appears within the first 1024 bytes (leading junk is allowed, as in pdf.js). */
export function hasPdfHeader(bytes: Uint8Array): boolean {
  const limit = Math.min(bytes.length, HEADER_SCAN_LIMIT + PDF_HEADER.length);
  outer: for (let i = 0; i + PDF_HEADER.length <= limit && i <= HEADER_SCAN_LIMIT; i++) {
    for (let j = 0; j < PDF_HEADER.length; j++) {
      if (bytes[i + j] !== PDF_HEADER[j]) continue outer;
    }
    return true;
  }
  return false;
}

/** Throws PDF_EMPTY / NOT_A_PDF for inputs that cannot possibly be a PDF; returns the bytes otherwise. */
export function assertPdfBytes(bytes: Uint8Array): Uint8Array {
  if (bytes.length === 0) throw new PdfToolError('PDF_EMPTY');
  if (!hasPdfHeader(bytes)) throw new PdfToolError('NOT_A_PDF');
  return bytes;
}

export interface LoadPdfLibOptions extends Omit<LoadOptions, 'ignoreEncryption'> {
  /** Reject documents with zero pages with PDF_NO_PAGES (default true). */
  requirePages?: boolean;
}

/**
 * `PDFDocument.load` with user-facing errors. Drop-in replacement for
 * `PDFDocument.load(await file.arrayBuffer())` in every lib:
 *
 *   const pdfDoc = await loadPdfLib(file);           // File | Blob | ArrayBuffer | Uint8Array
 *   const pdfDoc = await loadPdfLib(bytes, { updateMetadata: false });
 *
 * Throws PdfToolError with code PDF_EMPTY, NOT_A_PDF, PDF_ENCRYPTED, PDF_CORRUPT or PDF_NO_PAGES.
 * Encrypted files are always rejected: pdf-lib cannot decrypt, and `ignoreEncryption: true` would
 * silently produce garbage output for files whose streams really are encrypted.
 */
export async function loadPdfLib(
  input: File | Blob | ArrayBuffer | Uint8Array,
  opts: LoadPdfLibOptions = {},
): Promise<PDFDocument> {
  const { requirePages = true, ...loadOptions } = opts;
  const bytes = assertPdfBytes(await toPdfBytes(input));
  const { PDFDocument } = await import('pdf-lib');

  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(bytes, { ...loadOptions, ignoreEncryption: false });
  } catch (err) {
    throw toPdfToolError(err, 'PDF_CORRUPT');
  }

  let pageCount: number;
  try {
    pageCount = doc.getPageCount();
  } catch (err) {
    // A catalog without a usable /Pages tree surfaces here as a TypeError.
    throw new PdfToolError('PDF_CORRUPT', undefined, { cause: err });
  }
  if (requirePages && pageCount === 0) throw new PdfToolError('PDF_NO_PAGES');
  return doc;
}
