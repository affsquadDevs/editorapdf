import { describe, it, expect } from 'vitest';
import { PDFDocument, PDFHexString, EncryptedPDFError } from 'pdf-lib';
import { makePdf, makePdfDoc, toFile } from '../helpers/fixtures';
import { encryptedPdf } from './convert-b.fixtures';
import {
  PdfToolError,
  PDF_ERROR_MESSAGES,
  isPdfToolError,
  classifyPdfError,
  toPdfToolError,
  toUserMessage,
  toPdfBytes,
  hasPdfHeader,
  assertPdfBytes,
  loadPdfLib,
  type PdfToolErrorCode,
} from '@/app/lib/pdf/pdfErrors';

/** Valid PDF whose trailer carries an /Encrypt dictionary (what pdf-lib refuses to load). */
async function encryptedLookingPdf(pages = 1): Promise<Uint8Array> {
  const doc = await makePdfDoc({ pages });
  const enc = doc.context.obj({
    Filter: 'Standard',
    V: 1,
    R: 2,
    P: -44,
    O: PDFHexString.of('00'.repeat(32)),
    U: PDFHexString.of('00'.repeat(32)),
  });
  doc.context.trailerInfo.Encrypt = doc.context.register(enc);
  return doc.save({ useObjectStreams: false });
}

async function failure(p: Promise<unknown>): Promise<PdfToolError> {
  const err = await p.then(
    () => null,
    (e) => e as unknown,
  );
  expect(err, 'expected the promise to reject').not.toBeNull();
  expect(isPdfToolError(err), `not a PdfToolError: ${String(err)}`).toBe(true);
  return err as PdfToolError;
}

const DEVELOPER_ADVICE = /PDFDocument\.load|ignoreEncryption|No password given|Invalid PDF structure|at line|col:/i;

describe('PdfToolError', () => {
  it('carries a code, a user-facing default message and the original cause', () => {
    const cause = new Error('raw');
    const err = new PdfToolError('PDF_ENCRYPTED', undefined, { cause });
    expect(err).toBeInstanceOf(Error);
    expect(err).toBeInstanceOf(PdfToolError);
    expect(err.name).toBe('PdfToolError');
    expect(err.code).toBe('PDF_ENCRYPTED');
    expect(err.message).toBe(PDF_ERROR_MESSAGES.PDF_ENCRYPTED);
    expect(err.cause).toBe(cause);
  });

  it('accepts a custom message', () => {
    const err = new PdfToolError('INVALID_PAGE_RANGE', 'Page 9 does not exist');
    expect(err.message).toBe('Page 9 does not exist');
    expect(err.code).toBe('INVALID_PAGE_RANGE');
  });

  it('every message is plain English for end users, with no library advice', () => {
    for (const [code, message] of Object.entries(PDF_ERROR_MESSAGES)) {
      expect(message, code).not.toMatch(DEVELOPER_ADVICE);
      expect(message, code).toMatch(/[.!]$/);
      expect(message.length, code).toBeGreaterThan(20);
    }
    expect(PDF_ERROR_MESSAGES.PDF_ENCRYPTED).toMatch(/password/i);
    expect(PDF_ERROR_MESSAGES.PDF_ENCRYPTED).toMatch(/remove the password/i);
    expect(PDF_ERROR_MESSAGES.PDF_EMPTY).toMatch(/empty|0 bytes/i);
    expect(PDF_ERROR_MESSAGES.NOT_A_PDF).toMatch(/not a PDF/i);
    expect(PDF_ERROR_MESSAGES.NOT_A_PDF).toMatch(/invalid pdf/i); // the convert-b tests look for this
    expect(PDF_ERROR_MESSAGES.PDF_CORRUPT).toMatch(/invalid pdf/i);
    expect(PDF_ERROR_MESSAGES.PDF_CORRUPT).toMatch(/damaged|could not be read/i);
  });

  it('isPdfToolError accepts the duck-typed shape (class identity is lost across minified chunks)', () => {
    const fake = Object.assign(new Error('x'), { name: 'PdfToolError', code: 'PDF_CORRUPT' });
    expect(isPdfToolError(fake)).toBe(true);
    expect(isPdfToolError(new Error('x'))).toBe(false);
    expect(isPdfToolError(Object.assign(new Error('x'), { name: 'PdfToolError' }))).toBe(false);
    expect(isPdfToolError(null)).toBe(false);
    expect(isPdfToolError('PdfToolError')).toBe(false);
  });
});

describe('classifyPdfError / toPdfToolError', () => {
  const cases: Array<[string, unknown, PdfToolErrorCode | null]> = [
    ['pdf-lib EncryptedPDFError', new EncryptedPDFError(), 'PDF_ENCRYPTED'],
    [
      'pdf-lib encrypted message with mangled class name',
      new Error(
        'Input document to `PDFDocument.load` is encrypted. You can use `PDFDocument.load(..., { ignoreEncryption: true })` if you wish to load the document anyways.',
      ),
      'PDF_ENCRYPTED',
    ],
    ['pdf.js PasswordException (no password)', Object.assign(new Error('No password given'), { name: 'PasswordException' }), 'PDF_ENCRYPTED'],
    ['pdf.js PasswordException (wrong password)', Object.assign(new Error('Incorrect Password'), { name: 'PasswordException' }), 'PDF_ENCRYPTED'],
    ['pdf.js zero-byte', Object.assign(new Error('The PDF file is empty, i.e. its size is zero bytes.'), { name: 'InvalidPDFException' }), 'PDF_EMPTY'],
    ['pdf.js InvalidPDFException', Object.assign(new Error('Invalid PDF structure.'), { name: 'InvalidPDFException' }), 'PDF_CORRUPT'],
    ['pdf.js MissingPDFException', Object.assign(new Error('Missing PDF "x".'), { name: 'MissingPDFException' }), 'PDF_CORRUPT'],
    ['pdf.js fake worker failure', new Error('Setting up fake worker failed: "Cannot load script at: http://cdnjs.cloudflare.com/x/pdf.worker.min.js".'), 'PDF_ENGINE_UNAVAILABLE'],
    ['pdf-lib no header', new Error('Failed to parse PDF document (line:0 col:0 offset=0): No PDF header found'), 'NOT_A_PDF'],
    ['pdf-lib parse failure', new Error('Failed to parse PDF document (line:12 col:3 offset=512): Expected ">>" but found "x"'), 'PDF_CORRUPT'],
    ['pdf-lib invalid object', new Error('Trying to parse invalid object: {"line":3,"column":1,"offset":40})'), 'PDF_CORRUPT'],
    ['missing catalog (Chrome/Node wording)', new TypeError("Cannot read properties of undefined (reading 'Pages')"), 'PDF_CORRUPT'],
    ['pdf-lib WinAnsi encoding', new Error('WinAnsi cannot encode "字" (0x5b57)'), 'UNSUPPORTED_CHARACTERS'],
    ['already a PdfToolError', new PdfToolError('PDF_NO_PAGES'), 'PDF_NO_PAGES'],
    ['plain object with name/message', { name: 'PasswordException', message: 'No password given' }, 'PDF_ENCRYPTED'],
    ['string', 'Invalid PDF structure.', 'PDF_CORRUPT'],
    ['unrelated error', new Error('Network request failed'), null],
    ['null', null, null],
    ['undefined', undefined, null],
  ];

  for (const [label, err, code] of cases) {
    it(`${label} -> ${code}`, () => {
      expect(classifyPdfError(err)).toBe(code);
    });
  }

  it('toPdfToolError wraps unknown errors with the fallback code and keeps the cause', () => {
    const raw = new Error('boom');
    const wrapped = toPdfToolError(raw);
    expect(wrapped.code).toBe('PDF_CORRUPT');
    expect(wrapped.cause).toBe(raw);
    expect(toPdfToolError(raw, 'PDF_ENGINE_UNAVAILABLE').code).toBe('PDF_ENGINE_UNAVAILABLE');
    const already = new PdfToolError('PDF_EMPTY');
    expect(toPdfToolError(already)).toBe(already);
    expect(toPdfToolError(new EncryptedPDFError()).code).toBe('PDF_ENCRYPTED');
  });
});

describe('toUserMessage', () => {
  it('returns the PdfToolError message as is', () => {
    expect(toUserMessage(new PdfToolError('INVALID_PAGE_RANGE', 'Page 9 does not exist.'), 'fallback')).toBe('Page 9 does not exist.');
  });

  it('translates recognisable raw engine errors', () => {
    expect(toUserMessage(new EncryptedPDFError(), 'fallback')).toBe(PDF_ERROR_MESSAGES.PDF_ENCRYPTED);
    expect(toUserMessage(Object.assign(new Error('No password given'), { name: 'PasswordException' }), 'fallback')).toBe(
      PDF_ERROR_MESSAGES.PDF_ENCRYPTED,
    );
    expect(toUserMessage(new Error('Failed to parse PDF document (line:0 col:0 offset=0): No PDF header found'), 'fallback')).toBe(
      PDF_ERROR_MESSAGES.NOT_A_PDF,
    );
  });

  it('never leaks an unknown error text; the fallback is shown instead', () => {
    expect(toUserMessage(new Error("Cannot read properties of null (reading 'foo')"), 'Something went wrong.')).toBe('Something went wrong.');
    expect(toUserMessage('random string', 'Something went wrong.')).toBe('Something went wrong.');
    expect(toUserMessage(undefined, 'Something went wrong.')).toBe('Something went wrong.');
  });
});

describe('toPdfBytes / hasPdfHeader / assertPdfBytes', () => {
  it('reads File, Blob, ArrayBuffer and Uint8Array', async () => {
    const bytes = new TextEncoder().encode('%PDF-1.4 hello');
    expect(await toPdfBytes(bytes)).toBe(bytes); // no copy
    expect(Array.from(await toPdfBytes(bytes.buffer.slice(0) as ArrayBuffer))).toEqual(Array.from(bytes));
    expect(Array.from(await toPdfBytes(new Blob([bytes])))).toEqual(Array.from(bytes));
    expect(Array.from(await toPdfBytes(toFile(bytes, 'x.pdf')))).toEqual(Array.from(bytes));
  });

  it('rejects inputs that are not binary data', async () => {
    const err = await failure(toPdfBytes('not bytes' as unknown as Uint8Array));
    expect(err.code).toBe('NOT_A_PDF');
  });

  it('finds the header at the start, after junk within 1024 bytes, but not beyond', () => {
    const enc = (s: string) => new TextEncoder().encode(s);
    expect(hasPdfHeader(enc('%PDF-1.7\n'))).toBe(true);
    expect(hasPdfHeader(enc('\xef\xbb\xbfjunk\n%PDF-1.4'))).toBe(true);
    expect(hasPdfHeader(enc('x'.repeat(1024) + '%PDF-1.4'))).toBe(true);
    expect(hasPdfHeader(enc('x'.repeat(1025) + '%PDF-1.4'))).toBe(false);
    expect(hasPdfHeader(enc('%PDF'))).toBe(false);
    expect(hasPdfHeader(enc('plain text pretending to be a pdf'))).toBe(false);
    expect(hasPdfHeader(enc('%PDF'.repeat(300) + '-'))).toBe(false); // "%PDF-" never contiguous
    expect(hasPdfHeader(new Uint8Array(0))).toBe(false);
    expect(hasPdfHeader(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]))).toBe(true);
  });

  it('assertPdfBytes: empty -> PDF_EMPTY, no header -> NOT_A_PDF, otherwise returns the bytes', () => {
    expect(() => assertPdfBytes(new Uint8Array(0))).toThrow(PdfToolError);
    try {
      assertPdfBytes(new Uint8Array(0));
    } catch (e) {
      expect((e as PdfToolError).code).toBe('PDF_EMPTY');
    }
    try {
      assertPdfBytes(new TextEncoder().encode('GIF89a'));
    } catch (e) {
      expect((e as PdfToolError).code).toBe('NOT_A_PDF');
    }
    const ok = new TextEncoder().encode('%PDF-1.4');
    expect(assertPdfBytes(ok)).toBe(ok);
  });
});

describe('loadPdfLib', () => {
  it('loads a valid PDF from every input type', async () => {
    const bytes = await makePdf({ pages: 3 });
    expect((await loadPdfLib(bytes)).getPageCount()).toBe(3);
    expect((await loadPdfLib(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer)).getPageCount()).toBe(3);
    expect((await loadPdfLib(new Blob([bytes], { type: 'application/pdf' }))).getPageCount()).toBe(3);
    expect((await loadPdfLib(toFile(bytes, 'doc.pdf'))).getPageCount()).toBe(3);
    expect((await loadPdfLib(toFile(bytes, 'doc.pdf', 'application/octet-stream'))).getPageCount()).toBe(3);
  });

  it('returns a real PDFDocument that can be edited and saved', async () => {
    const doc = await loadPdfLib(await makePdf({ pages: 1 }));
    doc.addPage();
    const out = await doc.save();
    expect((await PDFDocument.load(out)).getPageCount()).toBe(2);
  });

  it('passes pdf-lib load options through (updateMetadata)', async () => {
    const src = await makePdf({ pages: 1, producer: 'Original Producer' });
    const kept = await loadPdfLib(src, { updateMetadata: false });
    expect(kept.getProducer()).toBe('Original Producer');
    const touched = await loadPdfLib(src);
    expect(touched.getProducer()).toMatch(/pdf-lib/);
  });

  it('tolerates junk before the header (as viewers do)', async () => {
    const pdf = await makePdf({ pages: 2 });
    const junk = new TextEncoder().encode('\r\n--boundary--\r\n');
    const bytes = new Uint8Array(junk.length + pdf.length);
    bytes.set(junk, 0);
    bytes.set(pdf, junk.length);
    expect((await loadPdfLib(bytes)).getPageCount()).toBe(2);
  });

  it('zero-byte file -> PDF_EMPTY', async () => {
    const err = await failure(loadPdfLib(new Uint8Array(0)));
    expect(err.code).toBe('PDF_EMPTY');
    expect(err.message).toBe(PDF_ERROR_MESSAGES.PDF_EMPTY);
    expect((await failure(loadPdfLib(toFile(new Uint8Array(0), 'zero.pdf')))).code).toBe('PDF_EMPTY');
  });

  it('not a PDF (text, PNG, header too deep) -> NOT_A_PDF', async () => {
    expect((await failure(loadPdfLib(new TextEncoder().encode('plain text pretending to be a pdf')))).code).toBe('NOT_A_PDF');
    expect((await failure(loadPdfLib(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])))).code).toBe('NOT_A_PDF');
    const pdf = await makePdf({ pages: 1 });
    const deep = new Uint8Array(2000 + pdf.length);
    deep.fill(0x20, 0, 2000);
    deep.set(pdf, 2000);
    expect((await failure(loadPdfLib(deep))).code).toBe('NOT_A_PDF');
  });

  it('PDF with an /Encrypt dictionary (owner-restricted bank statement style) -> PDF_ENCRYPTED, no developer advice', async () => {
    const err = await failure(loadPdfLib(await encryptedLookingPdf()));
    expect(err.code).toBe('PDF_ENCRYPTED');
    expect(err.message).toMatch(/password/i);
    expect(err.message).not.toMatch(DEVELOPER_ADVICE);
    expect(err.cause).toBeInstanceOf(Error);
  });

  it('really encrypted PDF (user password) and owner-password-only PDF -> PDF_ENCRYPTED', async () => {
    expect((await failure(loadPdfLib(encryptedPdf('secret')))).code).toBe('PDF_ENCRYPTED');
    expect((await failure(loadPdfLib(encryptedPdf('')))).code).toBe('PDF_ENCRYPTED');
  });

  it('ignoreEncryption cannot be smuggled in through the options', async () => {
    const opts = { ignoreEncryption: true } as unknown as Parameters<typeof loadPdfLib>[1];
    expect((await failure(loadPdfLib(await encryptedLookingPdf(), opts))).code).toBe('PDF_ENCRYPTED');
  });

  it('truncated / damaged PDF -> PDF_CORRUPT with a friendly message', async () => {
    const pdf = await makePdf({ pages: 3 });
    const truncated = pdf.slice(0, 200); // header present, no xref, no objects
    const err = await failure(loadPdfLib(truncated));
    expect(err.code).toBe('PDF_CORRUPT');
    expect(err.message).toBe(PDF_ERROR_MESSAGES.PDF_CORRUPT);
    expect(err.message).not.toMatch(DEVELOPER_ADVICE);
  });

  it('PDF whose catalog has no page tree -> PDF_CORRUPT (was a raw TypeError about "Pages")', async () => {
    const raw = '%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n';
    const err = await failure(loadPdfLib(new TextEncoder().encode(raw)));
    expect(err.code).toBe('PDF_CORRUPT');
  });

  it('PDF with zero pages -> PDF_NO_PAGES unless requirePages: false', async () => {
    // pdf-lib adds a blank page when saving an empty document, so build the file by hand.
    const raw = [
      '%PDF-1.4',
      '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj',
      '2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj',
      'trailer\n<< /Root 1 0 R >>\n%%EOF',
    ].join('\n');
    const empty = new TextEncoder().encode(raw);
    expect((await failure(loadPdfLib(empty))).code).toBe('PDF_NO_PAGES');
    expect((await loadPdfLib(empty, { requirePages: false })).getPageCount()).toBe(0);
  });

  it('does not consume or copy the caller\'s bytes', async () => {
    const bytes = await makePdf({ pages: 1 });
    const before = Array.from(bytes.slice(0, 16));
    await loadPdfLib(bytes);
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(Array.from(bytes.slice(0, 16))).toEqual(before);
    expect((await PDFDocument.load(bytes)).getPageCount()).toBe(1);
  });
});
