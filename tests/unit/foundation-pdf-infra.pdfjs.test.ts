import { describe, it, expect } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { makePdf, toFile } from '../helpers/fixtures';
import { encryptedPdf } from './convert-b.fixtures';
import {
  getPdfjs,
  openPdfjsDocument,
  pdfjsAssetParams,
  PDFJS_WORKER_PATH,
  PDFJS_CMAP_PATH,
  PDFJS_STANDARD_FONT_PATH,
} from '@/app/lib/pdf/pdfjsLoader';
import { loadPdfDocument } from '@/app/lib/pdf/pdfRender';
import { PdfToolError, isPdfToolError } from '@/app/lib/pdf/pdfErrors';

/** Minimal uncompressed PDF writer: objects[i] becomes object number i+1; object 1 must be the catalog. */
function buildRawPdf(objects: string[]): Uint8Array {
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefPos = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(out, 'latin1'));
}

/**
 * Japanese text in a NON-embedded CID font that uses a predefined CMap (UniJIS-UCS2-H).
 * pdf.js can only decode it when getDocument() is given `cMapUrl` + `cMapPacked`.
 */
function predefinedCMapPdf(): Uint8Array {
  const content = 'BT /F1 48 Tf 30 80 Td <65E5672C8A9E> Tj ET';
  return buildRawPdf([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 360 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type0 /BaseFont /HeiseiKakuGo-W5 /Encoding /UniJIS-UCS2-H /DescendantFonts [6 0 R] >>',
    '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /HeiseiKakuGo-W5 /CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 2 >> /FontDescriptor 7 0 R /DW 1000 >>',
    '<< /Type /FontDescriptor /FontName /HeiseiKakuGo-W5 /Flags 4 /FontBBox [0 -200 1000 900] /ItalicAngle 0 /Ascent 900 /Descent -200 /CapHeight 700 /StemV 80 >>',
  ]);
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

async function pageText(doc: Awaited<ReturnType<typeof openPdfjsDocument>>, pageNumber = 1): Promise<string> {
  const page = await doc.getPage(pageNumber);
  const tc = await page.getTextContent();
  return (tc.items as Array<{ str?: string }>).map((i) => i.str ?? '').join('');
}

describe('pdfjsLoader - asset configuration', () => {
  it('self-hosted asset paths live under /pdfjs/ (served from public/, never a CDN)', () => {
    expect(PDFJS_WORKER_PATH).toBe('/pdfjs/pdf.worker.min.js');
    expect(PDFJS_CMAP_PATH).toBe('/pdfjs/cmaps/');
    expect(PDFJS_STANDARD_FONT_PATH).toBe('/pdfjs/standard_fonts/');
  });

  it('in Node the worker stays the built-in fake worker and CMaps/fonts come from node_modules', async () => {
    const pdfjs = await getPdfjs();
    expect(pdfjs.GlobalWorkerOptions.workerSrc).toBe('');
    const params = pdfjsAssetParams();
    expect(params.cMapPacked).toBe(true);
    expect(params.cMapUrl).toMatch(/node_modules\/pdfjs-dist\/cmaps\/$/);
    expect(params.standardFontDataUrl).toMatch(/node_modules\/pdfjs-dist\/standard_fonts\/$/);
  });

  it('getPdfjs returns the same module namespace every time (loaded once)', async () => {
    const a = await getPdfjs();
    const b = await getPdfjs();
    expect(a).toBe(b);
    expect(typeof a.getDocument).toBe('function');
    expect(a.version).toBeTruthy();
  });
});

describe('openPdfjsDocument', () => {
  it('opens a PDF from a Uint8Array or an ArrayBuffer', async () => {
    const bytes = await makePdf({ pages: 3 });
    const fromBytes = await openPdfjsDocument(bytes);
    expect(fromBytes.numPages).toBe(3);
    expect(await pageText(fromBytes, 2)).toContain('Page 2');
    await fromBytes.destroy();

    const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    const fromBuffer = await openPdfjsDocument(ab);
    expect(fromBuffer.numPages).toBe(3);
    await fromBuffer.destroy();
  });

  it("leaves the caller's bytes usable (pdf.js would otherwise detach the buffer)", async () => {
    const bytes = await makePdf({ pages: 2 });
    const doc = await openPdfjsDocument(bytes);
    expect(doc.numPages).toBe(2);
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect((await PDFDocument.load(bytes)).getPageCount()).toBe(2);
    await doc.destroy();
  });

  it('transferData: true still opens the document (caller opted out of the copy)', async () => {
    const bytes = await makePdf({ pages: 1 });
    const doc = await openPdfjsDocument(bytes.slice(), { transferData: true });
    expect(doc.numPages).toBe(1);
    await doc.destroy();
  });

  it('forwards extra getDocument parameters (verbosity) without losing the asset URLs', async () => {
    const doc = await openPdfjsDocument(predefinedCMapPdf(), { verbosity: 0 });
    expect(await pageText(doc)).toContain('日本語');
    await doc.destroy();
  });

  it('CJK text set in a predefined CMap font is decoded (cMapUrl/cMapPacked are applied)', async () => {
    const doc = await openPdfjsDocument(predefinedCMapPdf());
    expect(await pageText(doc)).toBe('日本語');
    await doc.destroy();
  });

  it('password-protected PDF -> PDF_ENCRYPTED with a user-facing message', async () => {
    const err = await failure(openPdfjsDocument(encryptedPdf('secret')));
    expect(err.code).toBe('PDF_ENCRYPTED');
    expect(err.message).toMatch(/password/i);
    expect(err.message).not.toMatch(/No password given/);
    expect((err.cause as Error)?.name).toBe('PasswordException');
  });

  it('owner-password-only PDF (opens without a password) still opens', async () => {
    const doc = await openPdfjsDocument(encryptedPdf('', 'Owner restricted'));
    expect(doc.numPages).toBe(1);
    expect(await pageText(doc)).toContain('Owner restricted');
    await doc.destroy();
  });

  it('zero-byte input -> PDF_EMPTY', async () => {
    expect((await failure(openPdfjsDocument(new Uint8Array(0)))).code).toBe('PDF_EMPTY');
    expect((await failure(openPdfjsDocument(new ArrayBuffer(0)))).code).toBe('PDF_EMPTY');
  });

  it('non-PDF input -> NOT_A_PDF', async () => {
    const err = await failure(openPdfjsDocument(new TextEncoder().encode('plain text pretending to be a pdf')));
    expect(err.code).toBe('NOT_A_PDF');
  });

  it('damaged PDF (header only) -> PDF_CORRUPT, raw "Invalid PDF structure" hidden', async () => {
    const err = await failure(openPdfjsDocument(new TextEncoder().encode('%PDF-1.4\n garbage garbage garbage')));
    expect(err.code).toBe('PDF_CORRUPT');
    expect(err.message).not.toMatch(/Invalid PDF structure/);
    expect((err.cause as Error)?.name).toBe('InvalidPDFException');
  });
});

describe('pdfRender.loadPdfDocument (compatibility entry point used by the components)', () => {
  it('accepts a File and returns a pdf.js document', async () => {
    const doc = await loadPdfDocument(toFile(await makePdf({ pages: 4 }), 'doc.pdf'));
    expect(doc.numPages).toBe(4);
    await doc.destroy();
  });

  it('accepts a Blob and raw bytes too', async () => {
    const bytes = await makePdf({ pages: 2 });
    const fromBlob = await loadPdfDocument(new Blob([bytes], { type: 'application/pdf' }));
    expect(fromBlob.numPages).toBe(2);
    await fromBlob.destroy();
    const fromBytes = await loadPdfDocument(bytes);
    expect(fromBytes.numPages).toBe(2);
    expect((await PDFDocument.load(bytes)).getPageCount()).toBe(2); // not detached
    await fromBytes.destroy();
  });

  it('maps engine errors to PdfToolError like openPdfjsDocument', async () => {
    expect((await failure(loadPdfDocument(toFile(encryptedPdf('secret'), 'locked.pdf')))).code).toBe('PDF_ENCRYPTED');
    expect((await failure(loadPdfDocument(toFile(new Uint8Array(0), 'zero.pdf')))).code).toBe('PDF_EMPTY');
    expect((await failure(loadPdfDocument(toFile(new TextEncoder().encode('nope'), 'notes.pdf')))).code).toBe('NOT_A_PDF');
  });

  it('decodes predefined-CMap CJK text through the shared asset configuration', async () => {
    const doc = await loadPdfDocument(toFile(predefinedCMapPdf(), 'jp.pdf'));
    expect(await pageText(doc)).toBe('日本語');
    await doc.destroy();
  });
});
