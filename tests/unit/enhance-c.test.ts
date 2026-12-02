/**
 * Regression tests added with the enhance-c fixes (crop, resize, flatten, remove-annotations)
 * for behaviour the audit suites do not cover: option wiring of the libs, link / outline
 * destinations after a resize, appearance placement rules in flatten, group filters and
 * AcroForm cleanup in remove-annotations, and the unit helpers used by the UI.
 */
import { describe, it, expect } from 'vitest';
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  PDFString,
  StandardFonts,
  decodePDFRawStream,
  degrees,
} from 'pdf-lib';
import { cropPages, CropMarginsError } from '@/app/lib/pdf/cropPages';
import { resizePages, ResizeSizeError } from '@/app/lib/pdf/resizePages';
import { flattenPdf } from '@/app/lib/pdf/flattenPdf';
import { removeAnnotations } from '@/app/lib/pdf/removeAnnotations';
import { MM_TO_PT, fromPoints, parseLengthInput, toPoints } from '@/app/lib/pdf/pdfUnits';
import { isPdfToolError } from '@/app/lib/pdf/pdfErrors';
import { makePdf, makePdfDoc, makeFormPdf, makeAnnotatedPdf, toFile, loadPdf, pageTexts, A4, LETTER } from '../helpers/fixtures';

const A3: [number, number] = [841.89, 1190.55];

type Box = { x: number; y: number; width: number; height: number };

function visibleBox(doc: PDFDocument, index: number): Box {
  const page = doc.getPage(index);
  const m = page.getMediaBox();
  const c = page.getCropBox();
  const x0 = Math.max(m.x, Math.min(c.x, c.x + c.width));
  const y0 = Math.max(m.y, Math.min(c.y, c.y + c.height));
  const x1 = Math.min(m.x + m.width, Math.max(c.x, c.x + c.width));
  const y1 = Math.min(m.y + m.height, Math.max(c.y, c.y + c.height));
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

function annotSubtypes(doc: PDFDocument, pageIndex: number): string[] {
  const annots = doc.getPage(pageIndex).node.Annots();
  if (!annots) return [];
  const out: string[] = [];
  for (let i = 0; i < annots.size(); i++) {
    const a = annots.lookupMaybe(i, PDFDict);
    const st = a?.get(PDFName.of('Subtype'));
    out.push(st ? String(st).replace('/', '') : '?');
  }
  return out;
}

/** Numeric entries of an array (non-numbers such as the /XYZ name become NaN). */
function nums(arr: PDFArray): number[] {
  return arr.asArray().map((n) => (n instanceof PDFNumber ? n.asNumber() : NaN));
}

/** Load without pdf-lib's Producer/ModDate stamp, so the source metadata can be asserted. */
async function loadRaw(bytes: Uint8Array): Promise<PDFDocument> {
  return PDFDocument.load(bytes, { updateMetadata: false });
}

/** Decoded text of the page's content streams, in order. */
function pageContent(doc: PDFDocument, index: number): string {
  const page = doc.getPage(index);
  const contents = page.node.Contents();
  const refs: PDFRef[] = [];
  if (contents instanceof PDFArray) for (let i = 0; i < contents.size(); i++) refs.push(contents.get(i) as PDFRef);
  else if (contents instanceof PDFRef) refs.push(contents);
  let out = '';
  for (const ref of refs) {
    const stream = doc.context.lookup(ref);
    if (stream instanceof PDFRawStream) out += Buffer.from(decodePDFRawStream(stream).decode()).toString('latin1') + '\n';
  }
  return out;
}

function allStreamText(doc: PDFDocument): string {
  let out = '';
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (obj instanceof PDFRawStream) {
      try {
        out += Buffer.from(decodePDFRawStream(obj).decode()).toString('latin1') + '\n';
      } catch {
        /* ignore */
      }
    }
  }
  return out;
}

/* ------------------------------------------------------------------------------------------ */

describe('pdfUnits helpers used by the crop / resize inputs', () => {
  it('parses what a number input yields and converts units', () => {
    expect(parseLengthInput('')).toBe(0);
    expect(parseLengthInput(null)).toBe(0);
    expect(parseLengthInput('12.5')).toBe(12.5);
    expect(parseLengthInput('12,5')).toBe(12.5);
    expect(parseLengthInput('abc')).toBeNaN();
    expect(toPoints(25.4, 'mm')).toBeCloseTo(72, 6);
    expect(toPoints(72, 'pt')).toBe(72);
    expect(fromPoints(72, 'mm')).toBeCloseTo(25.4, 6);
    expect(fromPoints(595.28, 'mm')).toBe(210);
  });
});

describe('cropPages - option wiring', () => {
  it('"all" and a blank range crop every page; a strict range rejects pages past the end', async () => {
    const file = toFile(await makePdf({ pages: 2 }), 'a.pdf');
    for (const pageRange of ['all', ' ALL ', '']) {
      const doc = await loadPdf(await cropPages(file, { pageRange, margins: { top: 10 } }));
      expect(visibleBox(doc, 0).height).toBeCloseTo(A4[1] - 10, 1);
      expect(visibleBox(doc, 1).height).toBeCloseTo(A4[1] - 10, 1);
    }
    await expect(cropPages(file, { pageRange: '3', margins: { top: 10 } })).rejects.toThrow(/does not exist/i);
  });

  it('reports the offending page and its size (mm) when the margins swallow it', async () => {
    const file = toFile(await makePdf({ pages: 2, sizes: [A4, [200, 200]] }), 'mixed.pdf');
    let err: unknown;
    try {
      await cropPages(file, { margins: { top: 150 * MM_TO_PT } });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(CropMarginsError);
    const e = err as CropMarginsError;
    expect(e.code).toBe('MARGINS_TOO_LARGE');
    expect(e.pageNumber).toBe(2);
    expect(e.pageWidthMm).toBeCloseTo(70.6, 1);
    expect(e.pageHeightMm).toBeCloseTo(70.6, 1);
    // nothing was written for page 1 either (atomic validation)
  });

  it('an encrypted file is reported with the friendly PdfToolError, not a pdf-lib message', async () => {
    const d = await PDFDocument.load(await makePdf({ pages: 1 }));
    const bytes = await d.save({ useObjectStreams: false });
    const s = Buffer.from(bytes).toString('latin1');
    const dictStart = s.indexOf('<<', s.lastIndexOf('trailer'));
    const out = s.slice(0, dictStart + 2) + ' /Encrypt << /Filter /Standard /V 1 /R 2 /O (a) /U (b) /P -4 >> ' + s.slice(dictStart + 2);
    let err: unknown;
    try {
      await cropPages(toFile(new Uint8Array(Buffer.from(out, 'latin1')), 'enc.pdf'), { margins: { top: 10 } });
    } catch (e) {
      err = e;
    }
    expect(isPdfToolError(err)).toBe(true);
    expect((err as Error).message).toMatch(/password/i);
    expect((err as Error).message).not.toMatch(/ignoreEncryption/);
  });
});

describe('resizePages - orientation and custom sizes', () => {
  it('orientation "portrait" forces a landscape source onto a portrait sheet (and "landscape" the reverse)', async () => {
    const landscape = toFile(await makePdf({ pages: 1, size: [A4[1], A4[0]] }), 'l.pdf');
    const p = visibleBox(await loadPdf(await resizePages(landscape, { pageSize: 'A4', orientation: 'portrait' })), 0);
    expect([Math.round(p.width), Math.round(p.height)]).toEqual([595, 842]);
    const portrait = toFile(await makePdf({ pages: 1 }), 'p.pdf');
    const l = visibleBox(await loadPdf(await resizePages(portrait, { pageSize: 'Letter', orientation: 'landscape' })), 0);
    expect([Math.round(l.width), Math.round(l.height)]).toEqual([792, 612]);
  });

  it('a custom size is used exactly as typed (a landscape custom size is not swapped for a portrait source)', async () => {
    const out = await resizePages(toFile(await makePdf({ pages: 1 }), 'p.pdf'), { pageSize: 'custom', customSize: { width: 500, height: 300 } });
    const vb = visibleBox(await loadPdf(out), 0);
    expect([Math.round(vb.width), Math.round(vb.height)]).toEqual([500, 300]);
  });

  it('rejects custom sizes outside the PDF limits and a missing custom size', async () => {
    const file = toFile(await makePdf({ pages: 1 }), 'p.pdf');
    await expect(resizePages(file, { pageSize: 'custom', customSize: { width: 1, height: 400 } })).rejects.toBeInstanceOf(ResizeSizeError);
    await expect(resizePages(file, { pageSize: 'custom', customSize: { width: 20000, height: 400 } })).rejects.toThrow(/size/i);
    await expect(resizePages(file, { pageSize: 'custom' })).rejects.toThrow(/width and height/i);
  });

  it('keeps /Rotate and the Producer of the source document', async () => {
    const d = await makePdfDoc({ pages: 1, producer: 'Original Producer' });
    d.getPage(0).setRotation(degrees(270));
    const doc = await loadRaw(await resizePages(toFile(await d.save(), 'r.pdf'), { pageSize: 'A5' }));
    expect(doc.getPage(0).getRotation().angle).toBe(270);
    expect(doc.getProducer()).toBe('Original Producer');
  });

  it('scaleContent:false only changes the sheet size (content and annotations untouched)', async () => {
    const d = await makePdfDoc({ pages: 1, size: A3 });
    const ctx = d.context;
    const link = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [50, 100, 250, 140], A: { S: 'URI', URI: PDFString.of('https://x.y') } }));
    d.getPage(0).node.set(PDFName.of('Annots'), ctx.obj([link]));
    const doc = await loadPdf(await resizePages(toFile(await d.save(), 'a3.pdf'), { pageSize: 'A4', scaleContent: false }));
    const vb = visibleBox(doc, 0);
    expect([Math.round(vb.width), Math.round(vb.height)]).toEqual([595, 842]);
    expect(nums(doc.getPage(0).node.Annots()!.lookup(0, PDFDict).lookup(PDFName.of('Rect'), PDFArray))).toEqual([50, 100, 250, 140]);
  });
});

describe('resizePages - internal destinations follow the resized page', () => {
  async function makeLinkedDoc(): Promise<Uint8Array> {
    const d = await makePdfDoc({ pages: 2, size: A3 });
    const ctx = d.context;
    const [p1, p2] = d.getPages();
    // page 1: GoTo link to an /XYZ spot on page 2, plus a named destination used by an outline
    const link = ctx.register(
      ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [50, 50, 150, 70], A: { S: 'GoTo', D: [p2.ref, 'XYZ', 100, 1100, 0] } }),
    );
    const link2 = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [50, 80, 150, 100], Dest: [p2.ref, 'FitH', 900] }));
    p1.node.set(PDFName.of('Annots'), ctx.obj([link, link2]));
    const outlineItem = ctx.register(ctx.obj({ Title: PDFString.of('Chapter'), Dest: [p2.ref, 'FitR', 10, 20, 400, 1000] }));
    const outlines = ctx.register(ctx.obj({ Type: 'Outlines', First: outlineItem, Last: outlineItem, Count: 1 }));
    d.catalog.set(PDFName.of('Outlines'), outlines);
    d.catalog.set(
      PDFName.of('Names'),
      ctx.obj({ Dests: { Names: [PDFString.of('spot'), [p2.ref, 'XYZ', 200, 800, 1.5]] } }),
    );
    d.catalog.set(PDFName.of('Dests'), ctx.obj({ old: { D: [p2.ref, 'FitBH', 500] } }));
    d.catalog.set(PDFName.of('OpenAction'), ctx.obj([p1.ref, 'XYZ', 30, 1150, 1]));
    return d.save();
  }

  it('scales /XYZ, /FitH, /FitR, /FitBH coordinates of links, outlines, name trees and OpenAction', async () => {
    const out = await resizePages(toFile(await makeLinkedDoc(), 'linked.pdf'), { pageSize: 'A4' });
    const doc = await loadPdf(out);
    const s = Math.min(595 / A3[0], 842 / A3[1]);
    const annots = doc.getPage(0).node.Annots()!;
    const goto = annots.lookup(0, PDFDict).lookup(PDFName.of('A'), PDFDict).lookup(PDFName.of('D'), PDFArray);
    expect(nums(goto).slice(2)).toEqual([100 * s, 1100 * s, 0].map((n) => expect.closeTo(n, 3)));
    expect(goto.get(0)).toBe(doc.getPage(1).ref);
    const fitH = annots.lookup(1, PDFDict).lookup(PDFName.of('Dest'), PDFArray);
    expect(nums(fitH)[2]).toBeCloseTo(900 * s, 3);
    const outlines = doc.catalog.lookup(PDFName.of('Outlines'), PDFDict);
    const item = outlines.lookup(PDFName.of('First'), PDFDict);
    expect(nums(item.lookup(PDFName.of('Dest'), PDFArray)).slice(2)).toEqual([10, 20, 400, 1000].map((n) => expect.closeTo(n * s, 3)));
    const names = doc.catalog.lookup(PDFName.of('Names'), PDFDict).lookup(PDFName.of('Dests'), PDFDict).lookup(PDFName.of('Names'), PDFArray);
    expect(nums(names.lookup(1, PDFArray)).slice(2)).toEqual([expect.closeTo(200 * s, 3), expect.closeTo(800 * s, 3), 1.5]);
    const old = doc.catalog.lookup(PDFName.of('Dests'), PDFDict).lookup(PDFName.of('old'), PDFDict).lookup(PDFName.of('D'), PDFArray);
    expect(nums(old)[2]).toBeCloseTo(500 * s, 3);
    const open = doc.catalog.lookup(PDFName.of('OpenAction'), PDFArray);
    expect(nums(open).slice(2)).toEqual([expect.closeTo(30 * s, 3), expect.closeTo(1150 * s, 3), 1]);
  });

  it('destinations into pages outside pageRange are left alone', async () => {
    const out = await resizePages(toFile(await makeLinkedDoc(), 'linked.pdf'), { pageSize: 'A4', pageRange: '1' });
    const doc = await loadPdf(out);
    const goto = doc.getPage(0).node.Annots()!.lookup(0, PDFDict).lookup(PDFName.of('A'), PDFDict).lookup(PDFName.of('D'), PDFArray);
    expect(nums(goto).slice(2)).toEqual([100, 1100, 0]);
  });
});

describe('flattenPdf - appearance placement rules', () => {
  function apStream(doc: PDFDocument, text: string, extra: Record<string, unknown> = {}): PDFRef {
    return doc.context.register(
      doc.context.stream(`BT /F1 12 Tf 2 5 Td (${text}) Tj ET`, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 120, 20], ...extra }),
    );
  }

  it('maps the appearance BBox (with its /Matrix) onto /Rect and does not paint hidden annotations or popups', async () => {
    const doc = await makePdfDoc({ pages: 1 });
    const ctx = doc.context;
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const res = { Font: { F1: font.ref } };
    // 90deg rotated appearance: BBox 120x20 turned by Matrix lands in a 20x120 Rect
    const rotated = apStream(doc, 'ROTATED', { Matrix: [0, 1, -1, 0, 0, 0], Resources: res });
    const hidden = apStream(doc, 'HIDDENTEXT', { Resources: res });
    const popupParent = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Text', Rect: [10, 10, 30, 30], Contents: PDFString.of('note') }));
    const annots = [
      ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Stamp', Rect: [300, 500, 320, 620], F: 4, AP: { N: rotated } })),
      ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Stamp', Rect: [100, 100, 220, 120], F: 2, AP: { N: hidden } })),
      popupParent,
      ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Popup', Rect: [400, 400, 600, 500], Parent: popupParent, Open: true })),
    ];
    doc.getPage(0).node.set(PDFName.of('Annots'), ctx.obj(annots));
    const out = await flattenPdf(toFile(await doc.save(), 'ap.pdf'));
    const res2 = await loadPdf(out);
    expect(annotSubtypes(res2, 0)).toEqual([]);
    const content = pageContent(res2, 0);
    // transformed bbox = [-20,0]..[0,120] -> scale 1, translate (320, 500)
    expect(content).toMatch(/1 0 0 1 320 500 cm/);
    expect(content).toMatch(/\/FlatAnnot-?\d* Do/);
    const text = (await pageTexts(out))[0];
    expect(text).toContain('ROTATED');
    expect(text).not.toContain('HIDDENTEXT');
    // the hidden annotation's stream is gone from the file, not just unlinked
    expect(allStreamText(res2)).not.toContain('HIDDENTEXT');
  });

  it('picks the /AS state of a state dictionary and keeps the other states out of the file', async () => {
    const doc = await makePdfDoc({ pages: 1 });
    const ctx = doc.context;
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const res = { Font: { F1: font.ref } };
    const on = apStream(doc, 'STATE-ON', { Resources: res });
    const off = apStream(doc, 'STATE-OFF', { Resources: res });
    const annot = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Stamp', Rect: [100, 100, 220, 120], F: 4, AS: 'On', AP: { N: { On: on, Off: off } } }));
    doc.getPage(0).node.set(PDFName.of('Annots'), ctx.obj([annot]));
    const out = await flattenPdf(toFile(await doc.save(), 'states.pdf'));
    const text = (await pageTexts(out))[0];
    expect(text).toContain('STATE-ON');
    expect(text).not.toContain('STATE-OFF');
    expect(allStreamText(await loadPdf(out))).not.toContain('STATE-OFF');
  });

  it('legacy forms whose widget appearances rely on /AcroForm /DR keep their font resources', async () => {
    const doc = await makePdfDoc({ pages: 1 });
    const ctx = doc.context;
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const ap = apStream(doc, 'DRFONT'); // no /Resources on purpose
    const widget = ctx.register(
      ctx.obj({ Type: 'Annot', Subtype: 'Widget', FT: 'Tx', T: PDFString.of('legacy'), V: PDFString.of('DRFONT'), Rect: [100, 100, 220, 120], F: 4, AP: { N: ap }, DA: PDFString.of('/F1 12 Tf 0 g') }),
    );
    doc.getPage(0).node.set(PDFName.of('Annots'), ctx.obj([widget]));
    doc.catalog.set(PDFName.of('AcroForm'), ctx.obj({ Fields: [widget], DR: { Font: { F1: font.ref } } }));
    const out = await flattenPdf(toFile(await doc.save(), 'legacy.pdf'));
    const res = await loadPdf(out);
    expect(res.catalog.has(PDFName.of('AcroForm'))).toBe(false);
    expect(annotSubtypes(res, 0)).toEqual([]);
    expect((await pageTexts(out))[0]).toContain('DRFONT');
  });

  it('a plain PDF does not gain an /AcroForm and dangling /Annots entries are dropped', async () => {
    const doc = await makePdfDoc({ pages: 1 });
    doc.getPage(0).node.set(PDFName.of('Annots'), doc.context.obj([PDFRef.of(9999, 0)]));
    const out = await flattenPdf(toFile(await doc.save(), 'plain.pdf'));
    const res = await loadPdf(out);
    expect(res.catalog.has(PDFName.of('AcroForm'))).toBe(false);
    expect(res.getPage(0).node.Annots()).toBeUndefined();
  });

  it('both options off leaves the document interactive', async () => {
    const out = await flattenPdf(toFile(await makeFormPdf(), 'form.pdf'), { flattenForms: false, flattenAnnotations: false });
    expect((await loadPdf(out)).getForm().getFields()).toHaveLength(3);
  });
});

describe('removeAnnotations - groups', () => {
  async function makeMix(): Promise<Uint8Array> {
    const doc = await makePdfDoc({ pages: 1 });
    const ctx = doc.context;
    const mk = (subtype: string, extra: Record<string, unknown> = {}) =>
      ctx.register(ctx.obj({ Type: 'Annot', Subtype: subtype, Rect: [100, 100, 200, 120], Contents: PDFString.of(`SECRET-${subtype}`), ...extra }));
    const note = mk('Text');
    const popup = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Popup', Rect: [300, 300, 500, 400], Parent: note }));
    const reply = mk('Text', { IRT: note, Contents: PDFString.of('SECRET-reply') });
    const fileStream = ctx.register(ctx.stream('SECRET-FILEBYTES', { Type: 'EmbeddedFile' }));
    const attachment = mk('FileAttachment', { FS: { Type: 'Filespec', F: PDFString.of('a.txt'), EF: { F: fileStream } } });
    const refs = [
      note,
      popup,
      reply,
      mk('Highlight'),
      mk('Underline'),
      mk('FreeText'),
      mk('Square'),
      mk('Stamp'),
      mk('Ink'),
      attachment,
      ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [50, 700, 250, 720], A: { S: 'URI', URI: PDFString.of('https://example.com/keep') } })),
    ];
    doc.getPage(0).node.set(PDFName.of('Annots'), ctx.obj(refs));
    return doc.save();
  }

  it('"highlights" removes only the highlight family', async () => {
    const out = await removeAnnotations(toFile(await makeMix(), 'mix.pdf'), { groups: ['highlights'] });
    const left = annotSubtypes(await loadPdf(out), 0);
    expect(left).not.toContain('Highlight');
    expect(left).not.toContain('Underline');
    expect(left).toEqual(expect.arrayContaining(['Text', 'Popup', 'FreeText', 'Square', 'Stamp', 'Ink', 'FileAttachment', 'Link']));
  });

  it('"stickyNotes" takes the note, its popup and its replies, nothing else', async () => {
    const out = await removeAnnotations(toFile(await makeMix(), 'mix.pdf'), { groups: ['stickyNotes'] });
    const doc = await loadPdf(out);
    const left = annotSubtypes(doc, 0);
    expect(left.filter((s) => s === 'Text' || s === 'Popup')).toEqual([]);
    expect(left).toEqual(expect.arrayContaining(['Highlight', 'FreeText', 'Stamp', 'Link']));
    expect(allStreamText(doc)).toContain('SECRET-FILEBYTES'); // attachment untouched
  });

  it('several groups combine; "textComments", "drawings", "stamps", "ink" map to their subtypes', async () => {
    const out = await removeAnnotations(toFile(await makeMix(), 'mix.pdf'), { groups: ['textComments', 'drawings', 'stamps', 'ink'] });
    const left = annotSubtypes(await loadPdf(out), 0);
    expect(left).toEqual(expect.arrayContaining(['Text', 'Popup', 'Highlight', 'Underline', 'FileAttachment', 'Link']));
    for (const gone of ['FreeText', 'Square', 'Stamp', 'Ink']) expect(left).not.toContain(gone);
  });

  it('"all" also deletes attached files but keeps links; "links" removes hyperlinks', async () => {
    const all = await loadPdf(await removeAnnotations(toFile(await makeMix(), 'mix.pdf'), { groups: ['all'] }));
    expect(annotSubtypes(all, 0)).toEqual(['Link']);
    expect(allStreamText(all)).not.toContain('SECRET-FILEBYTES');
    const links = await loadPdf(await removeAnnotations(toFile(await makeMix(), 'mix.pdf'), { groups: ['links'] }));
    expect(annotSubtypes(links, 0)).not.toContain('Link');
    expect(annotSubtypes(links, 0)).toContain('Highlight');
  });

  it('"formFields" removes the widgets and the whole AcroForm, leaving other annotations', async () => {
    const out = await removeAnnotations(toFile(await makeFormPdf(), 'form.pdf'), { groups: ['formFields'] });
    const doc = await loadPdf(out);
    expect(doc.catalog.has(PDFName.of('AcroForm'))).toBe(false);
    expect(annotSubtypes(doc, 0)).toEqual([]);
    const annotated = await loadPdf(await removeAnnotations(toFile(await makeAnnotatedPdf(), 'a.pdf'), { groups: ['formFields'] }));
    expect(annotSubtypes(annotated, 0)).toEqual(['Link', 'Text', 'Highlight']);
  });

  it('keeps the Producer and handles direct (non-ref) annotation dicts', async () => {
    const doc = await makePdfDoc({ pages: 1, producer: 'Keep Me' });
    const ctx = doc.context;
    doc.getPage(0).node.set(
      PDFName.of('Annots'),
      ctx.obj([ctx.obj({ Type: 'Annot', Subtype: 'Text', Rect: [1, 1, 2, 2], Contents: PDFString.of('SECRET-direct') })]),
    );
    const res = await loadRaw(await removeAnnotations(toFile(await doc.save(), 'd.pdf')));
    expect(res.getPage(0).node.Annots()).toBeUndefined();
    expect(res.getProducer()).toBe('Keep Me');
    expect(Buffer.from(await res.save({ useObjectStreams: false })).toString('latin1')).not.toContain('SECRET-direct');
  });

  it('LETTER-sized and A4 pages are untouched geometrically', async () => {
    const out = await removeAnnotations(toFile(await makePdf({ pages: 2, sizes: [A4, LETTER] }), 'p.pdf'));
    const doc = await loadPdf(out);
    expect(visibleBox(doc, 1).width).toBe(LETTER[0]);
  });
});
