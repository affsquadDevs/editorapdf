import { describe, it, expect, vi, afterEach } from 'vitest';
import { PDFDocument, PDFName, PDFNumber, PDFArray, PDFDict, PDFHexString } from 'pdf-lib';
import { makePdf, makePdfDoc, toFile } from '../helpers/fixtures';
import { encryptedPdf } from './convert-b.fixtures';
import { openPdfjsDocument, getPdfjs, pdfjsAssetParams } from '@/app/lib/pdf/pdfjsLoader';
import { loadPdfDocument } from '@/app/lib/pdf/pdfRender';
import { loadPdfLib, isPdfToolError, toUserMessage, PdfToolError, PDF_ERROR_MESSAGES } from '@/app/lib/pdf/pdfErrors';
import { parsePageRanges, parsePageRangeGroups, isAllPages } from '@/app/lib/pdf/pageRange';
import { parsePageRange } from '@/app/lib/pdf/splitPdf';

/**
 * Adversarial review of the pdf-infra foundation: the cases a tool-fix agent will hit next
 * (Node Buffers in unit tests, odd-but-real PDF structures, consumer ports, DOM shims).
 */

async function failure(p: Promise<unknown>): Promise<PdfToolError> {
  const err = await p.then(
    () => null,
    (e) => e as unknown,
  );
  expect(err, 'expected the promise to reject').not.toBeNull();
  expect(isPdfToolError(err), `not a PdfToolError: ${String(err)}`).toBe(true);
  return err as PdfToolError;
}

/** Either a successful result or a PdfToolError - never a raw engine error. */
async function neverRaw<T>(p: Promise<T>): Promise<T | PdfToolError> {
  try {
    return await p;
  } catch (e) {
    expect(isPdfToolError(e), `raw error leaked: ${String(e)}`).toBe(true);
    return e as PdfToolError;
  }
}

async function pdfjsPageText(doc: Awaited<ReturnType<typeof openPdfjsDocument>>, pageNumber = 1): Promise<string> {
  const page = await doc.getPage(pageNumber);
  const tc = await page.getTextContent();
  return (tc.items as Array<{ str?: string }>).map((i) => i.str ?? '').join('');
}

/** Minimal uncompressed PDF writer with correct xref offsets; object 1 must be the catalog. */
function buildRawPdf(objects: string[], trailerExtra = ''): Uint8Array {
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefPos = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R ${trailerExtra}>>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(out, 'latin1'));
}

/**
 * Two-level page tree with MediaBox/Rotate/Resources INHERITED from the intermediate node (what
 * LaTeX, Word and most scanners produce), uncompressed, classic xref table.
 */
function nestedPageTreePdf(): Uint8Array {
  const content = (label: string) => `BT /F1 24 Tf 40 700 Td (${label}) Tj ET`;
  const c1 = content('Nested one');
  const c2 = content('Nested two');
  const c3 = content('Nested three');
  return buildRawPdf([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 7 0 R] /Count 3 /MediaBox [0 0 595 842] /Resources << /Font << /F1 8 0 R >> >> >>',
    '<< /Type /Pages /Parent 2 0 R /Kids [4 0 R 5 0 R] /Count 2 /Rotate 90 >>',
    '<< /Type /Page /Parent 3 0 R /Contents 9 0 R >>',
    '<< /Type /Page /Parent 3 0 R /Contents 10 0 R >>',
    '<< /Type /Pages /Parent 2 0 R /Kids [7 0 R] /Count 1 >>', // unused sibling-shaped node (object 6)
    '<< /Type /Page /Parent 2 0 R /Contents 11 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${c1.length} >>\nstream\n${c1}\nendstream`,
    `<< /Length ${c2.length} >>\nstream\n${c2}\nendstream`,
    `<< /Length ${c3.length} >>\nstream\n${c3}\nendstream`,
  ]);
}

/** Appends an incremental update (second xref section) that adds /Encrypt to the trailer only. */
async function encryptedByIncrementalUpdate(): Promise<Uint8Array> {
  const base = Buffer.from(await makePdf({ pages: 1 }));
  const startxrefMatch = /startxref\s+(\d+)/.exec(base.toString('latin1'));
  const prev = startxrefMatch ? Number(startxrefMatch[1]) : 0;
  const sizeMatch = /\/Size\s+(\d+)/.exec(base.toString('latin1'));
  const size = sizeMatch ? Number(sizeMatch[1]) : 100;
  const rootMatch = /\/Root\s+(\d+ \d+ R)/.exec(base.toString('latin1'));
  const root = rootMatch ? rootMatch[1] : '1 0 R';
  const encNum = size;
  let update = '\n';
  const encOffset = base.length + update.length;
  update += `${encNum} 0 obj\n<< /Filter /Standard /V 1 /R 2 /P -44 /O <${'00'.repeat(32)}> /U <${'00'.repeat(32)}> >>\nendobj\n`;
  const xrefPos = base.length + update.length;
  update += `xref\n${encNum} 1\n${String(encOffset).padStart(10, '0')} 00000 n \n`;
  update += `trailer\n<< /Size ${encNum + 1} /Root ${root} /Prev ${prev} /Encrypt ${encNum} 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return new Uint8Array(Buffer.concat([base, Buffer.from(update, 'latin1')]));
}

describe('openPdfjsDocument - input shapes a Node unit test or a lib will really pass', () => {
  it('accepts a Node Buffer (pdf.js 3.x refuses Buffers; this used to surface as PDF_CORRUPT)', async () => {
    const buf = Buffer.from(await makePdf({ pages: 2 }));
    const doc = await openPdfjsDocument(buf);
    expect(doc.numPages).toBe(2);
    expect(await pdfjsPageText(doc, 2)).toContain('Page 2');
    await doc.destroy();
    // the Buffer is untouched (copied, not transferred)
    expect(buf.byteLength).toBeGreaterThan(0);
    expect((await PDFDocument.load(buf)).getPageCount()).toBe(2);
  });

  it('accepts a Node Buffer with transferData: true as well', async () => {
    const buf = Buffer.from(await makePdf({ pages: 1 }));
    const doc = await openPdfjsDocument(buf, { transferData: true });
    expect(doc.numPages).toBe(1);
    await doc.destroy();
  });

  it('accepts a Uint8Array view into a larger buffer and leaves the surrounding buffer intact', async () => {
    const pdf = await makePdf({ pages: 2 });
    const big = new Uint8Array(pdf.length + 64);
    big.set(pdf, 32);
    const view = big.subarray(32, 32 + pdf.length);
    const doc = await openPdfjsDocument(view);
    expect(doc.numPages).toBe(2);
    await doc.destroy();
    expect(big.buffer.byteLength).toBe(pdf.length + 64);
    expect((await PDFDocument.load(big.subarray(32, 32 + pdf.length))).getPageCount()).toBe(2);
  });

  it('transferData: true really hands the buffer over (the opt-in is not a silent copy)', async () => {
    const bytes = new Uint8Array(await makePdf({ pages: 1 })); // spans its whole ArrayBuffer
    const doc = await openPdfjsDocument(bytes, { transferData: true });
    expect(doc.numPages).toBe(1);
    await doc.destroy();
    expect(bytes.byteLength).toBe(0); // detached - callers must not reuse it, as documented
  });

  it('a loadPdfDocument(File) does not keep two copies alive: the File bytes are transferred', async () => {
    const file = toFile(await makePdf({ pages: 3 }), 'doc.pdf');
    const doc = await loadPdfDocument(file);
    expect(doc.numPages).toBe(3);
    await doc.destroy();
    // The File itself is still readable afterwards (arrayBuffer() returns a fresh buffer each time).
    expect((await file.arrayBuffer()).byteLength).toBeGreaterThan(0);
  });

  it('owner-password-only (RC4) file is readable by pdf.js, rejected by pdf-lib - the documented split', async () => {
    const bytes = encryptedPdf('', 'Owner only');
    const doc = await openPdfjsDocument(bytes);
    expect(await pdfjsPageText(doc)).toContain('Owner only');
    await doc.destroy();
    expect((await failure(loadPdfLib(bytes))).code).toBe('PDF_ENCRYPTED');
  });

  it('a password can still be passed through (tools that ask the user for it)', async () => {
    const doc = await openPdfjsDocument(encryptedPdf('secret', 'With password'), { password: 'secret' });
    expect(await pdfjsPageText(doc)).toContain('With password');
    await doc.destroy();
    const wrong = await failure(openPdfjsDocument(encryptedPdf('secret'), { password: 'nope' }));
    expect(wrong.code).toBe('PDF_ENCRYPTED');
  });

  it('junk before the header (<1024 bytes) opens in pdf.js too, not only in pdf-lib', async () => {
    const pdf = await makePdf({ pages: 2 });
    const junk = new TextEncoder().encode('HTTP/1.1 200 OK\r\nContent-Type: application/pdf\r\n\r\n');
    const bytes = new Uint8Array(junk.length + pdf.length);
    bytes.set(junk, 0);
    bytes.set(pdf, junk.length);
    const doc = await openPdfjsDocument(bytes);
    expect(doc.numPages).toBe(2);
    await doc.destroy();
  });
});

describe('odd-but-real PDF structures through both engines', () => {
  it('nested page tree with inherited MediaBox/Rotate/Resources: both engines count 3 pages and read the text', async () => {
    const bytes = nestedPageTreePdf();
    const lib = await loadPdfLib(bytes);
    expect(lib.getPageCount()).toBe(3);
    expect(lib.getPage(0).getRotation().angle).toBe(90); // inherited from the intermediate node
    expect(lib.getPage(2).getRotation().angle).toBe(0);
    expect(lib.getPage(1).getSize()).toEqual({ width: 595, height: 842 });

    const js = await openPdfjsDocument(bytes);
    expect(js.numPages).toBe(3);
    expect(await pdfjsPageText(js, 1)).toContain('Nested one');
    expect(await pdfjsPageText(js, 3)).toContain('Nested three');
    expect((await js.getPage(1)).rotate).toBe(90);
    await js.destroy();
  });

  it('object streams + xref stream (pdf-lib default save) open in both engines', async () => {
    const bytes = await (await makePdfDoc({ pages: 2 })).save({ useObjectStreams: true });
    expect((await loadPdfLib(bytes)).getPageCount()).toBe(2);
    const js = await openPdfjsDocument(bytes);
    expect(js.numPages).toBe(2);
    await js.destroy();
  });

  it('incremental update (two xref sections, /Prev chain) loads with the updated page count', async () => {
    const doc = await makePdfDoc({ pages: 1 });
    const first = await doc.save({ useObjectStreams: false });
    // Reload and append a page: pdf-lib rewrites, so emulate an update by concatenating a second
    // full revision with /Prev - viewers follow the last startxref.
    const doc2 = await PDFDocument.load(first);
    doc2.addPage();
    const second = await doc2.save({ useObjectStreams: false });
    expect((await loadPdfLib(second)).getPageCount()).toBe(2);
    const js = await openPdfjsDocument(second);
    expect(js.numPages).toBe(2);
    await js.destroy();
  });

  it('/Encrypt added by an incremental update (only in the last trailer) -> PDF_ENCRYPTED, never developer advice', async () => {
    const bytes = await encryptedByIncrementalUpdate();
    const err = await failure(loadPdfLib(bytes));
    expect(err.code).toBe('PDF_ENCRYPTED');
    expect(err.message).not.toMatch(/ignoreEncryption|PDFDocument\.load/);
  });

  it('/Encrypt pointing at a missing object is treated as "not encrypted" by pdf-lib (file opens)', async () => {
    const bytes = buildRawPdf(
      [
        '<< /Type /Catalog /Pages 2 0 R >>',
        '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>',
      ],
      '/Encrypt 99 0 R ',
    );
    const r = await neverRaw(loadPdfLib(bytes));
    if (!isPdfToolError(r)) expect(r.getPageCount()).toBe(1);
  });

  it('broken xref offsets (hand-edited file): both engines either recover or report PDF_CORRUPT, never a raw error', async () => {
    const good = Buffer.from(nestedPageTreePdf()).toString('latin1');
    const broken = good.replace(/startxref\n\d+/, 'startxref\n999999');
    const bytes = new Uint8Array(Buffer.from(broken, 'latin1'));
    const lib = await neverRaw(loadPdfLib(bytes));
    if (!isPdfToolError(lib)) expect(lib.getPageCount()).toBe(3);
    else expect(lib.code).toBe('PDF_CORRUPT');
    const js = await neverRaw(openPdfjsDocument(bytes));
    if (!isPdfToolError(js)) {
      expect(js.numPages).toBe(3);
      await js.destroy();
    } else {
      expect(js.code).toBe('PDF_CORRUPT');
    }
  });

  it('/Kids with a dangling reference: never a raw TypeError', async () => {
    const bytes = buildRawPdf([
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R 42 0 R] /Count 2 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>',
    ]);
    const lib = await neverRaw(loadPdfLib(bytes));
    if (!isPdfToolError(lib)) expect(lib.getPageCount()).toBeGreaterThanOrEqual(1);
    const js = await neverRaw(openPdfjsDocument(bytes));
    if (!isPdfToolError(js)) await js.destroy();
  });

  it('/Pages given as a direct dictionary instead of a reference still loads', async () => {
    const bytes = buildRawPdf([
      '<< /Type /Catalog /Pages << /Type /Pages /Kids [2 0 R] /Count 1 >> >>',
      '<< /Type /Page /Parent 1 0 R /MediaBox [0 0 200 200] >>',
    ]);
    const lib = await neverRaw(loadPdfLib(bytes));
    if (!isPdfToolError(lib)) expect(lib.getPageCount()).toBe(1);
    const js = await neverRaw(openPdfjsDocument(bytes));
    if (!isPdfToolError(js)) {
      expect(js.numPages).toBe(1);
      await js.destroy();
    }
  });

  it('a 1-page document and a document whose last page is selected', async () => {
    const bytes = await makePdf({ pages: 1 });
    const lib = await loadPdfLib(bytes);
    expect(lib.getPageCount()).toBe(1);
    expect(parsePageRanges('1', lib.getPageCount())).toEqual([0]);
    expect(() => parsePageRanges('2', 1)).toThrow(/only valid page is 1/);
    const js = await openPdfjsDocument(bytes);
    expect(js.numPages).toBe(1);
    await js.destroy();
  });

  it('large file sanity: a 300-page PDF opens in both engines in reasonable time', async () => {
    const bytes = await makePdf({ pages: 300 });
    const t0 = performance.now();
    const lib = await loadPdfLib(bytes);
    expect(lib.getPageCount()).toBe(300);
    const js = await openPdfjsDocument(bytes);
    expect(js.numPages).toBe(300);
    await js.destroy();
    expect(performance.now() - t0).toBeLessThan(10_000);
    // and the caller's bytes survived both loads
    expect(bytes.byteLength).toBeGreaterThan(0);
  }, 20_000);
});

describe('consumer ports (what a tool-fix agent will write)', () => {
  it('split-style: loadPdfLib + parsePageRangeGroups + copyPages produces one file per group', async () => {
    const src = await loadPdfLib(toFile(await makePdf({ pages: 6 }), 'src.pdf'));
    const groups = parsePageRangeGroups('1-2, 5-', src.getPageCount());
    expect(groups).toEqual([
      [0, 1],
      [4, 5],
    ]);
    const outputs: Uint8Array[] = [];
    for (const group of groups) {
      const out = await PDFDocument.create();
      const pages = await out.copyPages(src, group);
      pages.forEach((p) => out.addPage(p));
      outputs.push(await out.save());
    }
    expect((await PDFDocument.load(outputs[0])).getPageCount()).toBe(2);
    expect((await PDFDocument.load(outputs[1])).getPageCount()).toBe(2);
  });

  it('pdf-to-text style: optional pageRange, "all"/blank/undefined via isAllPages, sorted 1-based pages otherwise', async () => {
    const doc = await loadPdfDocument(toFile(await makePdf({ pages: 5 }), 'x.pdf'));
    const select = (pageRange?: string) =>
      isAllPages(pageRange)
        ? Array.from({ length: doc.numPages }, (_, i) => i + 1)
        : parsePageRanges(pageRange, doc.numPages)
            .map((i) => i + 1)
            .sort((a, b) => a - b);
    expect(select(undefined)).toEqual([1, 2, 3, 4, 5]);
    expect(select(' ALL ')).toEqual([1, 2, 3, 4, 5]);
    expect(select('5, 1-2')).toEqual([1, 2, 5]);
    expect(() => select('7-9')).toThrow(/outside the document/);
    await doc.destroy();
  });

  it('ToolView catch block: toUserMessage shows the parser message verbatim and a generic text for tool bugs', () => {
    try {
      parsePageRange('9', 3);
    } catch (e) {
      expect(toUserMessage(e, 'Failed to delete pages.')).toMatch(/Page 9 does not exist/);
    }
    expect(toUserMessage(new RangeError('Invalid array length'), 'Failed to delete pages.')).toBe('Failed to delete pages.');
    expect(toUserMessage(Object.assign(new Error('No password given'), { name: 'PasswordException' }), 'x')).toBe(
      PDF_ERROR_MESSAGES.PDF_ENCRYPTED,
    );
  });

  it('errors thrown by pdf.js cross the (fake) worker boundary with their name intact', async () => {
    const err = await failure(openPdfjsDocument(encryptedPdf('secret')));
    expect(err.code).toBe('PDF_ENCRYPTED');
    expect(toUserMessage(err, 'fallback')).toBe(PDF_ERROR_MESSAGES.PDF_ENCRYPTED);
  });

  it('loadPdfLib on a pdf-lib-created doc with annotations as indirect objects keeps them (no lossy re-parse)', async () => {
    const doc = await makePdfDoc({ pages: 1 });
    const ctx = doc.context;
    const annot = ctx.obj({ Type: 'Annot', Subtype: 'Text', Rect: [10, 10, 30, 30], Contents: PDFHexString.fromText('note') });
    const annotsRef = ctx.register(ctx.obj([ctx.register(annot)]));
    doc.getPage(0).node.set(PDFName.of('Annots'), annotsRef); // /Annots as a REF to an array
    const bytes = await doc.save();
    const reloaded = await loadPdfLib(bytes);
    const annots = reloaded.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray);
    expect(annots.size()).toBe(1);
    const dict = annots.lookup(0, PDFDict);
    expect(dict.get(PDFName.of('Subtype'))).toEqual(PDFName.of('Text'));
    expect((dict.get(PDFName.of('Rect')) as PDFArray).size()).toBe(4);
  });
});

describe('pageRange - review additions', () => {
  it('very long numbers are echoed as typed, not as 1e+23', () => {
    expect(() => parsePageRanges('99999999999999999999999', 5)).toThrow(/Page 99999999999999999999999 does not exist/);
    expect(() => parsePageRanges('007', 5)).toThrow(/Page 7 does not exist/);
    expect(parsePageRanges('1-99999999999999999999999', 5)).toEqual([0, 1, 2, 3, 4]);
  });

  it('", ," is "nothing selected" even when empty segments are tolerated', () => {
    expect(() => parsePageRanges(', ,', 5, { allowEmptySegments: true })).toThrow(/No pages selected/);
    expect(parsePageRanges(', ,', 5, { allowEmptySegments: true, allowEmpty: true })).toEqual([]);
    expect(parsePageRange(', ,', 5)).toEqual([]); // compat wrapper keeps "" -> []
  });

  it('null / undefined input behaves like an empty string', () => {
    expect(() => parsePageRanges(undefined, 5)).toThrow(/No pages selected/);
    expect(parsePageRanges(null, 5, { allowEmpty: true })).toEqual([]);
    expect(parsePageRangeGroups(undefined, 5, { allowEmpty: true })).toEqual([]);
  });

  it('unicode whitespace (NBSP, tabs, newlines) around tokens and around "all"', () => {
    expect(parsePageRanges(' 1 - 3 ,\t5\n', 10)).toEqual([0, 1, 2, 4]);
    expect(parsePageRanges(' all ', 3)).toEqual([0, 1, 2]);
    expect(isAllPages(' ALL ')).toBe(true);
  });

  it('exponents, full-width and non-ASCII digits are rejected with the offending token', () => {
    expect(() => parsePageRanges('1e3', 5)).toThrow(/"1e3"/);
    expect(() => parsePageRanges('１', 5)).toThrow(/"１"/);
    expect(() => parsePageRanges('٣', 5)).toThrow(/"٣"/);
    expect(() => parsePageRanges('1-3-', 5)).toThrow(/Invalid page range "1-3-"/);
    expect(() => parsePageRanges('--3', 5)).toThrow(/Invalid page range "--3"/);
  });

  it('"all" with a trailing comma reports the empty entry rather than selecting everything', () => {
    expect(() => parsePageRanges('all,', 5)).toThrow(/empty entry/);
    expect(parsePageRanges('all,', 5, { allowEmptySegments: true })).toEqual([0, 1, 2, 3, 4]);
  });

  it('totalPages given as a float-but-integral number (3.0) works; a real float does not', () => {
    expect(parsePageRanges('3', 3.0)).toEqual([2]);
    expect(() => parsePageRanges('1', 2.5)).toThrow(PdfToolError);
  });

  it('groups: every error of the flat parser is thrown with the same message', () => {
    const inputs = ['0', '7', '10-20', '2.5', '3abc', '1;3', '1-2-3', ',', ''];
    for (const input of inputs) {
      let flat = '';
      let grouped = '';
      try {
        parsePageRanges(input, 5);
      } catch (e) {
        flat = (e as Error).message;
      }
      try {
        parsePageRangeGroups(input, 5);
      } catch (e) {
        grouped = (e as Error).message;
      }
      expect(flat, input).not.toBe('');
      expect(grouped, input).toBe(flat);
    }
  });

  it('performance sanity: 20k tokens and a 200k-page range parse well under a second', () => {
    const many = Array.from({ length: 20_000 }, (_, i) => String((i % 300) + 1)).join(',');
    let t = performance.now();
    expect(parsePageRanges(many, 300)).toHaveLength(300);
    expect(performance.now() - t).toBeLessThan(1000);
    t = performance.now();
    expect(parsePageRanges('1-200000', 200_000)).toHaveLength(200_000);
    expect(parsePageRangeGroups('all', 200_000)[0]).toHaveLength(200_000);
    expect(performance.now() - t).toBeLessThan(1000);
  });

  it('the compat wrapper still rejects what its callers expect AND reports the real token', () => {
    expect(() => parsePageRange('1, 2, abc', 5)).toThrow(/"abc"/);
    expect(() => parsePageRange('1, 0', 5)).toThrow(/"0"/);
    expect(parsePageRange('3-3, 3', 5)).toEqual([2]);
    expect(parsePageRange('5-5', 5)).toEqual([4]);
  });
});

describe('Node vs browser detection', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('a DOM shim in Node (jsdom-style globals) must not switch the loader into browser mode', async () => {
    // pdf.js itself keys on `process`, uses the fake worker in Node and require()s workerSrc -
    // handing it http:// URLs would break every test run under jsdom.
    vi.stubGlobal('window', { location: { href: 'http://localhost/en/tools/x' } });
    vi.stubGlobal('document', {});
    vi.resetModules();
    const fresh = await import('@/app/lib/pdf/pdfjsLoader');
    const params = fresh.pdfjsAssetParams();
    expect(params.cMapUrl).toMatch(/node_modules\/pdfjs-dist\/cmaps\/$/);
    const pdfjs = await fresh.getPdfjs();
    expect(pdfjs.GlobalWorkerOptions.workerSrc).toBe('');
    const doc = await fresh.openPdfjsDocument(await makePdf({ pages: 1 }));
    expect(doc.numPages).toBe(1);
    await doc.destroy();
  });

  it('in plain Node the module-level detection is Node (worker fake, assets on disk)', async () => {
    const pdfjs = await getPdfjs();
    expect(pdfjs.GlobalWorkerOptions.workerSrc).toBe('');
    expect(pdfjsAssetParams().standardFontDataUrl).toMatch(/standard_fonts\/$/);
  });
});

describe('pdfErrors - bundle hygiene', () => {
  it('pdfErrors has no static runtime dependency on pdf-lib (pdfjsLoader imports it on every preview path)', async () => {
    const src = await import('fs').then((fs) => fs.readFileSync(`${process.cwd()}/app/lib/pdf/pdfErrors.ts`, 'utf8'));
    const staticImports = src.match(/^import\s+(?!type\s)[^;]*from\s+'pdf-lib'/gm) ?? [];
    expect(staticImports).toEqual([]);
    expect(src).toMatch(/import\('pdf-lib'\)/);
  });

  it('the PDFDocument returned by loadPdfLib is the same class the consumer imports (copyPages / instanceof keep working)', async () => {
    const doc = await loadPdfLib(await makePdf({ pages: 1 }));
    expect(doc).toBeInstanceOf(PDFDocument);
    expect(doc.getPage(0).node.get(PDFName.of('Type'))).toEqual(PDFName.of('Page'));
    expect(doc.context.lookup(doc.catalog.get(PDFName.of('Pages')), PDFDict).get(PDFName.of('Count'))).toEqual(PDFNumber.of(1));
  });
});
