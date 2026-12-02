/**
 * Unit tests for app/lib/pdf/redactPdf.ts (tool id: redact).
 *
 * The tool promises "Permanently black out sensitive information" / "Redaction is permanent and
 * cannot be undone". These tests encode that promise: after redaction the covered text must be
 * GONE from the file (not merely hidden behind a black rectangle), and the rectangle must land
 * where the user drew it in the selector (which works in pdfjs *viewport* space: CropBox-relative,
 * /Rotate applied, top-left origin, normalised 0..1).
 */
import { describe, it, expect } from 'vitest';
import {
  PDFDocument,
  PDFName,
  PDFArray,
  PDFDict,
  PDFRawStream,
  PDFString,
  StandardFonts,
  decodePDFRawStream,
  degrees,
} from 'pdf-lib';
import { redactPdf, type RedactionArea, type RedactPdfOptions, type RasterizerFactory } from '@/app/lib/pdf/redactPdf';
import { makePdf, makeImagePdf, makePng, toFile, loadPdf, pageTexts } from '../helpers/fixtures';

/**
 * redactPdf rasterises every redacted page with pdf.js on a canvas (browser only). Node has no
 * canvas, so the tests inject a rasterizer that returns a blank page bitmap of the requested size;
 * the pixel truth (box really black where drawn) is asserted by tests/e2e/redact.e2e.test.ts.
 */
export const blankRasterizer: RasterizerFactory = async () => ({
  async render(req) {
    const width = Math.ceil(req.viewWidth * req.scale);
    const height = Math.ceil(req.viewHeight * req.scale);
    return { data: await makePng(width, height, { r: 255, g: 255, b: 255 }), format: 'png', width, height };
  },
});

const redact = (opts: Omit<RedactPdfOptions, 'rasterizer'>) => redactPdf({ ...opts, rasterizer: blankRasterizer });

const SECRET = 'SECRET-SSN-123-45-6789';
const PUBLIC = 'PUBLIC-INFO-KEEP-ME';
const SECRET_POS = { x: 200, y: 500, size: 14 };
const PUBLIC_POS = { x: 200, y: 300, size: 14 };

interface SecretPdfOptions {
  pages?: number;
  rotation?: number;
  mediaBox?: [number, number, number, number];
  cropBox?: [number, number, number, number];
}

/** Every page carries a SECRET line and a PUBLIC line at fixed user-space positions. */
async function makeSecretPdf(opts: SecretPdfOptions = {}): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < (opts.pages ?? 1); i++) {
    const page = doc.addPage([595.28, 841.89]);
    page.drawText(`${SECRET}-P${i + 1}`, { ...SECRET_POS, font });
    page.drawText(`${PUBLIC}-P${i + 1}`, { ...PUBLIC_POS, font });
    if (opts.mediaBox) page.setMediaBox(...opts.mediaBox);
    if (opts.cropBox) page.setCropBox(...opts.cropBox);
    if (opts.rotation) page.setRotation(degrees(opts.rotation));
  }
  return doc.save();
}

async function getPdfjs(): Promise<any> {
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.js');
  return pdfjs.getDocument ? pdfjs : pdfjs.default;
}

interface LocatedText {
  /** Normalised viewport box a user would draw around the text in RedactSelector. */
  area: RedactionArea;
  /** Centre of the text in PDF user space. */
  centre: { x: number; y: number };
}

/**
 * Finds `needle` on a page with pdfjs and returns (a) the box the user would draw around it in the
 * selector - the selector normalises mouse positions against page.getViewport({scale:1}) - and
 * (b) where that text really lives in PDF user space.
 */
async function locateText(bytes: Uint8Array, pageNumber: number, needle: string, pad = 6): Promise<LocatedText> {
  const lib = await getPdfjs();
  const doc = await lib.getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
  const page = await doc.getPage(pageNumber);
  const viewport = page.getViewport({ scale: 1 });
  const content = await page.getTextContent();
  const item = content.items.find((it: any) => it.str.includes(needle));
  if (!item) throw new Error(`text "${needle}" not found on page ${pageNumber}`);
  const [, , , , e, f] = item.transform as number[];
  const w = item.width as number;
  const h = item.height as number;
  const corners = [
    [e, f],
    [e + w, f],
    [e, f + h],
    [e + w, f + h],
  ].map(([x, y]) => viewport.convertToViewportPoint(x, y) as [number, number]);
  const xs = corners.map((c) => c[0]);
  const ys = corners.map((c) => c[1]);
  const left = Math.max(0, Math.min(...xs) - pad);
  const top = Math.max(0, Math.min(...ys) - pad);
  const right = Math.min(viewport.width, Math.max(...xs) + pad);
  const bottom = Math.min(viewport.height, Math.max(...ys) + pad);
  await doc.destroy();
  return {
    area: {
      pageNumber,
      x: left / viewport.width,
      y: top / viewport.height,
      width: (right - left) / viewport.width,
      height: (bottom - top) / viewport.height,
    },
    centre: { x: e + w / 2, y: f + h / 2 },
  };
}

async function contentStreams(doc: PDFDocument, pageIndex: number): Promise<string[]> {
  const page = doc.getPage(pageIndex);
  const contents = page.node.Contents();
  const refs = contents instanceof PDFArray ? contents.asArray() : contents ? [contents] : [];
  return refs.map((ref) => {
    const stream: any = doc.context.lookup(ref as any);
    const bytes: Uint8Array = stream instanceof PDFRawStream ? decodePDFRawStream(stream).decode() : stream.getContents();
    return Buffer.from(bytes).toString('latin1');
  });
}

interface Rect { x: number; y: number; w: number; h: number }

/** Black filled rectangles that the redactor appended (pdf-lib drawRectangle form, or `x y w h re f`). */
function filledRects(stream: string): Rect[] {
  const rects: Rect[] = [];
  const pdfLibForm =
    /1 0 0 1 (-?[\d.e+-]+) (-?[\d.e+-]+) cm\s+1 0 0 1 0 0 cm\s+1 0 0 1 0 0 cm\s+0 0 m\s+0 (-?[\d.e+-]+) l\s+(-?[\d.e+-]+) -?[\d.e+-]+ l/g;
  for (const m of stream.matchAll(pdfLibForm)) {
    rects.push({ x: +m[1], y: +m[2], h: +m[3], w: +m[4] });
  }
  const reForm = /(-?[\d.]+) (-?[\d.]+) (-?[\d.]+) (-?[\d.]+) re\s+f/g;
  for (const m of stream.matchAll(reForm)) {
    rects.push({ x: +m[1], y: +m[2], w: +m[3], h: +m[4] });
  }
  return rects;
}

async function redactionRects(bytes: Uint8Array, pageIndex: number): Promise<Rect[]> {
  const doc = await loadPdf(bytes);
  return (await contentStreams(doc, pageIndex)).flatMap(filledRects);
}

const covers = (r: Rect, p: { x: number; y: number }) =>
  p.x >= Math.min(r.x, r.x + r.w) && p.x <= Math.max(r.x, r.x + r.w) &&
  p.y >= Math.min(r.y, r.y + r.h) && p.y <= Math.max(r.y, r.y + r.h);

/** Literal + hex encodings of an ASCII string as pdf-lib would write it into a content stream. */
function encodings(text: string): string[] {
  return [text, Buffer.from(text, 'latin1').toString('hex').toUpperCase(), Buffer.from(text, 'latin1').toString('hex')];
}

describe('redactPdf - geometry on an ordinary A4 page', () => {
  it('draws a black rectangle that covers the text the user boxed (unrotated, 0,0 origin)', async () => {
    const input = await makeSecretPdf();
    const { area, centre } = await locateText(input, 1, SECRET);
    const out = await redact({ file: toFile(input, 'in.pdf'), redactions: [area] });
    const rects = await redactionRects(out, 0);
    expect(rects).toHaveLength(1);
    expect(covers(rects[0], centre)).toBe(true);
    // and it must not swallow the public line 200pt further down
    expect(covers(rects[0], { x: PUBLIC_POS.x + 20, y: PUBLIC_POS.y + 4 })).toBe(false);
  });

  it('keeps page count, page size and the text outside the box', async () => {
    const input = await makeSecretPdf({ pages: 3 });
    const { area } = await locateText(input, 2, SECRET);
    const out = await redact({ file: toFile(input, 'in.pdf'), redactions: [area] });
    const doc = await loadPdf(out);
    expect(doc.getPageCount()).toBe(3);
    expect(doc.getPage(1).getSize()).toEqual({ width: 595.28, height: 841.89 });
    const texts = await pageTexts(out);
    expect(texts[0]).toContain(`${SECRET}-P1`); // untouched page keeps everything
    // The redacted page is rasterised (that is what makes the removal real), so its remaining
    // content is an image and no longer extractable as text; the pixels are checked in the e2e suite.
    expect(texts[1]).toBe('');
    expect(texts[2]).toContain(`${SECRET}-P3`);
  });

  it('applies redactions on several pages and leaves the other pages untouched', async () => {
    const input = await makeSecretPdf({ pages: 3 });
    const a1 = (await locateText(input, 1, SECRET)).area;
    const a3 = (await locateText(input, 3, SECRET)).area;
    const a3b = (await locateText(input, 3, PUBLIC)).area;
    const out = await redact({ file: toFile(input, 'in.pdf'), redactions: [a1, a3, a3b] });
    expect(await redactionRects(out, 0)).toHaveLength(1);
    expect(await redactionRects(out, 1)).toHaveLength(0);
    expect(await redactionRects(out, 2)).toHaveLength(2);
  });

  it('rejects an empty redaction list', async () => {
    const input = await makeSecretPdf();
    await expect(redact({ file: toFile(input, 'in.pdf'), redactions: [] })).rejects.toThrow(/No redaction areas/);
  });

  it('gives an error (not a hang) for zero-byte and non-PDF input', async () => {
    const area: RedactionArea = { pageNumber: 1, x: 0.1, y: 0.1, width: 0.2, height: 0.1 };
    await expect(redact({ file: toFile(new Uint8Array(0), 'empty.pdf'), redactions: [area] })).rejects.toThrow();
    await expect(redact({ file: toFile('hello world', 'note.pdf'), redactions: [area] })).rejects.toThrow();
  });
});

describe('redactPdf - PERMANENT removal (security promise)', () => {
  it('text under the redaction box is not extractable with pdfjs', async () => {
    const input = await makeSecretPdf();
    const { area } = await locateText(input, 1, SECRET);
    const out = await redact({ file: toFile(input, 'in.pdf'), redactions: [area] });
    const [text] = await pageTexts(out);
    expect(text).not.toContain('SECRET');
    expect(text).not.toContain('123-45-6789');
  });

  it('the redacted string is gone from the raw content streams', async () => {
    const input = await makeSecretPdf();
    const { area } = await locateText(input, 1, SECRET);
    const out = await redact({ file: toFile(input, 'in.pdf'), redactions: [area] });
    const streams = (await contentStreams(await loadPdf(out), 0)).join('\n');
    for (const enc of encodings(SECRET)) {
      expect(streams.includes(enc), `content stream still contains ${enc.slice(0, 24)}...`).toBe(false);
    }
  });

  it('the redacted string does not survive ANYWHERE in the saved file (incl. orphaned objects)', async () => {
    // Added by the verifier. pdf-lib writes every indirect object of the context on save(), reachable or
    // not: replacing a page with removePage()/insertPage() (or deleting /Contents) leaves the old content
    // stream - with the secret - in the output bytes. So a fix must be checked against ALL objects of the
    // file, not only the streams that the page still references.
    const input = await makeSecretPdf();
    const { area } = await locateText(input, 1, SECRET);
    const out = await redact({ file: toFile(input, 'in.pdf'), redactions: [area] });
    const doc = await PDFDocument.load(out, { updateMetadata: false });
    const bodies: string[] = [Buffer.from(out).toString('latin1')];
    for (const [, obj] of doc.context.enumerateIndirectObjects()) {
      if (obj instanceof PDFRawStream) {
        try { bodies.push(Buffer.from(decodePDFRawStream(obj).decode()).toString('latin1')); } catch { /* undecodable stream */ }
      }
    }
    const haystack = bodies.join('\n');
    for (const enc of encodings(SECRET)) {
      expect(haystack.includes(enc), `some object of the saved file still contains ${enc.slice(0, 24)}...`).toBe(false);
    }
  });

  it('a full-page redaction leaves no text at all on that page', async () => {
    const input = await makeSecretPdf({ pages: 2 });
    const out = await redact({
      file: toFile(input, 'in.pdf'),
      redactions: [{ pageNumber: 1, x: 0, y: 0, width: 1, height: 1 }],
    });
    const texts = await pageTexts(out);
    expect(texts[0]).toBe('');
    expect(texts[1]).toContain(`${SECRET}-P2`);
  });

  it('link / comment annotations under the box are removed, the one outside survives', async () => {
    const doc = await PDFDocument.load(await makeSecretPdf());
    const ctx = doc.context;
    const page = doc.getPage(0);
    const under = [SECRET_POS.x, SECRET_POS.y - 4, SECRET_POS.x + 180, SECRET_POS.y + 14];
    const link = ctx.register(ctx.obj({
      Type: 'Annot', Subtype: 'Link', Rect: under, Border: [0, 0, 0],
      A: { Type: 'Action', S: 'URI', URI: PDFString.of('https://intranet.example/patient/123-45-6789') },
    }));
    const note = ctx.register(ctx.obj({
      Type: 'Annot', Subtype: 'Text', Rect: under, Contents: PDFString.of('SSN is 123-45-6789'),
    }));
    const keep = ctx.register(ctx.obj({
      Type: 'Annot', Subtype: 'Link', Rect: [PUBLIC_POS.x, PUBLIC_POS.y, PUBLIC_POS.x + 100, PUBLIC_POS.y + 14], Border: [0, 0, 0],
      A: { Type: 'Action', S: 'URI', URI: PDFString.of('https://example.com/public') },
    }));
    page.node.set(PDFName.of('Annots'), ctx.obj([link, note, keep]));
    const input = await doc.save();

    const { area } = await locateText(input, 1, SECRET);
    const out = await redact({ file: toFile(input, 'in.pdf'), redactions: [area] });
    const outDoc = await loadPdf(out);
    const annots = outDoc.getPage(0).node.Annots()?.asArray() ?? [];
    const dump = annots.map((a) => (outDoc.context.lookup(a) as PDFDict).toString()).join('\n');
    expect(dump).toContain('https://example.com/public'); // annotation outside the box survives
    expect(dump).not.toContain('123-45-6789');
  });

  it('an image completely covered by the box does not stay embedded in the page', async () => {
    const input = await makeImagePdf(1);
    // makeImagePdf draws the PNG at x=50..250, y=400..533 on an A4 page (top-left origin => y 0.36..0.53)
    const area: RedactionArea = { pageNumber: 1, x: 40 / 595.28, y: (841.89 - 545) / 841.89, width: 220 / 595.28, height: 160 / 841.89 };
    const before = await loadPdf(input);
    const xobjBefore = (before.getPage(0).node.Resources()!.lookup(PDFName.of('XObject'), PDFDict)).keys().length;
    expect(xobjBefore).toBe(2);
    const out = await redact({ file: toFile(input, 'in.pdf'), redactions: [area] });
    const after = await loadPdf(out);
    const xobj = after.getPage(0).node.Resources()!.lookup(PDFName.of('XObject'));
    const xobjAfter = xobj instanceof PDFDict ? xobj.keys().length : 0;
    // the covered PNG must be gone (the uncovered JPEG on the right may stay)
    expect(xobjAfter).toBeLessThan(xobjBefore);
  });
});

describe('redactPdf - selector coordinates vs PDF coordinates', () => {
  for (const rotation of [90, 180, 270]) {
    it(`box drawn over the text on a /Rotate ${rotation} page covers that text`, async () => {
      const input = await makeSecretPdf({ rotation });
      const { area, centre } = await locateText(input, 1, SECRET);
      const out = await redact({ file: toFile(input, 'in.pdf'), redactions: [area] });
      const rects = await redactionRects(out, 0);
      expect(rects.length).toBeGreaterThan(0);
      expect(rects.some((r) => covers(r, centre)), `rect ${JSON.stringify(rects[0])} does not cover text centre ${JSON.stringify(centre)}`).toBe(true);
    });
  }

  it('box drawn over the text on a page whose MediaBox/CropBox do not start at 0,0 covers that text', async () => {
    const input = await makeSecretPdf({ mediaBox: [100, 100, 450, 650], cropBox: [120, 120, 400, 600] });
    const { area, centre } = await locateText(input, 1, SECRET);
    const out = await redact({ file: toFile(input, 'in.pdf'), redactions: [area] });
    const rects = await redactionRects(out, 0);
    expect(rects.length).toBeGreaterThan(0);
    expect(rects.some((r) => covers(r, centre)), `rect ${JSON.stringify(rects[0])} does not cover text centre ${JSON.stringify(centre)}`).toBe(true);
  });

  it('MediaBox with a non-zero origin only (no CropBox)', async () => {
    const input = await makeSecretPdf({ mediaBox: [100, 100, 450, 650] });
    const { area, centre } = await locateText(input, 1, SECRET);
    const out = await redact({ file: toFile(input, 'in.pdf'), redactions: [area] });
    const rects = await redactionRects(out, 0);
    expect(rects.some((r) => covers(r, centre)), `rect ${JSON.stringify(rects[0])} does not cover text centre ${JSON.stringify(centre)}`).toBe(true);
  });
});

describe('redactPdf - silent no-op', () => {
  it('redactions that point at non-existent pages are an error, not a "successful" unchanged PDF', async () => {
    const input = await makeSecretPdf({ pages: 1 });
    // This is what ToolView passes after the user swapped a 3-page file for a 1-page file
    // (the `redactions` state is not cleared on file change).
    const stale: RedactionArea[] = [{ pageNumber: 3, x: 0.1, y: 0.1, width: 0.5, height: 0.1 }];
    await expect(redact({ file: toFile(input, 'in.pdf'), redactions: stale })).rejects.toThrow();
  });
});

describe('makePdf sanity (fixture used by the e2e test)', () => {
  it('has the label text where the e2e test expects it', async () => {
    const bytes = await makePdf({ pages: 1 });
    expect((await pageTexts(bytes))[0]).toBe('Page 1');
  });
});
