/**
 * Node-side helpers for the grayscale / invert-colors unit tests (group "enhance-d").
 * Not a test file.
 */
import {
  PDFDocument,
  PDFArray,
  PDFDict,
  PDFName,
  PDFRawStream,
  PDFStream,
  PDFString,
  StandardFonts,
  cmyk,
  decodePDFRawStream,
  degrees,
  rgb,
  type PDFPage,
} from 'pdf-lib';
import { makePng, makeJpeg } from '../helpers/fixtures';

/** Strongly coloured page: RGB + CMYK vector fills, coloured text, one PNG and one JPEG. */
export async function makeColorPdf(pages = 1): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const png = await doc.embedPng(await makePng(60, 40));
  const jpg = await doc.embedJpg(await makeJpeg(60, 40));
  for (let i = 0; i < pages; i++) {
    const page = doc.addPage([400, 300]);
    page.drawRectangle({ x: 20, y: 200, width: 80, height: 80, color: rgb(1, 0, 0) });
    page.drawRectangle({ x: 120, y: 200, width: 80, height: 80, color: rgb(0, 1, 0) });
    page.drawRectangle({ x: 220, y: 200, width: 80, height: 80, color: rgb(0, 0, 1) });
    page.drawRectangle({ x: 320, y: 200, width: 60, height: 80, color: cmyk(1, 0, 0, 0) });
    page.drawText(`Colour page ${i + 1}`, { x: 20, y: 160, size: 24, font, color: rgb(1, 0.5, 0) });
    page.drawImage(png, { x: 20, y: 40, width: 120, height: 80 });
    page.drawImage(jpg, { x: 160, y: 40, width: 120, height: 80 });
  }
  doc.setTitle('Colour fixture');
  doc.setAuthor('enhance-d audit');
  return doc.save();
}

export async function makeRotatedMixedPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const sizes: Array<[number, number]> = [
    [420, 595],
    [792, 612],
    [300, 500],
    [300, 500],
  ];
  const rot = [0, 0, 90, 270];
  sizes.forEach((s, i) => {
    const p = doc.addPage(s);
    p.drawRectangle({ x: 20, y: s[1] - 140, width: 160, height: 110, color: rgb(1, 0, 0) });
    if (rot[i]) p.setRotation(degrees(rot[i]));
  });
  const off = doc.addPage([595, 842]);
  off.setMediaBox(100, 100, 400, 600);
  off.setCropBox(120, 130, 340, 520);
  off.drawRectangle({ x: 140, y: 500, width: 160, height: 110, color: rgb(0, 0, 1) });
  return doc.save();
}

/** Colour page + /Link annotation + one bookmark. */
export async function makeLinkedColorPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.load(await makeColorPdf(2));
  const ctx = doc.context;
  const link = ctx.obj({
    Type: 'Annot',
    Subtype: 'Link',
    Rect: [20, 150, 180, 190],
    Border: [0, 0, 0],
    A: { Type: 'Action', S: 'URI', URI: PDFString.of('https://example.com/kept') },
  });
  doc.getPage(0).node.set(PDFName.of('Annots'), ctx.obj([ctx.register(link)]));
  const outlinesRef = ctx.nextRef();
  const itemRef = ctx.nextRef();
  ctx.assign(itemRef, ctx.obj({ Title: PDFString.of('Chapter One'), Parent: outlinesRef, Dest: [doc.getPage(1).ref, PDFName.of('Fit')] }));
  ctx.assign(outlinesRef, ctx.obj({ Type: 'Outlines', First: itemRef, Last: itemRef, Count: 1 }));
  doc.catalog.set(PDFName.of('Outlines'), outlinesRef);
  return doc.save();
}

export async function makeEncryptedLookingPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.load(await makeColorPdf());
  const ctx = doc.context;
  ctx.trailerInfo.Encrypt = ctx.register(
    ctx.obj({
      Filter: 'Standard',
      V: 1,
      R: 2,
      O: PDFString.of('0123456789abcdef0123456789abcdef'),
      U: PDFString.of('fedcba9876543210fedcba9876543210'),
      P: -44,
    }),
  );
  return doc.save({ useObjectStreams: false });
}

function streamBytes(s: unknown): Uint8Array {
  if (s instanceof PDFRawStream) return decodePDFRawStream(s).decode();
  if (s instanceof PDFStream) return (s as any).getUnencodedContents?.() ?? s.getContents();
  return new Uint8Array();
}

/** Decoded, concatenated content streams of a page (latin1 string). */
export function pageContent(doc: PDFDocument, index: number): string {
  const page = doc.getPage(index);
  const contents = page.node.Contents();
  const parts: string[] = [];
  if (contents instanceof PDFArray) {
    for (let i = 0; i < contents.size(); i++) parts.push(Buffer.from(streamBytes(doc.context.lookup(contents.get(i)))).toString('latin1'));
  } else if (contents) {
    parts.push(Buffer.from(streamBytes(contents)).toString('latin1'));
  }
  return parts.join('\n');
}

/** Names of the image XObjects on a page together with their colour space + raw byte length. */
export function pageImages(doc: PDFDocument, index: number): Array<{ name: string; colorSpace: string; bytes: number }> {
  const res = doc.getPage(index).node.Resources();
  const xobjs = res?.lookupMaybe(PDFName.of('XObject'), PDFDict);
  const out: Array<{ name: string; colorSpace: string; bytes: number }> = [];
  if (!xobjs) return out;
  for (const [name, ref] of xobjs.entries()) {
    const obj = doc.context.lookup(ref);
    if (!(obj instanceof PDFStream)) continue;
    if (obj.dict.get(PDFName.of('Subtype')) !== PDFName.of('Image')) continue;
    out.push({
      name: name.toString(),
      colorSpace: String(obj.dict.get(PDFName.of('ColorSpace'))),
      bytes: obj.getContents().length,
    });
  }
  return out;
}

/**
 * Blend modes (/BM) of every ExtGState a page can use. Entries are resolved through indirect
 * references: pdf-lib's page.node.newExtGState() stores a REF in the resource dictionary, so a plain
 * `resources.ExtGState.toString()` never shows the /BM name.
 */
export function pageBlendModes(doc: PDFDocument, index: number): string[] {
  const res = doc.getPage(index).node.Resources();
  const gs = res?.lookupMaybe(PDFName.of('ExtGState'), PDFDict);
  const out: string[] = [];
  if (!gs) return out;
  for (const [, value] of gs.entries()) {
    const dict = doc.context.lookup(value);
    if (!(dict instanceof PDFDict)) continue;
    const bm = dict.lookup(PDFName.of('BM'));
    if (bm instanceof PDFArray) {
      for (let i = 0; i < bm.size(); i++) out.push(String(bm.lookup(i)).replace(/^\//, ''));
    } else if (bm) {
      out.push(String(bm).replace(/^\//, ''));
    }
  }
  return out;
}

/**
 * "Did the tool do anything at all to the way this page is painted?"
 * A fingerprint of everything that decides the rendered colours: content streams, ExtGState
 * (blend modes), image colour spaces/sizes. A plain pdf-lib load()+save() keeps it identical.
 */
export function paintFingerprint(doc: PDFDocument, index: number): string {
  const page = doc.getPage(index);
  const res = page.node.Resources();
  const gs = res?.lookupMaybe(PDFName.of('ExtGState'), PDFDict);
  return JSON.stringify({
    content: pageContent(doc, index),
    extGState: gs ? gs.toString() : '',
    images: pageImages(doc, index),
  });
}

export function visibleSize(page: PDFPage): [number, number] {
  const box = page.getCropBox();
  const rot = ((page.getRotation().angle % 360) + 360) % 360;
  return rot === 90 || rot === 270 ? [box.height, box.width] : [box.width, box.height];
}

/**
 * Runs a lib function in Node. If a (future) real implementation needs browser-only APIs
 * (canvas / document / pdf.js worker), returns `null` so the caller can skip: that behaviour is
 * then covered by the browser tests in tests/e2e/<tool>.e2e.test.ts.
 */
export async function runInNode<T>(fn: () => Promise<T>): Promise<T | null> {
  try {
    return await fn();
  } catch (err) {
    const msg = String((err as Error)?.message ?? err);
    if (/document is not defined|window is not defined|canvas|OffscreenCanvas|DOMMatrix|Worker|ImageData|createElement/i.test(msg)) {
      return null;
    }
    throw err;
  }
}
