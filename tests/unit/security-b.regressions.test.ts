/**
 * Regression tests for the security-b fixes (redact + remove-hidden-data) that the audit suites
 * do not cover: nested / OCMD / BaseState layers, the content-stream tokenizer, JPEG segment
 * stripping, outline actions, the detection pass, option combinations, widget/field removal,
 * combined rotation + crop box, the rasterizer contract and the error codes.
 */
import { describe, it, expect } from 'vitest';
import {
  PDFDocument,
  PDFName,
  PDFString,
  PDFHexString,
  PDFDict,
  PDFArray,
  PDFStream,
  PDFRawStream,
  PDFRef,
  PDFObject,
  StandardFonts,
  decodePDFRawStream,
  degrees,
  rgb,
} from 'pdf-lib';
import { sanitizePdf, inspectPdf, stripJpegMetadata } from '@/app/lib/pdf/sanitizePdf';
import {
  redactPdf,
  redactionScale,
  redactionBoxToPdfRect,
  REDACT_MAX_PIXELS,
  type RasterizerFactory,
  type RasterizeRequest,
} from '@/app/lib/pdf/redactPdf';
import { getPageView } from '@/app/lib/pdf/pageGeometry';
import { makePdfDoc, makeOutlinePdf, makePng, makeJpeg, toFile, loadPdf, pageTexts } from '../helpers/fixtures';

// ---------------------------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------------------------

/** Every decoded string and stream body of the file plus the raw bytes. */
async function allText(bytes: Uint8Array): Promise<string> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const chunks: string[] = [Buffer.from(bytes).toString('latin1')];
  const seen = new Set<PDFObject>();
  const walk = (obj: PDFObject | undefined): void => {
    if (!obj || seen.has(obj) || obj instanceof PDFRef) return;
    seen.add(obj);
    if (obj instanceof PDFString || obj instanceof PDFHexString) chunks.push(obj.decodeText());
    else if (obj instanceof PDFArray) obj.asArray().forEach(walk);
    else if (obj instanceof PDFStream) {
      walk(obj.dict);
      try { chunks.push(Buffer.from(obj instanceof PDFRawStream ? decodePDFRawStream(obj).decode() : (obj as any).getContents()).toString('latin1')); } catch { /* undecodable */ }
    } else if (obj instanceof PDFDict) for (const [, v] of obj.entries()) walk(v);
  };
  for (const [, obj] of doc.context.enumerateIndirectObjects()) walk(obj);
  return chunks.join('\n');
}

const sanitize = (bytes: Uint8Array) => sanitizePdf(toFile(bytes, 'in.pdf'));

const blankRasterizer: RasterizerFactory = async () => ({
  async render(req) {
    const width = Math.ceil(req.viewWidth * req.scale);
    const height = Math.ceil(req.viewHeight * req.scale);
    return { data: await makePng(width, height, { r: 255, g: 255, b: 255 }), format: 'png', width, height };
  },
});

/** Page with one visible line and a document-level OFF layer; `extra` adds content to page 1. */
async function makeLayerDoc(): Promise<{ doc: PDFDocument; ocg: PDFRef; fontKey: PDFName }> {
  const doc = await makePdfDoc({ pages: 1, lines: ['Visible body line'] });
  const ctx = doc.context;
  const page = doc.getPage(0);
  const font = doc.embedStandardFont(StandardFonts.Helvetica);
  const ocg = ctx.register(ctx.obj({ Type: 'OCG', Name: PDFString.of('Hidden draft layer') }));
  doc.catalog.set(PDFName.of('OCProperties'), ctx.obj({ OCGs: [ocg], D: { OFF: [ocg] } }));
  const fontKey = page.node.newFontDictionary('FHidden', font.ref);
  return { doc, ocg, fontKey };
}

const textOps = (fontKey: PDFName, text: string, y = 300) => `BT ${fontKey.toString()} 12 Tf 1 0 0 1 50 ${y} Tm (${text}) Tj ET`;

// ---------------------------------------------------------------------------------------------
// sanitize: optional content
// ---------------------------------------------------------------------------------------------

describe('sanitizePdf - hidden layers', () => {
  it('strips a hidden span nested inside a form XObject and keeps the visible text of that XObject', async () => {
    const { doc, ocg, fontKey } = await makeLayerDoc();
    const ctx = doc.context;
    const page = doc.getPage(0);
    const font = doc.embedStandardFont(StandardFonts.Helvetica);
    const xobj = ctx.formXObject([], {
      BBox: [0, 0, 600, 800],
      Resources: { Font: { FX: font.ref }, Properties: { OC1: ocg } },
    });
    // rebuild the form stream with real content (formXObject only takes operators)
    const body = `BT /FX 12 Tf 1 0 0 1 50 400 Tm (XOBJ-VISIBLE) Tj ET\n/OC /OC1 BDC\nBT /FX 12 Tf 1 0 0 1 50 380 Tm (XOBJ-HIDDEN-SECRET) Tj ET\nEMC\n`;
    const stream = ctx.stream(body, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 600, 800], Resources: xobj.dict.get(PDFName.of('Resources')) });
    const xref = ctx.register(stream);
    const key = page.node.newXObject('Fx', xref);
    page.node.addContentStream(ctx.register(ctx.stream(`q ${key.toString()} Do Q\n/OC /MC0 BDC ${textOps(fontKey, 'PAGE-HIDDEN-SECRET')} EMC\n`)));
    page.node.Resources()!.set(PDFName.of('Properties'), ctx.obj({ MC0: ocg }));

    const out = await sanitize(await doc.save());
    const text = await allText(out);
    expect(text).not.toContain('XOBJ-HIDDEN-SECRET');
    expect(text).not.toContain('PAGE-HIDDEN-SECRET');
    expect(text).not.toContain('Hidden draft layer');
    expect((await pageTexts(out))[0]).toContain('XOBJ-VISIBLE');
    expect((await pageTexts(out))[0]).toContain('Visible body line');
    expect((await loadPdf(out)).catalog.has(PDFName.of('OCProperties'))).toBe(false);
  });

  it('drops an image XObject that belongs to a hidden layer together with its Do operator', async () => {
    const { doc, ocg } = await makeLayerDoc();
    const ctx = doc.context;
    const page = doc.getPage(0);
    const img = await doc.embedJpg(await makeJpeg(40, 40));
    await img.embed(); // registers the image stream so its dictionary can be tagged with /OC
    (ctx.lookup(img.ref) as PDFStream).dict.set(PDFName.of('OC'), ocg);
    page.drawImage(img, { x: 50, y: 50, width: 100, height: 100 });
    const input = await doc.save();
    const before = await loadPdf(input);
    expect(before.getPage(0).node.Resources()!.lookup(PDFName.of('XObject'), PDFDict).keys().length).toBe(1);

    const out = await sanitize(input);
    const after = await loadPdf(out);
    const xobj = after.getPage(0).node.Resources()!.lookup(PDFName.of('XObject'));
    expect(xobj instanceof PDFDict ? xobj.keys().length : 0).toBe(0);
    const streams = (await allText(out));
    expect(streams).not.toMatch(/\/\w+ Do/);
    expect(streams).not.toContain('DCTDecode');
  });

  it('evaluates OCMDs (/P /AllOn) and /BaseState /OFF', async () => {
    const doc = await makePdfDoc({ pages: 1 });
    const ctx = doc.context;
    const page = doc.getPage(0);
    const font = doc.embedStandardFont(StandardFonts.Helvetica);
    const fontKey = page.node.newFontDictionary('F1', font.ref);
    const a = ctx.register(ctx.obj({ Type: 'OCG', Name: PDFString.of('A') }));
    const b = ctx.register(ctx.obj({ Type: 'OCG', Name: PDFString.of('B') }));
    // BaseState OFF, only A is ON: B hidden; OCMD(AllOn of A,B) hidden; OCMD(AnyOn of A,B) visible
    doc.catalog.set(PDFName.of('OCProperties'), ctx.obj({ OCGs: [a, b], D: { BaseState: 'OFF', ON: [a] } }));
    const allOn = ctx.register(ctx.obj({ Type: 'OCMD', OCGs: [a, b], P: 'AllOn' }));
    const anyOn = ctx.register(ctx.obj({ Type: 'OCMD', OCGs: [a, b], P: 'AnyOn' }));
    page.node.Resources()!.set(PDFName.of('Properties'), ctx.obj({ PA: a, PB: b, PAll: allOn, PAny: anyOn }));
    page.node.addContentStream(ctx.register(ctx.stream([
      `/OC /PA BDC ${textOps(fontKey, 'LAYER-A-VISIBLE', 300)} EMC`,
      `/OC /PB BDC ${textOps(fontKey, 'LAYER-B-SECRET', 280)} EMC`,
      `/OC /PAll BDC ${textOps(fontKey, 'ALLON-SECRET', 260)} EMC`,
      `/OC /PAny BDC ${textOps(fontKey, 'ANYON-VISIBLE', 240)} EMC`,
    ].join('\n'))));

    const out = await sanitize(await doc.save());
    const text = await allText(out);
    expect(text).not.toContain('LAYER-B-SECRET');
    expect(text).not.toContain('ALLON-SECRET');
    const [page1] = await pageTexts(out);
    expect(page1).toContain('LAYER-A-VISIBLE');
    expect(page1).toContain('ANYON-VISIBLE');
    expect(page1).toContain('Page 1');
  });

  it('survives an inline image whose binary data contains "EMC" and nested marked content', async () => {
    const { doc, ocg, fontKey } = await makeLayerDoc();
    const ctx = doc.context;
    const page = doc.getPage(0);
    page.node.Resources()!.set(PDFName.of('Properties'), ctx.obj({ MC0: ocg }));
    // 4x1 gray 8bpc inline image whose 4 data bytes spell " EMC" (would break a naive EMC search)
    const inline = 'q 40 0 0 10 50 500 cm BI /W 4 /H 1 /CS /G /BPC 8 ID  EMC EI Q';
    const content = [
      `/Span BMC ${textOps(fontKey, 'OUTER-VISIBLE', 320)} /OC /MC0 BDC /Span BMC ${textOps(fontKey, 'NESTED-SECRET', 300)} EMC EMC EMC`,
      inline,
      `/OC /MC0 BDC ${inline} ${textOps(fontKey, 'AFTER-IMAGE-SECRET', 280)} EMC`,
      textOps(fontKey, 'TAIL-VISIBLE', 260),
    ].join('\n');
    page.node.addContentStream(ctx.register(ctx.stream(content)));

    const out = await sanitize(await doc.save());
    const text = await allText(out);
    expect(text).not.toContain('NESTED-SECRET');
    expect(text).not.toContain('AFTER-IMAGE-SECRET');
    const [page1] = await pageTexts(out);
    expect(page1).toContain('OUTER-VISIBLE');
    expect(page1).toContain('TAIL-VISIBLE');
    expect((await loadPdf(out)).catalog.has(PDFName.of('OCProperties'))).toBe(false);
  });

  it('keeps /OCProperties (hidden stays hidden) when a hidden span cannot be cut safely', async () => {
    const { doc, ocg, fontKey } = await makeLayerDoc();
    const ctx = doc.context;
    const page = doc.getPage(0);
    page.node.Resources()!.set(PDFName.of('Properties'), ctx.obj({ MC0: ocg }));
    // the hidden span opens a graphics state that is closed outside it: cutting it would corrupt the page
    page.node.addContentStream(ctx.register(ctx.stream(`/OC /MC0 BDC q ${textOps(fontKey, 'UNBALANCED-SECRET')} EMC Q`)));

    const out = await sanitize(await doc.save());
    const after = await loadPdf(out);
    const props = after.catalog.lookup(PDFName.of('OCProperties'), PDFDict);
    expect(props).toBeInstanceOf(PDFDict);
    const d = props.lookup(PDFName.of('D'), PDFDict);
    expect(d.lookup(PDFName.of('OFF'), PDFArray).size()).toBe(1);
    expect(after.getPage(0).node.Resources()!.lookup(PDFName.of('Properties'), PDFDict).has(PDFName.of('MC0'))).toBe(true);
  });

  it('a document without layers is left without /OCProperties and loses nothing', async () => {
    const out = await sanitize(await (await makePdfDoc({ pages: 2, lines: ['Body'] })).save());
    expect(await pageTexts(out)).toEqual(['Page 1 Body', 'Page 2 Body']);
  });
});

// ---------------------------------------------------------------------------------------------
// sanitize: actions, names, metadata, options
// ---------------------------------------------------------------------------------------------

describe('sanitizePdf - actions and navigation', () => {
  it('strips JavaScript from outline items (also behind a /Next chain) but keeps the bookmarks', async () => {
    const doc = await PDFDocument.load(await makeOutlinePdf([{ title: 'Chapter 1', pageIndex: 0 }, { title: 'Chapter 2', pageIndex: 1 }], { pages: 2 }));
    const ctx = doc.context;
    const outlines = doc.catalog.lookup(PDFName.of('Outlines'), PDFDict);
    const first = outlines.lookup(PDFName.of('First'), PDFDict);
    first.set(PDFName.of('A'), ctx.obj({ S: 'JavaScript', JS: PDFString.of('app.alert("OUTLINEJS-SECRET")') }));
    const second = first.lookup(PDFName.of('Next'), PDFDict);
    second.set(PDFName.of('A'), ctx.obj({
      S: 'GoTo', D: [doc.getPage(1).ref, 'Fit'],
      Next: { S: 'JavaScript', JS: PDFString.of('app.alert("CHAINED-SECRET")') },
    }));

    const out = await sanitize(await doc.save());
    const text = await allText(out);
    expect(text).not.toContain('OUTLINEJS-SECRET');
    expect(text).not.toContain('CHAINED-SECRET');
    const after = await loadPdf(out);
    const o = after.catalog.lookup(PDFName.of('Outlines'), PDFDict);
    const f = o.lookup(PDFName.of('First'), PDFDict);
    expect(f.lookup(PDFName.of('Title'), PDFHexString).decodeText()).toBe('Chapter 1');
    expect(f.has(PDFName.of('A'))).toBe(false);
    expect(f.has(PDFName.of('Dest'))).toBe(true);
    expect(f.lookup(PDFName.of('Next'), PDFDict).has(PDFName.of('A'))).toBe(false);
  });

  it('keeps named destinations (used by bookmarks) while the JavaScript and EmbeddedFiles name trees go', async () => {
    const doc = await makePdfDoc({ pages: 2 });
    const ctx = doc.context;
    doc.addJavaScript('x', 'app.alert("DOCJS-SECRET")');
    const names = doc.catalog.lookup(PDFName.of('Names'), PDFDict);
    names.set(PDFName.of('Dests'), ctx.obj({ Names: [PDFString.of('chapter-two'), [doc.getPage(1).ref, 'Fit']] }));
    const out = await sanitize(await doc.save());
    const after = await loadPdf(out);
    const n = after.catalog.lookup(PDFName.of('Names'), PDFDict);
    expect(n.has(PDFName.of('Dests'))).toBe(true);
    expect(n.has(PDFName.of('JavaScript'))).toBe(false);
    expect(await allText(out)).not.toContain('DOCJS-SECRET');
  });

  it('writes no Info dictionary at all (no Producer / dates stamped back by pdf-lib)', async () => {
    const out = await sanitize(await (await makePdfDoc({ pages: 1, title: 'T', producer: 'P' })).save());
    const after = await PDFDocument.load(out, { updateMetadata: false });
    expect(after.context.trailerInfo.Info).toBeUndefined();
    const raw = Buffer.from(out).toString('latin1');
    expect(raw).not.toContain('/Producer');
    expect(raw).not.toContain('/CreationDate');
  });

  it('honours the individual options (links kept, comments kept)', async () => {
    const doc = await makePdfDoc({ pages: 1 });
    const ctx = doc.context;
    const page = doc.getPage(0);
    const link = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [50, 700, 250, 720], A: { S: 'URI', URI: PDFString.of('https://keep.example/') } }));
    const note = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Text', Rect: [300, 700, 320, 720], Contents: PDFString.of('KEEP-COMMENT') }));
    page.node.set(PDFName.of('Annots'), ctx.obj([link, note]));
    const input = await doc.save();

    const keptLinks = await allText(await sanitizePdf(toFile(input, 'a.pdf'), { removeLinks: false }));
    expect(keptLinks).toContain('https://keep.example/');
    expect(keptLinks).not.toContain('KEEP-COMMENT');

    const keptComments = await allText(await sanitizePdf(toFile(input, 'a.pdf'), { removeAnnotations: false }));
    expect(keptComments).toContain('KEEP-COMMENT');
    expect(keptComments).not.toContain('https://keep.example/');
  });

  it('rejects an encrypted PDF with the PDF_ENCRYPTED code', async () => {
    const doc = await makePdfDoc({ pages: 1 });
    const ctx = doc.context;
    ctx.trailerInfo.Encrypt = ctx.register(ctx.obj({ Filter: 'Standard', V: 1, R: 2, O: PDFHexString.of('00'.repeat(32)), U: PDFHexString.of('00'.repeat(32)), P: -44 }));
    const bytes = await doc.save({ useObjectStreams: false });
    await expect(sanitize(bytes)).rejects.toMatchObject({ code: 'PDF_ENCRYPTED' });
    await expect(inspectPdf(toFile(bytes, 'x.pdf'))).rejects.toMatchObject({ code: 'PDF_ENCRYPTED' });
  });
});

describe('stripJpegMetadata', () => {
  it('drops APP1 (EXIF), APP13 (IPTC) and COM segments, keeps JFIF / ICC / Adobe markers and the image data', async () => {
    const jpeg = await makeJpeg(16, 16);
    const seg = (marker: number, payload: Buffer) => Buffer.concat([Buffer.from([0xff, marker, (payload.length + 2) >> 8, (payload.length + 2) & 0xff]), payload]);
    const withMeta = Buffer.concat([
      Buffer.from(jpeg.subarray(0, 2)),
      seg(0xe1, Buffer.from('Exif\0\0SECRET-EXIF', 'latin1')),
      seg(0xe2, Buffer.from('ICC_PROFILE\0keep', 'latin1')),
      seg(0xed, Buffer.from('Photoshop 3.0\0SECRET-IPTC', 'latin1')),
      seg(0xee, Buffer.from('Adobe\0keep', 'latin1')),
      seg(0xfe, Buffer.from('SECRET-COMMENT', 'latin1')),
      Buffer.from(jpeg.subarray(2)),
    ]);
    const out = Buffer.from(stripJpegMetadata(new Uint8Array(withMeta))!).toString('latin1');
    expect(out).not.toContain('SECRET-EXIF');
    expect(out).not.toContain('SECRET-IPTC');
    expect(out).not.toContain('SECRET-COMMENT');
    expect(out).toContain('ICC_PROFILE');
    expect(out).toContain('Adobe\0keep');
    expect(out.endsWith(Buffer.from(jpeg.subarray(jpeg.length - 2)).toString('latin1'))).toBe(true);
    expect(out.startsWith('\xff\xd8')).toBe(true);
  });

  it('returns the same bytes when nothing has to go and null for a non-JPEG', async () => {
    const jpeg = await makeJpeg(8, 8);
    const clean = stripJpegMetadata(jpeg);
    expect(clean && clean.length <= jpeg.length).toBe(true);
    expect(stripJpegMetadata(new Uint8Array([1, 2, 3, 4]))).toBeNull();
    expect(stripJpegMetadata(new Uint8Array([0xff, 0xd8, 0x00, 0x00]))).toBeNull();
  });
});

describe('inspectPdf - detection pass', () => {
  it('counts every category of the settings card', async () => {
    const doc = await makePdfDoc({ pages: 1, title: 'T', author: 'A' });
    const ctx = doc.context;
    const page = doc.getPage(0);
    doc.addJavaScript('startup', 'app.alert(1)');
    await doc.attach(new TextEncoder().encode('x'), 'a.txt');
    await doc.attach(new TextEncoder().encode('y'), 'b.txt');
    page.node.set(PDFName.of('AA'), ctx.obj({ O: { S: 'JavaScript', JS: PDFString.of('1') } }));
    const note = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Text', Rect: [1, 1, 2, 2], Contents: PDFString.of('c') }));
    const hl = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Highlight', Rect: [1, 1, 2, 2] }));
    const l1 = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [1, 1, 2, 2], A: { S: 'URI', URI: PDFString.of('https://a') } }));
    const l2 = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [1, 1, 2, 2], A: { S: 'URI', URI: PDFString.of('https://b') } }));
    page.node.set(PDFName.of('Annots'), ctx.obj([note, hl, l1, l2]));
    doc.getForm().createTextField('f1').addToPage(page, { x: 10, y: 10, width: 50, height: 10 });
    doc.getForm().createCheckBox('f2').addToPage(page, { x: 10, y: 30, width: 10, height: 10 });
    const ocgA = ctx.register(ctx.obj({ Type: 'OCG', Name: PDFString.of('A') }));
    const ocgB = ctx.register(ctx.obj({ Type: 'OCG', Name: PDFString.of('B') }));
    doc.catalog.set(PDFName.of('OCProperties'), ctx.obj({ OCGs: [ocgA, ocgB], D: { OFF: [ocgB] } }));

    const report = await inspectPdf(toFile(await doc.save(), 'x.pdf'));
    expect(report.metadata).toBeGreaterThanOrEqual(2);
    expect(report.javascript).toBeGreaterThanOrEqual(2);
    expect(report.embeddedFiles).toBe(2);
    expect(report.annotations).toBe(2);
    expect(report.links).toBe(2);
    expect(report.formFields).toBe(2);
    expect(report.hiddenLayers).toBe(1);
  });

  it('reports zeros for a clean file and does not touch the input', async () => {
    const clean = await makePdfDoc({ pages: 1 });
    delete clean.context.trailerInfo.Info; // pdf-lib stamps Producer/Creator/dates on every new document
    const bytes = await clean.save();
    const copy = new Uint8Array(bytes);
    const report = await inspectPdf(toFile(bytes, 'x.pdf'));
    expect(report).toEqual({ metadata: 0, javascript: 0, embeddedFiles: 0, annotations: 0, formFields: 0, hiddenLayers: 0, links: 0 });
    expect(Buffer.from(bytes).equals(Buffer.from(copy))).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------
// redact
// ---------------------------------------------------------------------------------------------

const SECRET = 'SECRET-SSN-123-45-6789';

async function makeSecretPdf(opts: { rotation?: number; mediaBox?: [number, number, number, number]; cropBox?: [number, number, number, number]; pages?: number } = {}): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < (opts.pages ?? 1); i++) {
    const page = doc.addPage([595.28, 841.89]);
    page.drawText(SECRET, { x: 200, y: 500, size: 14, font });
    page.drawText('PUBLIC-INFO', { x: 200, y: 300, size: 14, font });
    if (opts.mediaBox) page.setMediaBox(...opts.mediaBox);
    if (opts.cropBox) page.setCropBox(...opts.cropBox);
    if (opts.rotation) page.setRotation(degrees(opts.rotation));
  }
  return doc.save();
}

/** Normalised selector box around `needle` plus its centre in user space (same as the audit test). */
async function locateText(bytes: Uint8Array, needle: string) {
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.js');
  const lib = pdfjs.getDocument ? pdfjs : pdfjs.default;
  const doc = await lib.getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
  const page = await doc.getPage(1);
  const viewport = page.getViewport({ scale: 1 });
  const item = (await page.getTextContent()).items.find((it: any) => it.str.includes(needle));
  const [, , , , e, f] = item.transform as number[];
  const pts = [[e, f], [e + item.width, f], [e, f + item.height], [e + item.width, f + item.height]].map(([x, y]) => viewport.convertToViewportPoint(x, y) as [number, number]);
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const left = Math.min(...xs) - 6, top = Math.min(...ys) - 6, right = Math.max(...xs) + 6, bottom = Math.max(...ys) + 6;
  await doc.destroy();
  return {
    area: { pageNumber: 1, x: left / viewport.width, y: top / viewport.height, width: (right - left) / viewport.width, height: (bottom - top) / viewport.height },
    centre: { x: e + item.width / 2, y: f + item.height / 2 },
    viewBox: { x: left, y: top, width: right - left, height: bottom - top },
  };
}

const inside = (r: [number, number, number, number], p: { x: number; y: number }) =>
  p.x >= Math.min(r[0], r[2]) && p.x <= Math.max(r[0], r[2]) && p.y >= Math.min(r[1], r[3]) && p.y <= Math.max(r[1], r[3]);

describe('redactPdf - geometry and rasterizer contract', () => {
  it('maps the box correctly on a page that is both rotated (90) and cropped with an offset', async () => {
    const input = await makeSecretPdf({ rotation: 90, mediaBox: [100, 100, 450, 650], cropBox: [120, 120, 400, 600] });
    const { area, centre } = await locateText(input, SECRET);
    const page = (await loadPdf(input)).getPage(0);
    const rect = redactionBoxToPdfRect(getPageView(page), area);
    expect(inside(rect, centre)).toBe(true);
    expect(inside(rect, { x: 220, y: 305 })).toBe(false); // the public line

    const requests: RasterizeRequest[] = [];
    const spy: RasterizerFactory = async (bytes) => {
      const inner = await blankRasterizer(bytes);
      return { render: (req) => { requests.push(req); return inner.render(req); } };
    };
    const out = await redactPdf({ file: toFile(input, 'in.pdf'), redactions: [area], rasterizer: spy });
    expect(requests).toHaveLength(1);
    // the rasterizer sees the DISPLAYED page (90 degrees: 480 wide x 280 tall) and the box in view points
    expect(requests[0].viewWidth).toBeCloseTo(480, 5);
    expect(requests[0].viewHeight).toBeCloseTo(280, 5);
    const box = requests[0].boxes[0];
    expect(box.x).toBeCloseTo(area.x * 480, 3);
    expect(box.y).toBeCloseTo(area.y * 280, 3);
    const after = await loadPdf(out);
    expect(after.getPage(0).getRotation().angle).toBe(90);
    expect(after.getPage(0).getCropBox()).toEqual({ x: 120, y: 120, width: 280, height: 480 });
    expect((await pageTexts(out))[0]).toBe('');
  });

  it('accepts a box recorded with a negative size (drag up / left) and clamps boxes hanging over the page edge', async () => {
    const input = await makeSecretPdf();
    const { area, centre } = await locateText(input, SECRET);
    const flipped = { pageNumber: 1, x: area.x + area.width, y: area.y + area.height, width: -area.width, height: -area.height };
    const page = (await loadPdf(input)).getPage(0);
    expect(inside(redactionBoxToPdfRect(getPageView(page), flipped), centre)).toBe(true);
    const overhang = redactionBoxToPdfRect(getPageView(page), { pageNumber: 1, x: 0.9, y: 0.9, width: 0.5, height: 0.5 });
    expect(Math.max(overhang[0], overhang[2])).toBeLessThanOrEqual(595.28 + 1e-6);
    expect(Math.min(overhang[1], overhang[3])).toBeGreaterThanOrEqual(-1e-6);
  });

  it('caps the render scale so huge pages stay under the canvas pixel budget', () => {
    expect(redactionScale(595.28, 841.89)).toBeCloseTo(200 / 72, 6);
    const big = redactionScale(5000, 5000);
    expect(big * 5000 * (big * 5000)).toBeLessThanOrEqual(REDACT_MAX_PIXELS + 1);
    expect(redactionScale(100, 100, 72)).toBe(1);
  });

  it('embeds the bitmap as the only XObject of the page and drops the structure tree', async () => {
    const doc = await PDFDocument.load(await makeSecretPdf());
    doc.catalog.set(PDFName.of('StructTreeRoot'), doc.context.obj({ Type: 'StructTreeRoot' }));
    doc.catalog.set(PDFName.of('MarkInfo'), doc.context.obj({ Marked: true }));
    const input = await doc.save();
    const { area } = await locateText(input, SECRET);
    const out = await redactPdf({ file: toFile(input, 'in.pdf'), redactions: [area], rasterizer: blankRasterizer });
    const after = await loadPdf(out);
    expect(after.catalog.has(PDFName.of('StructTreeRoot'))).toBe(false);
    expect(after.catalog.has(PDFName.of('MarkInfo'))).toBe(false);
    const xobjects = after.getPage(0).node.Resources()!.lookup(PDFName.of('XObject'), PDFDict);
    expect(xobjects.keys().length).toBe(1);
    const img = xobjects.lookup(xobjects.keys()[0], PDFStream);
    expect(img.dict.get(PDFName.of('Subtype'))).toBe(PDFName.of('Image'));
    expect(after.getPage(0).getSize()).toEqual({ width: 595.28, height: 841.89 });
  });
});

describe('redactPdf - annotations and forms', () => {
  it('removes the field of a widget under the box from the AcroForm and keeps a field outside the box intact', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage([595.28, 841.89]);
    page.drawText('x', { x: 50, y: 50, size: 10, font });
    const form = doc.getForm();
    const ssn = form.createTextField('ssn');
    ssn.setText('123-45-6789');
    ssn.addToPage(page, { x: 100, y: 600, width: 200, height: 24 });
    const city = form.createTextField('city');
    city.setText('Kyiv');
    city.addToPage(page, { x: 100, y: 200, width: 200, height: 24 });
    const input = await doc.save();
    const H = 841.89, W = 595.28;
    const out = await redactPdf({
      file: toFile(input, 'form.pdf'),
      redactions: [{ pageNumber: 1, x: 90 / W, y: (H - 634) / H, width: 220 / W, height: 44 / H }],
      rasterizer: blankRasterizer,
    });
    const after = await PDFDocument.load(out, { updateMetadata: false });
    const names = after.getForm().getFields().map((f) => f.getName());
    expect(names).toEqual(['city']);
    expect(after.getForm().getTextField('city').getText()).toBe('Kyiv');
    const text = await allText(out);
    expect(text).not.toContain('123-45-6789');
    expect(text).not.toContain('ssn');
    const annots = after.getPage(0).node.Annots()!.asArray();
    expect(annots).toHaveLength(1);
  });

  it('removes the popup of a removed note and a reply (IRT) to it', async () => {
    const doc = await PDFDocument.load(await makeSecretPdf());
    const ctx = doc.context;
    const page = doc.getPage(0);
    const noteRef = ctx.nextRef();
    const popupRef = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Popup', Rect: [400, 400, 500, 500], Parent: noteRef, Open: true }));
    ctx.assign(noteRef, ctx.obj({ Type: 'Annot', Subtype: 'Text', Rect: [200, 496, 220, 516], Contents: PDFString.of('POPUP-SECRET'), Popup: popupRef }));
    const replyRef = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Text', Rect: [20, 20, 40, 40], Contents: PDFString.of('REPLY-SECRET'), IRT: noteRef }));
    const keepRef = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Text', Rect: [20, 60, 40, 80], Contents: PDFString.of('OTHER-NOTE') }));
    page.node.set(PDFName.of('Annots'), ctx.obj([noteRef, popupRef, replyRef, keepRef]));
    const input = await doc.save();
    const { area } = await locateText(input, SECRET);
    const out = await redactPdf({ file: toFile(input, 'in.pdf'), redactions: [area], rasterizer: blankRasterizer });
    const text = await allText(out);
    expect(text).not.toContain('POPUP-SECRET');
    expect(text).not.toContain('REPLY-SECRET');
    expect(text).toContain('OTHER-NOTE');
    expect((await loadPdf(out)).getPage(0).node.Annots()!.size()).toBe(1);
  });
});

describe('redactPdf - errors', () => {
  it('fails with REDACT_AREAS_OUT_OF_RANGE when only SOME areas point past the last page (no partial silent skip)', async () => {
    const input = await makeSecretPdf({ pages: 2 });
    const { area } = await locateText(input, SECRET);
    await expect(redactPdf({
      file: toFile(input, 'in.pdf'),
      redactions: [area, { ...area, pageNumber: 5 }],
      rasterizer: blankRasterizer,
    })).rejects.toMatchObject({ code: 'REDACT_AREAS_OUT_OF_RANGE' });
    await expect(redactPdf({ file: toFile(input, 'in.pdf'), redactions: [{ ...area, pageNumber: 0 }], rasterizer: blankRasterizer }))
      .rejects.toMatchObject({ code: 'REDACT_AREAS_OUT_OF_RANGE' });
    await expect(redactPdf({ file: toFile(input, 'in.pdf'), redactions: [], rasterizer: blankRasterizer }))
      .rejects.toMatchObject({ code: 'REDACT_NO_AREAS' });
  });

  it('rejects an encrypted PDF with PDF_ENCRYPTED before rendering anything', async () => {
    const doc = await makePdfDoc({ pages: 1 });
    const ctx = doc.context;
    ctx.trailerInfo.Encrypt = ctx.register(ctx.obj({ Filter: 'Standard', V: 1, R: 2, O: PDFHexString.of('00'.repeat(32)), U: PDFHexString.of('00'.repeat(32)), P: -44 }));
    const bytes = await doc.save({ useObjectStreams: false });
    let rendered = false;
    const spy: RasterizerFactory = async () => { rendered = true; return blankRasterizer(bytes); };
    await expect(redactPdf({ file: toFile(bytes, 'x.pdf'), redactions: [{ pageNumber: 1, x: 0.1, y: 0.1, width: 0.2, height: 0.1 }], rasterizer: spy }))
      .rejects.toMatchObject({ code: 'PDF_ENCRYPTED' });
    expect(rendered).toBe(false);
  });
});

describe('fixture sanity', () => {
  it('rgb/degrees helpers are the pdf-lib ones (keeps the imports used)', () => {
    expect(rgb(0, 0, 0).type).toBe('RGB');
    expect(degrees(90).angle).toBe(90);
  });
});
