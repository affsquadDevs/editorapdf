/**
 * Local helpers for the organize-a audit (merge, split, delete-pages, extract-pages).
 * Not a test file (does not match *.test.ts) - imported by the organize-a unit + e2e tests.
 */
import {
  PDFDocument,
  PDFName,
  PDFDict,
  PDFRawStream,
  PDFPageLeaf,
  decodePDFRawStream,
} from 'pdf-lib';
import { makePdfDoc } from '../helpers/fixtures';

/** Hex form pdf-lib uses when it writes WinAnsi text into a content stream. */
export const hexOf = (s: string) => Buffer.from(s, 'latin1').toString('hex').toUpperCase();

/**
 * Forensic view of a PDF: how many /Page objects exist in the file (reachable or not) versus how
 * many the page tree exposes, plus every decodable stream concatenated (to grep for "deleted" text).
 */
export async function forensic(bytes: Uint8Array) {
  const doc = await PDFDocument.load(bytes);
  let pageObjects = 0;
  const streams: string[] = [];
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (obj instanceof PDFPageLeaf) pageObjects++;
    else if (obj instanceof PDFDict && obj.get(PDFName.of('Type')) === PDFName.of('Page')) pageObjects++;
    if (obj instanceof PDFRawStream) {
      try {
        streams.push(Buffer.from(decodePDFRawStream(obj).decode()).toString('latin1'));
      } catch {
        /* ignore undecodable streams */
      }
    }
  }
  return { visiblePages: doc.getPageCount(), pageObjects, streamText: streams.join('\n') };
}

/**
 * 3-page PDF. Page 1 ("Contents") carries an internal link whose destination is page 3.
 * Page 3 carries the text SECRETPAGE. This is what every Word / Google-Docs / Chrome export with a
 * clickable table of contents looks like.
 */
export async function makeInternalLinkPdf(kind: 'dest' | 'goto' = 'dest'): Promise<Uint8Array> {
  const doc = await makePdfDoc({
    pages: 3,
    label: (n) => (n === 1 ? 'Contents' : n === 3 ? 'SECRETPAGE' : `Public${n}`),
  });
  const ctx = doc.context;
  const p1 = doc.getPage(0);
  const p3 = doc.getPage(2);
  const link =
    kind === 'dest'
      ? ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [50, 700, 250, 720], Border: [0, 0, 0], Dest: [p3.ref, 'Fit'] })
      : ctx.obj({
          Type: 'Annot',
          Subtype: 'Link',
          Rect: [50, 700, 250, 720],
          Border: [0, 0, 0],
          A: { Type: 'Action', S: 'GoTo', D: [p3.ref, 'Fit'] },
        });
  p1.node.set(PDFName.of('Annots'), ctx.obj([ctx.register(link)]));
  return doc.save();
}

/** 2-page PDF with one radio group whose two options live on different pages. Page 2 = SECRETPAGE. */
export async function makeCrossPageRadioPdf(): Promise<Uint8Array> {
  const doc = await makePdfDoc({ pages: 2, label: (n) => (n === 2 ? 'SECRETPAGE' : 'Public1') });
  const rg = doc.getForm().createRadioGroup('choice');
  rg.addOptionToPage('a', doc.getPage(0), { x: 50, y: 500, width: 20, height: 20 });
  rg.addOptionToPage('b', doc.getPage(1), { x: 50, y: 500, width: 20, height: 20 });
  return doc.save();
}

/**
 * A structurally valid PDF whose trailer has an /Encrypt entry. pdf-lib (and therefore every tool in
 * this group) treats it exactly like a real password-protected / owner-restricted PDF.
 */
export async function makeEncryptedPdf(): Promise<Uint8Array> {
  const doc = await makePdfDoc({ pages: 3 });
  const bytes = await doc.save({ useObjectStreams: false });
  const text = Buffer.from(bytes).toString('latin1');
  const idx = text.lastIndexOf('trailer');
  if (idx < 0) throw new Error('fixture: no classic trailer found');
  const rootIdx = text.indexOf('/Root', idx);
  const enc =
    '/Encrypt << /Filter /Standard /V 1 /R 2 /Length 40 /P -44 ' +
    '/O <0102030405060708091011121314151617181920212223242526272829303132> ' +
    '/U <0102030405060708091011121314151617181920212223242526272829303132> >> ';
  const patched = text.slice(0, rootIdx) + enc + text.slice(rootIdx);
  return new Uint8Array(Buffer.from(patched, 'latin1'));
}

export const CORRUPT_PDF = new TextEncoder().encode('this is definitely not a pdf file, just some text\n');

/**
 * For the first /Link annotation on `pageIndex`: the 0-based index (in the visible page tree) of the
 * page its destination points to. -1 = the destination is a page object that is NOT part of the
 * document (the link is dead), null = the page has no internal link any more.
 */
export async function internalLinkTarget(bytes: Uint8Array, pageIndex: number): Promise<number | null> {
  const { PDFArray, PDFRef } = await import('pdf-lib');
  const doc = await PDFDocument.load(bytes);
  const pages = doc.getPages();
  const annots = pages[pageIndex].node.lookupMaybe(PDFName.of('Annots'), PDFArray);
  if (!annots) return null;
  for (const a of annots.asArray()) {
    const dict = doc.context.lookup(a, PDFDict);
    if (dict.get(PDFName.of('Subtype')) !== PDFName.of('Link')) continue;
    let dest = dict.lookupMaybe(PDFName.of('Dest'), PDFArray);
    if (!dest) {
      const action = dict.lookupMaybe(PDFName.of('A'), PDFDict);
      dest = action?.lookupMaybe(PDFName.of('D'), PDFArray);
    }
    if (!dest) continue;
    const target = dest.get(0);
    if (!(target instanceof PDFRef)) return -1;
    return pages.findIndex((p) => p.ref === target);
  }
  return null;
}
