/**
 * Adversarial review of app/lib/pdf/pageGeometry.ts.
 *
 * The author's suite covers in-memory pdf-lib pages. This file goes after what the tool-fix
 * agents will actually meet: real page-tree layouts (inherited attributes on nested /Pages
 * nodes, indirect objects, object streams, malformed boxes), the consumer recipes ported as
 * they will be written (crop, hyperlink /Rect, page numbers, editor paths pushed through a
 * `cm`), and degenerate inputs from the UI (drag rectangles with a negative size, NaN
 * rotations). Everything structural is cross-checked against pdf.js itself.
 */
import { describe, it, expect } from 'vitest';
import {
  PDFDocument,
  PDFArray,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  PDFStream,
  PDFString,
  StandardFonts,
  decodePDFRawStream,
  degrees,
  pushGraphicsState,
  popGraphicsState,
  concatTransformationMatrix,
  rgb,
} from 'pdf-lib';
import {
  getPageView,
  getVisibleBox,
  getPageRotation,
  makePageView,
  normalizeViewRect,
  viewToPdfPoint,
  pdfToViewPoint,
  normalizedRectToView,
  viewRectToPdfRect,
  pdfRectToViewRect,
  clampRectToView,
  rotatedExtent,
  placeRectInView,
  placeTextInView,
  placeCenteredTextInView,
  viewToPdfMatrix,
  pdfToViewMatrix,
  viewRectLocalMatrix,
  viewObjectMatrix,
  multiplyMatrices,
  applyMatrix,
  type PageView,
  type Matrix,
  type ViewRect,
  type PdfRect,
} from '@/app/lib/pdf/pageGeometry';
import { makePdfDoc, makePng } from '../helpers/fixtures';

/* ------------------------------------------------------------------------------------------ */
/* helpers                                                                                     */
/* ------------------------------------------------------------------------------------------ */

const N = (name: string) => PDFName.of(name);

async function pdfjs(): Promise<any> {
  const mod: any = await import('pdfjs-dist/legacy/build/pdf.js');
  return mod.getDocument ? mod : mod.default;
}

interface PdfjsPage {
  view: number[];
  rotate: number;
  viewport: any;
  page: any;
}

async function withPdfjs<T>(bytes: Uint8Array, fn: (pages: PdfjsPage[], doc: any) => Promise<T>): Promise<T> {
  const lib = await pdfjs();
  const doc = await lib.getDocument({ data: new Uint8Array(bytes), verbosity: 0, useSystemFonts: true }).promise;
  const pages: PdfjsPage[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    pages.push({ view: page.view, rotate: page.rotate, viewport: page.getViewport({ scale: 1 }), page });
  }
  try {
    return await fn(pages, doc);
  } finally {
    await doc.destroy();
  }
}

const expectPoint = (p: { x: number; y: number }, x: number, y: number, tol = 1e-6) => {
  expect(Math.abs(p.x - x) <= tol, `x ${p.x} != ${x}`).toBe(true);
  expect(Math.abs(p.y - y) <= tol, `y ${p.y} != ${y}`).toBe(true);
};

/** Asserts a pdf-lib page's PageView is exactly what pdf.js computes for the same page. */
function expectViewMatchesPdfjs(view: PageView, pj: PdfjsPage) {
  const [x1, y1, x2, y2] = pj.view;
  expect(view.box.x).toBeCloseTo(x1, 6);
  expect(view.box.y).toBeCloseTo(y1, 6);
  expect(view.box.width).toBeCloseTo(x2 - x1, 6);
  expect(view.box.height).toBeCloseTo(y2 - y1, 6);
  expect(view.rotation).toBe(pj.rotate);
  expect(pj.viewport.rotation).toBe(view.rotation);
  expect(view.viewWidth).toBeCloseTo(pj.viewport.width, 6);
  expect(view.viewHeight).toBeCloseTo(pj.viewport.height, 6);
  expect((pj.viewport.transform as number[]).map((n) => +n.toFixed(6))).toEqual(pdfToViewMatrix(view).map((n) => +n.toFixed(6)));
}

/** Draws a text marker at a view point and returns where pdf.js shows it (view space) + its axes. */
async function markerCheck(doc: PDFDocument, pageIndex: number, at: { x: number; baseline: number }, label = 'Q') {
  const page = doc.getPage(pageIndex);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const view = getPageView(page);
  const t = placeTextInView(view, at);
  page.drawText(label, { x: t.x, y: t.y, size: 12, font, rotate: t.rotate });
  const bytes = await doc.save();
  await withPdfjs(bytes, async (pages) => {
    const pj = pages[pageIndex];
    expectViewMatchesPdfjs(view, pj);
    const items: any[] = (await pj.page.getTextContent()).items;
    const it = items.find((i) => i.str === label);
    expect(it, `marker ${label} visible to pdf.js`).toBeTruthy();
    const [vx, vy] = pj.viewport.convertToViewportPoint(it.transform[4], it.transform[5]);
    expectPoint({ x: vx, y: vy }, at.x, at.baseline, 1);
    const T = pj.viewport.transform as number[];
    const rx = T[0] * it.transform[0] + T[2] * it.transform[1];
    const ry = T[1] * it.transform[0] + T[3] * it.transform[1];
    const len = Math.hypot(rx, ry);
    expectPoint({ x: rx / len, y: ry / len }, 1, 0, 1e-6);
  });
}

/** Last content stream of the page, decoded (what pdf-lib appended). */
async function appendedContent(bytes: Uint8Array, pageIndex: number): Promise<string> {
  const doc = await PDFDocument.load(bytes);
  const page = doc.getPage(pageIndex);
  const contents = page.node.Contents();
  let stream: PDFStream | undefined;
  if (contents instanceof PDFArray) stream = doc.context.lookup(contents.get(contents.size() - 1)) as PDFStream;
  else if (contents instanceof PDFStream) stream = contents;
  if (!stream) return '';
  const raw = stream instanceof PDFRawStream ? decodePDFRawStream(stream).decode() : (stream as any).getContents();
  return Buffer.from(raw).toString('latin1');
}

/** Every path point (`m`, `l`, `re` corners) of a content stream in user space, CTM applied. */
function pathPoints(src: string): Array<{ x: number; y: number }> {
  const tokens = src.match(/\/[^\s<>\[\]()\/]+|[^\s<>\[\]()\/]+/g) ?? [];
  const out: Array<{ x: number; y: number }> = [];
  const stack: Matrix[] = [];
  let ctm: Matrix = [1, 0, 0, 1, 0, 0];
  let operands: string[] = [];
  for (const tok of tokens) {
    if (/^[-+.\d]/.test(tok) || tok.startsWith('/')) {
      operands.push(tok);
      continue;
    }
    const nums = operands.map(Number);
    if (tok === 'q') stack.push(ctm);
    else if (tok === 'Q') ctm = stack.pop() ?? [1, 0, 0, 1, 0, 0];
    else if (tok === 'cm') ctm = multiplyMatrices(nums.slice(-6) as Matrix, ctm);
    else if (tok === 'm' || tok === 'l') out.push(applyMatrix(ctm, { x: nums[nums.length - 2], y: nums[nums.length - 1] }));
    else if (tok === 're') {
      const [x, y, w, h] = nums.slice(-4);
      out.push(applyMatrix(ctm, { x, y }), applyMatrix(ctm, { x: x + w, y: y + h }));
    }
    operands = [];
  }
  return out;
}

/* ------------------------------------------------------------------------------------------ */
/* 1. Real page-tree layouts, cross-checked with pdf.js                                        */
/* ------------------------------------------------------------------------------------------ */

type Build = (doc: PDFDocument) => void;

/** One-page doc, mutated at the object level, saved (optionally through object streams) and reloaded. */
async function structured(build: Build, opts: { pages?: number; objectStreams?: boolean } = {}): Promise<Uint8Array> {
  const doc = await makePdfDoc({ pages: opts.pages ?? 1 });
  build(doc);
  return doc.save({ useObjectStreams: opts.objectStreams ?? true });
}

async function expectAllPagesMatchPdfjs(bytes: Uint8Array): Promise<PageView[]> {
  const doc = await PDFDocument.load(bytes);
  const views = doc.getPages().map((p) => getPageView(p));
  await withPdfjs(bytes, async (pages) => {
    expect(pages.length).toBe(views.length);
    views.forEach((v, i) => expectViewMatchesPdfjs(v, pages[i]));
  });
  return views;
}

describe('getPageView on real page-tree layouts == pdf.js page.view / page.rotate / viewport', () => {
  for (const objectStreams of [true, false]) {
    const tag = objectStreams ? 'object streams' : 'plain xref';

    it(`${tag}: MediaBox, CropBox and Rotate inherited from the root /Pages node`, async () => {
      const bytes = await structured((doc) => {
        const leaf = doc.getPage(0).node;
        leaf.delete(N('MediaBox'));
        const pages = doc.catalog.Pages();
        pages.set(N('MediaBox'), doc.context.obj([100, 100, 695, 942]));
        pages.set(N('CropBox'), doc.context.obj([120, 120, 620, 820]));
        pages.set(N('Rotate'), doc.context.obj(90));
      }, { objectStreams });
      const [view] = await expectAllPagesMatchPdfjs(bytes);
      expect(view).toEqual({ box: { x: 120, y: 120, width: 500, height: 700 }, rotation: 90, viewWidth: 700, viewHeight: 500 });
      await markerCheck(await PDFDocument.load(bytes), 0, { x: 33, baseline: 44 });
    });

    it(`${tag}: nested page tree - intermediate /Pages overrides the root, siblings inherit the root`, async () => {
      const bytes = await structured((doc) => {
        const ctx = doc.context;
        const root = doc.catalog.Pages();
        const rootRef = doc.catalog.get(N('Pages')) as PDFRef;
        const [p0, p1] = doc.getPages();
        p0.node.delete(N('MediaBox'));
        p1.node.delete(N('MediaBox'));
        const midRef = ctx.nextRef();
        ctx.assign(midRef, ctx.obj({
          Type: 'Pages',
          Parent: rootRef,
          Kids: [p0.ref],
          Count: 1,
          Rotate: 90,
          CropBox: [150, 150, 450, 650],
        }));
        p0.node.set(N('Parent'), midRef);
        root.set(N('Kids'), ctx.obj([midRef, p1.ref]));
        root.set(N('MediaBox'), ctx.obj([100, 100, 695, 942]));
        root.set(N('Rotate'), ctx.obj(180));
      }, { pages: 2, objectStreams });
      const [v0, v1] = await expectAllPagesMatchPdfjs(bytes);
      expect(v0).toEqual({ box: { x: 150, y: 150, width: 300, height: 500 }, rotation: 90, viewWidth: 500, viewHeight: 300 });
      expect(v1).toEqual({ box: { x: 100, y: 100, width: 595, height: 842 }, rotation: 180, viewWidth: 595, viewHeight: 842 });
      await markerCheck(await PDFDocument.load(bytes), 0, { x: 20, baseline: 30 });
      await markerCheck(await PDFDocument.load(bytes), 1, { x: 300, baseline: 700 });
    });

    it(`${tag}: a leaf's explicit /Rotate 0 and own MediaBox win over the parent's values`, async () => {
      const bytes = await structured((doc) => {
        const leaf = doc.getPage(0).node;
        leaf.set(N('Rotate'), doc.context.obj(0));
        const pages = doc.catalog.Pages();
        pages.set(N('Rotate'), doc.context.obj(90));
        pages.set(N('MediaBox'), doc.context.obj([0, 0, 100, 100]));
        pages.set(N('CropBox'), doc.context.obj([10, 10, 300, 400])); // inherited: only the CropBox
      }, { objectStreams });
      const [view] = await expectAllPagesMatchPdfjs(bytes);
      expect(view.rotation).toBe(0);
      expect(view.box).toEqual({ x: 10, y: 10, width: 290, height: 390 });
    });

    it(`${tag}: MediaBox / CropBox / Rotate as indirect objects, with indirect numbers inside the arrays`, async () => {
      const bytes = await structured((doc) => {
        const ctx = doc.context;
        const leaf = doc.getPage(0).node;
        const num = (n: number) => ctx.register(PDFNumber.of(n));
        leaf.set(N('MediaBox'), ctx.register(ctx.obj([num(100), 100, num(695), 942])));
        leaf.set(N('CropBox'), ctx.register(ctx.obj([120, num(120), 620, num(820)])));
        leaf.set(N('Rotate'), num(270));
      }, { objectStreams });
      const [view] = await expectAllPagesMatchPdfjs(bytes);
      expect(view).toEqual({ box: { x: 120, y: 120, width: 500, height: 700 }, rotation: 270, viewWidth: 700, viewHeight: 500 });
      await markerCheck(await PDFDocument.load(bytes), 0, { x: 600, baseline: 450 });
    });
  }

  const boxCases: Array<[string, Build, PageView]> = [
    [
      'negative-origin MediaBox (plots, CAD exports)',
      (doc) => doc.getPage(0).setMediaBox(-100, -50, 600, 750),
      { box: { x: -100, y: -50, width: 600, height: 750 }, rotation: 0, viewWidth: 600, viewHeight: 750 },
    ],
    [
      'CropBox partially outside the MediaBox is intersected',
      (doc) => { doc.getPage(0).setMediaBox(0, 0, 500, 500); doc.getPage(0).setCropBox(-100, 300, 400, 400); },
      { box: { x: 0, y: 300, width: 300, height: 200 }, rotation: 0, viewWidth: 300, viewHeight: 200 },
    ],
    [
      'CropBox that only touches the MediaBox edge (zero-area intersection) falls back to the MediaBox',
      (doc) => { doc.getPage(0).setMediaBox(0, 0, 500, 500); doc.getPage(0).setCropBox(500, 0, 100, 500); },
      { box: { x: 0, y: 0, width: 500, height: 500 }, rotation: 0, viewWidth: 500, viewHeight: 500 },
    ],
    [
      'CropBox equal to the MediaBox',
      (doc) => { doc.getPage(0).setMediaBox(50, 50, 300, 400); doc.getPage(0).setCropBox(50, 50, 300, 400); },
      { box: { x: 50, y: 50, width: 300, height: 400 }, rotation: 0, viewWidth: 300, viewHeight: 400 },
    ],
    [
      'reversed CropBox corners inside a reversed MediaBox',
      (doc) => {
        doc.getPage(0).node.set(N('MediaBox'), doc.context.obj([600, 800, 0, 0]));
        doc.getPage(0).node.set(N('CropBox'), doc.context.obj([500, 700, 50, 60]));
      },
      { box: { x: 50, y: 60, width: 450, height: 640 }, rotation: 0, viewWidth: 450, viewHeight: 640 },
    ],
    [
      'malformed CropBox (3 numbers) is ignored',
      (doc) => { doc.getPage(0).setMediaBox(0, 0, 400, 300); doc.getPage(0).node.set(N('CropBox'), doc.context.obj([1, 2, 3])); },
      { box: { x: 0, y: 0, width: 400, height: 300 }, rotation: 0, viewWidth: 400, viewHeight: 300 },
    ],
    [
      'CropBox that is not an array at all is ignored',
      (doc) => { doc.getPage(0).setMediaBox(0, 0, 400, 300); doc.getPage(0).node.set(N('CropBox'), doc.context.obj(5)); },
      { box: { x: 0, y: 0, width: 400, height: 300 }, rotation: 0, viewWidth: 400, viewHeight: 300 },
    ],
    [
      'zero-width MediaBox falls back to Letter',
      (doc) => doc.getPage(0).node.set(N('MediaBox'), doc.context.obj([10, 10, 10, 500])),
      { box: { x: 0, y: 0, width: 612, height: 792 }, rotation: 0, viewWidth: 612, viewHeight: 792 },
    ],
    [
      'MediaBox with a non-numeric entry falls back to Letter',
      (doc) => doc.getPage(0).node.set(N('MediaBox'), doc.context.obj([0, 0, PDFString.of('x'), 500])),
      { box: { x: 0, y: 0, width: 612, height: 792 }, rotation: 0, viewWidth: 612, viewHeight: 792 },
    ],
    [
      '/Rotate 90.0 written as a real',
      (doc) => doc.getPage(0).node.set(N('Rotate'), PDFNumber.of(90.0)),
      { box: { x: 0, y: 0, width: 595.28, height: 841.89 }, rotation: 90, viewWidth: 841.89, viewHeight: 595.28 },
    ],
    [
      '/Rotate -270',
      (doc) => doc.getPage(0).node.set(N('Rotate'), doc.context.obj(-270)),
      { box: { x: 0, y: 0, width: 595.28, height: 841.89 }, rotation: 90, viewWidth: 841.89, viewHeight: 595.28 },
    ],
    [
      '/Rotate 720',
      (doc) => doc.getPage(0).node.set(N('Rotate'), doc.context.obj(720)),
      { box: { x: 0, y: 0, width: 595.28, height: 841.89 }, rotation: 0, viewWidth: 595.28, viewHeight: 841.89 },
    ],
    [
      '/Rotate 45 (not a multiple of 90) counts as 0',
      (doc) => doc.getPage(0).node.set(N('Rotate'), doc.context.obj(45)),
      { box: { x: 0, y: 0, width: 595.28, height: 841.89 }, rotation: 0, viewWidth: 595.28, viewHeight: 841.89 },
    ],
    [
      '/Rotate that is not a number counts as 0',
      (doc) => doc.getPage(0).node.set(N('Rotate'), N('Ninety')),
      { box: { x: 0, y: 0, width: 595.28, height: 841.89 }, rotation: 0, viewWidth: 595.28, viewHeight: 841.89 },
    ],
  ];

  for (const [name, build, expected] of boxCases) {
    it(name, async () => {
      const bytes = await structured(build);
      const [view] = await expectAllPagesMatchPdfjs(bytes);
      expect(view.box.x).toBeCloseTo(expected.box.x, 6);
      expect(view.box.y).toBeCloseTo(expected.box.y, 6);
      expect(view.box.width).toBeCloseTo(expected.box.width, 6);
      expect(view.box.height).toBeCloseTo(expected.box.height, 6);
      expect(view.rotation).toBe(expected.rotation);
      expect(view.viewWidth).toBeCloseTo(expected.viewWidth, 6);
      expect(view.viewHeight).toBeCloseTo(expected.viewHeight, 6);
    });
  }

  it('negative-origin MediaBox + /Rotate 270: marker lands where asked', async () => {
    const bytes = await structured((doc) => {
      doc.getPage(0).setMediaBox(-100, -50, 600, 750);
      doc.getPage(0).setRotation(degrees(270));
    });
    await markerCheck(await PDFDocument.load(bytes), 0, { x: 700, baseline: 580 });
  });

  it('a 120-page document with mixed boxes/rotations: every page matches pdf.js, and quickly', async () => {
    const bytes = await structured((doc) => {
      doc.getPages().forEach((p, i) => {
        if (i % 3 === 1) p.setMediaBox(100 * (i % 5), 50, 400 + i, 500 + i);
        if (i % 4 === 2) p.setCropBox(20, 20, 200, 300);
        p.setRotation(degrees([0, 90, 180, 270, -90, 450][i % 6]));
      });
    }, { pages: 120 });
    const doc = await PDFDocument.load(bytes);
    const t0 = performance.now();
    const views = doc.getPages().map((p) => getPageView(p));
    expect(performance.now() - t0).toBeLessThan(500);
    await withPdfjs(bytes, async (pages) => views.forEach((v, i) => expectViewMatchesPdfjs(v, pages[i])));
    expect(views[1].box.x).toBe(100);
    expect(views[4].rotation).toBe(270);
    expect(views[5].rotation).toBe(90);
  });

  it('getVisibleBox / getPageRotation survive a page whose node throws (no MediaBox anywhere, bogus Rotate ref)', async () => {
    const doc = await makePdfDoc({ pages: 1 });
    const page = doc.getPage(0);
    page.node.delete(N('MediaBox'));
    page.node.set(N('Rotate'), PDFRef.of(999999)); // dangling reference
    expect(getVisibleBox(page)).toEqual({ x: 0, y: 0, width: 612, height: 792 });
    expect(getPageRotation(page)).toBe(0);
    expect(getPageView(page).viewWidth).toBe(612);
  });
});

/* ------------------------------------------------------------------------------------------ */
/* 2. Consumer recipes, ported as the tool agents will write them                              */
/* ------------------------------------------------------------------------------------------ */

type Kind = 'offset' | 'crop';
async function fixtureDoc(kind: Kind, rotation: number): Promise<PDFDocument> {
  const doc = await makePdfDoc({ pages: 1 });
  const page = doc.getPage(0);
  if (kind === 'offset') page.setMediaBox(100, 100, 595, 842);
  if (kind === 'crop') {
    page.setMediaBox(100, 100, 595.28, 841.89);
    page.setCropBox(120, 120, 500, 700);
  }
  if (rotation) page.setRotation(degrees(rotation));
  return doc;
}

describe('consumer: hyperlink /Rect through viewRectToPdfRect is what pdf.js shows (all rotations, offset + crop boxes)', () => {
  for (const kind of ['offset', 'crop'] as Kind[]) {
    for (const rot of [0, 90, 180, 270]) {
      it(`${kind} /Rotate ${rot}`, async () => {
        const doc = await fixtureDoc(kind, rot);
        const page = doc.getPage(0);
        const view = getPageView(page);
        // normalised rect from the preview (top-left + size as fractions)
        const r = normalizedRectToView(view, { x: 0.1, y: 0.2, width: 0.3, height: 0.05 });
        const rect = viewRectToPdfRect(view, r);
        const ctx = doc.context;
        const annot = ctx.obj({
          Type: 'Annot',
          Subtype: 'Link',
          Rect: rect,
          Border: [0, 0, 0],
          A: { Type: 'Action', S: 'URI', URI: PDFString.of('https://example.com') },
        });
        page.node.addAnnot(ctx.register(annot));
        const bytes = await doc.save();
        await withPdfjs(bytes, async ([pj]) => {
          const annots: any[] = await pj.page.getAnnotations();
          const link = annots.find((a) => a.subtype === 'Link');
          expect(link).toBeTruthy();
          const [x1, y1, x2, y2] = pj.viewport.convertToViewportRectangle(link.rect) as number[];
          expect(Math.min(x1, x2)).toBeCloseTo(r.x, 4);
          expect(Math.min(y1, y2)).toBeCloseTo(r.y, 4);
          expect(Math.abs(x2 - x1)).toBeCloseTo(r.width, 4);
          expect(Math.abs(y2 - y1)).toBeCloseTo(r.height, 4);
          // and the inverse gives the preview rect back (hit-testing existing annotations)
          const back = pdfRectToViewRect(view, link.rect as PdfRect);
          expect(back.x).toBeCloseTo(r.x, 4);
          expect(back.y).toBeCloseTo(r.y, 4);
          expect(back.width).toBeCloseTo(r.width, 4);
          expect(back.height).toBeCloseTo(r.height, 4);
        });
      });
    }
  }
});

describe('consumer: crop with visual margins through viewRectToPdfRect + setCropBox', () => {
  for (const rot of [0, 90, 180, 270]) {
    it(`CropBox-inside-offset-MediaBox page, /Rotate ${rot}: the displayed page shrinks by the margins on the right sides`, async () => {
      const margins = { left: 10, top: 20, right: 30, bottom: 40 };
      const doc = await fixtureDoc('crop', rot);
      const page = doc.getPage(0);
      const font = await doc.embedFont(StandardFonts.Helvetica);
      const before = getPageView(page);
      // marker just inside the future top-left corner, drawn BEFORE cropping
      const t = placeTextInView(before, { x: margins.left + 5, baseline: margins.top + 15 });
      page.drawText('K', { x: t.x, y: t.y, size: 12, font, rotate: t.rotate });
      const rect: ViewRect = {
        x: margins.left,
        y: margins.top,
        width: before.viewWidth - margins.left - margins.right,
        height: before.viewHeight - margins.top - margins.bottom,
      };
      const [x1, y1, x2, y2] = viewRectToPdfRect(before, rect);
      page.setCropBox(x1, y1, x2 - x1, y2 - y1);
      const after = getPageView(page);
      expect(after.viewWidth).toBeCloseTo(rect.width, 6);
      expect(after.viewHeight).toBeCloseTo(rect.height, 6);
      const bytes = await doc.save();
      await withPdfjs(bytes, async ([pj]) => {
        expectViewMatchesPdfjs(after, pj);
        const items: any[] = (await pj.page.getTextContent()).items;
        const k = items.find((i) => i.str === 'K');
        expect(k).toBeTruthy();
        const [vx, vy] = pj.viewport.convertToViewportPoint(k.transform[4], k.transform[5]);
        expectPoint({ x: vx, y: vy }, 5, 15, 1);
      });
    });
  }
});

describe('consumer: page numbers / Bates - text origin computed from the DISPLAYED edges', () => {
  for (const rot of [0, 90, 180, 270]) {
    it(`offset MediaBox /Rotate ${rot}: bottom-centre and top-right land on the displayed edges`, async () => {
      const doc = await fixtureDoc('offset', rot);
      const page = doc.getPage(0);
      const font = await doc.embedFont(StandardFonts.Helvetica);
      const view = getPageView(page);
      const size = 12;
      const bc = 'Page 7';
      const tr = 'BATES-0001';
      const bcWidth = font.widthOfTextAtSize(bc, size);
      const trWidth = font.widthOfTextAtSize(tr, size);
      const a = placeTextInView(view, { x: (view.viewWidth - bcWidth) / 2, baseline: view.viewHeight - 30 });
      page.drawText(bc, { x: a.x, y: a.y, size, font, rotate: a.rotate });
      const b = placeTextInView(view, { x: view.viewWidth - 50 - trWidth, baseline: 30 });
      page.drawText(tr, { x: b.x, y: b.y, size, font, rotate: b.rotate });
      const bytes = await doc.save();
      await withPdfjs(bytes, async ([pj]) => {
        const items: any[] = (await pj.page.getTextContent()).items;
        const find = (s: string) => items.find((i) => i.str === s);
        const p = find(bc);
        const q = find(tr);
        expect(p && q).toBeTruthy();
        // pdf.js measures Helvetica with its own substitute metrics (~1.4pt off the AFM width
        // the consumer centres with), so the string width comes from pdf-lib, the origin from pdf.js
        const [px, py] = pj.viewport.convertToViewportPoint(p.transform[4], p.transform[5]);
        expectPoint({ x: px + bcWidth / 2, y: py }, view.viewWidth / 2, view.viewHeight - 30, 1);
        const [qx, qy] = pj.viewport.convertToViewportPoint(q.transform[4], q.transform[5]);
        expectPoint({ x: qx + trWidth, y: qy }, view.viewWidth - 50, 30, 1);
      });
    });
  }
});

describe('consumer: multi-line drawText (maxWidth/lineHeight) with placeTextInView advances DOWN the displayed page', () => {
  for (const rot of [0, 90, 180, 270]) {
    for (const cssRot of [0, 90]) {
      it(`/Rotate ${rot}, extra rotation ${cssRot}`, async () => {
        const doc = await fixtureDoc('offset', rot);
        const page = doc.getPage(0);
        const font = await doc.embedFont(StandardFonts.Helvetica);
        const view = getPageView(page);
        const origin = { x: 200, baseline: 300 };
        const t = placeTextInView(view, { ...origin, rotateDeg: cssRot });
        page.drawText('AAA BBB', { x: t.x, y: t.y, size: 12, font, rotate: t.rotate, maxWidth: 30, lineHeight: 14 });
        const bytes = await doc.save();
        await withPdfjs(bytes, async ([pj]) => {
          const items: any[] = (await pj.page.getTextContent()).items;
          const a = items.find((i) => i.str === 'AAA');
          const b = items.find((i) => i.str === 'BBB');
          expect(a && b, 'two wrapped lines').toBeTruthy();
          const [ax, ay] = pj.viewport.convertToViewportPoint(a.transform[4], a.transform[5]);
          const [bx, by] = pj.viewport.convertToViewportPoint(b.transform[4], b.transform[5]);
          expectPoint({ x: ax, y: ay }, origin.x, origin.baseline, 1);
          // second line: 14pt "down" in the text's own (clockwise-rotated) frame
          const th = (cssRot * Math.PI) / 180;
          expectPoint({ x: bx - ax, y: by - ay }, -14 * Math.sin(th), 14 * Math.cos(th), 1);
        });
      });
    }
  }
});

describe('consumer: editor shapes - paths drawn in view coordinates after one `cm viewToPdfMatrix`', () => {
  for (const rot of [0, 90, 180, 270]) {
    it(`crop fixture /Rotate ${rot}: drawLine / drawRectangle / drawEllipse endpoints map to the view numbers`, async () => {
      const doc = await fixtureDoc('crop', rot);
      const page = doc.getPage(0);
      const view = getPageView(page);
      page.pushOperators(pushGraphicsState(), concatTransformationMatrix(...viewToPdfMatrix(view)));
      page.drawLine({ start: { x: 10, y: 20 }, end: { x: 110, y: 60 }, thickness: 2, color: rgb(1, 0, 0) });
      page.drawRectangle({ x: 200, y: 300, width: 50, height: 25, borderColor: rgb(0, 0, 1), borderWidth: 1 });
      page.pushOperators(popGraphicsState());
      const bytes = await doc.save();
      const pts = pathPoints(await appendedContent(bytes, 0));
      await withPdfjs(bytes, async ([pj]) => {
        const v = pts.map((p) => {
          const [x, y] = pj.viewport.convertToViewportPoint(p.x, p.y);
          return { x, y };
        });
        // line endpoints and the four rectangle corners, all in view numbers; nothing else
        const expected = [[10, 20], [110, 60], [200, 300], [200, 325], [250, 325], [250, 300]];
        const near = (p: { x: number; y: number }, [x, y]: number[]) => Math.abs(p.x - x) < 1e-6 && Math.abs(p.y - y) < 1e-6;
        for (const e of expected) expect(v.some((p) => near(p, e)), `point ${e} drawn`).toBe(true);
        for (const p of v) expect(expected.some((e) => near(p, e)), `stray point ${p.x},${p.y}`).toBe(true);
      });
    });
  }
});

describe('consumer: rotated image via placeRectInView on a 1-page doc copied with copyPages (editor export path)', () => {
  it('keeps position and clockwise angle after copyPages + setRotation', async () => {
    const src = await fixtureDoc('crop', 90);
    const out = await PDFDocument.create();
    const [page] = await out.copyPages(src, [0]);
    out.addPage(page);
    page.setRotation(degrees(90 + 90)); // user pressed rotate once
    const view = getPageView(page);
    expect(view.rotation).toBe(180);
    expect(view.viewWidth).toBe(500);
    const png = await out.embedPng(await makePng(40, 20));
    const rect: ViewRect = { x: 100, y: 200, width: 120, height: 60 };
    const p = placeRectInView(view, rect, 30);
    page.drawImage(png, { x: p.x, y: p.y, width: p.width, height: p.height, rotate: p.rotate });
    const bytes = await out.save();
    const src2 = await appendedContent(bytes, 0);
    // the Do CTM: walk q/Q/cm
    const tokens = src2.match(/\/[^\s<>\[\]()\/]+|[^\s<>\[\]()\/]+/g) ?? [];
    let ctm: Matrix = [1, 0, 0, 1, 0, 0];
    const stack: Matrix[] = [];
    let ops: string[] = [];
    let doCtm: Matrix | null = null;
    for (const tok of tokens) {
      if (/^[-+.\d]/.test(tok) || tok.startsWith('/')) { ops.push(tok); continue; }
      if (tok === 'q') stack.push(ctm);
      else if (tok === 'Q') ctm = stack.pop() ?? [1, 0, 0, 1, 0, 0];
      else if (tok === 'cm') ctm = multiplyMatrices(ops.slice(-6).map(Number) as Matrix, ctm);
      else if (tok === 'Do') doCtm = ctm;
      ops = [];
    }
    expect(doCtm).toBeTruthy();
    await withPdfjs(bytes, async ([pj]) => {
      const toV = (pt: { x: number; y: number }) => {
        const [x, y] = pj.viewport.convertToViewportPoint(pt.x, pt.y);
        return { x, y };
      };
      const bl = toV(applyMatrix(doCtm!, { x: 0, y: 0 }));
      const br = toV(applyMatrix(doCtm!, { x: 1, y: 0 }));
      const tr = toV(applyMatrix(doCtm!, { x: 1, y: 1 }));
      expectPoint({ x: (bl.x + tr.x) / 2, y: (bl.y + tr.y) / 2 }, 160, 230, 1e-6);
      expect((Math.atan2(br.y - bl.y, br.x - bl.x) * 180) / Math.PI).toBeCloseTo(30, 6);
    });
  });
});

/* ------------------------------------------------------------------------------------------ */
/* 3. Degenerate inputs from the UI                                                            */
/* ------------------------------------------------------------------------------------------ */

describe('degenerate inputs', () => {
  const view = makePageView([100, 100, 695, 942], 90);

  it('a drag rectangle with a negative size (dragged up/left) is normalised everywhere', () => {
    const dragged: ViewRect = { x: 250, y: 145, width: -200, height: -75 };
    const normal: ViewRect = { x: 50, y: 70, width: 200, height: 75 };
    expect(normalizeViewRect(dragged)).toEqual(normal);
    expect(placeRectInView(view, dragged)).toEqual(placeRectInView(view, normal));
    expect(placeRectInView(view, dragged, 30)).toEqual(placeRectInView(view, normal, 30));
    expect(clampRectToView(view, dragged, 5)).toEqual(clampRectToView(view, normal, 5));
    expect(viewRectToPdfRect(view, dragged)).toEqual(viewRectToPdfRect(view, normal));
    expect(viewRectLocalMatrix(dragged, 15)).toEqual(viewRectLocalMatrix(normal, 15));
    expect(viewObjectMatrix(view, dragged)).toEqual(viewObjectMatrix(view, normal));
    // a placement never asks pdf-lib for a negative width/height (that would mirror the image)
    const p = placeRectInView(view, dragged);
    expect(p.width).toBeGreaterThan(0);
    expect(p.height).toBeGreaterThan(0);
  });

  it('a non-finite extra rotation (NaN from an empty input) is treated as 0 instead of throwing inside pdf-lib', () => {
    const rect: ViewRect = { x: 50, y: 70, width: 200, height: 75 };
    expect(() => placeRectInView(view, rect, NaN)).not.toThrow();
    expect(placeRectInView(view, rect, NaN)).toEqual(placeRectInView(view, rect, 0));
    expect(placeRectInView(view, rect, undefined)).toEqual(placeRectInView(view, rect, 0));
    expect(placeTextInView(view, { x: 1, baseline: 2, rotateDeg: NaN })).toEqual(placeTextInView(view, { x: 1, baseline: 2 }));
    expect(placeCenteredTextInView(view, { cx: 1, cy: 2, textWidth: 10, size: 12, rotateDeg: Infinity }))
      .toEqual(placeCenteredTextInView(view, { cx: 1, cy: 2, textWidth: 10, size: 12 }));
    expect(viewRectLocalMatrix(rect, NaN)).toEqual(viewRectLocalMatrix(rect, 0));
    expect(rotatedExtent(10, 5, NaN)).toEqual({ width: 10, height: 5 });
    // the Rotation handed to pdf-lib is always a finite number
    expect(Number.isFinite(placeRectInView(view, rect, NaN).rotate.angle)).toBe(true);
  });

  it('full-turn extra rotations place the object exactly like their 0..360 equivalent', () => {
    const rect: ViewRect = { x: 50, y: 70, width: 200, height: 75 };
    const a = placeRectInView(view, rect, 390);
    const b = placeRectInView(view, rect, 30);
    expectPoint(a, b.x, b.y, 1e-9);
    const c = placeRectInView(view, rect, -330);
    expectPoint(c, b.x, b.y, 1e-9);
  });

  it('makePageView tolerates reversed PdfRect corners, negative sizes and an invalid box (-> Letter)', () => {
    expect(makePageView([695, 942, 100, 100], 0).box).toEqual({ x: 100, y: 100, width: 595, height: 842 });
    expect(makePageView({ x: 695, y: 942, width: -595, height: -842 }, 0).box).toEqual({ x: 100, y: 100, width: 595, height: 842 });
    expect(makePageView([0, 0, 0, 10], 0).box).toEqual({ x: 0, y: 0, width: 612, height: 792 });
    expect(makePageView([0, 0, 10, 10], -90).rotation).toBe(270);
    expect(makePageView([0, 0, 10, 10], NaN).rotation).toBe(0);
  });

  it('clampRectToView: exact fit stays, margin larger than the page centres, zero-size rect clamps to the margin', () => {
    const v = makePageView([0, 0, 100, 50], 0);
    expect(clampRectToView(v, { x: 99, y: -4, width: 90, height: 40 }, 5)).toEqual({ x: 5, y: 5, width: 90, height: 40 });
    expect(clampRectToView(v, { x: 0, y: 0, width: 10, height: 10 }, 60)).toEqual({ x: 45, y: 20, width: 10, height: 10 });
    expect(clampRectToView(v, { x: -1, y: 999, width: 0, height: 0 }, 2)).toEqual({ x: 2, y: 48, width: 0, height: 0 });
  });

  it('pdfRectToViewRect accepts reversed corners and a Box with negative size', () => {
    // [170 150 245 350] is view {50,70,200,75} on this page (author's exact-number test), reversed here
    const r = pdfRectToViewRect(view, [245, 350, 170, 150]);
    expect(r.x).toBeCloseTo(50, 9);
    expect(r.y).toBeCloseTo(70, 9);
    expect(r.width).toBeCloseTo(200, 9);
    expect(r.height).toBeCloseTo(75, 9);
    const b = pdfRectToViewRect(view, { x: 245, y: 350, width: -75, height: -200 });
    expect(b).toEqual(r);
  });

  it('point round trips at the page corners and far outside the page stay exact', () => {
    for (const v of [view, makePageView([-100, -50, 600, 750], 270), makePageView([0, 0, 595.28, 841.89], 180)]) {
      for (const [x, y] of [[-1000, -1000], [1e6, -3], [0, 0], [v.viewWidth, v.viewHeight]]) {
        const u = viewToPdfPoint(v, x, y);
        expectPoint(pdfToViewPoint(v, u.x, u.y), x, y, 1e-6);
        expectPoint(applyMatrix(viewToPdfMatrix(v), { x, y }), u.x, u.y, 1e-6);
      }
    }
  });

  it('performance sanity: 200k placements + matrix products stay well under a second', () => {
    const rect: ViewRect = { x: 50, y: 70, width: 200, height: 75 };
    const t0 = performance.now();
    let acc = 0;
    for (let i = 0; i < 200_000; i++) {
      const p = placeRectInView(view, rect, i % 360);
      acc += p.x + viewObjectMatrix(view, rect, i % 90)[4];
    }
    expect(Number.isFinite(acc)).toBe(true);
    expect(performance.now() - t0).toBeLessThan(1000);
  });
});

/* ------------------------------------------------------------------------------------------ */
/* 4. Preview-in-pixels view (QR / barcode previews clamp in canvas px)                        */
/* ------------------------------------------------------------------------------------------ */

describe('pixel-space views', () => {
  it('a canvas-sized view at scale s clamps exactly like the point view (preview == output)', () => {
    const scale = 1.5;
    const page = makePageView([120, 120, 620, 820], 90); // displayed 700 x 500 pt
    const canvas = makePageView({ x: 0, y: 0, width: page.viewWidth * scale, height: page.viewHeight * scale }, 0);
    const rectPx: ViewRect = { x: 1000, y: -20, width: 90, height: 60 };
    const clampedPx = clampRectToView(canvas, rectPx, 6 * scale);
    const rectPt: ViewRect = { x: rectPx.x / scale, y: rectPx.y / scale, width: rectPx.width / scale, height: rectPx.height / scale };
    const clampedPt = clampRectToView(page, rectPt, 6);
    expect(clampedPx.x / scale).toBeCloseTo(clampedPt.x, 9);
    expect(clampedPx.y / scale).toBeCloseTo(clampedPt.y, 9);
    expect(clampedPx.width / scale).toBeCloseTo(clampedPt.width, 9);
  });

  it('a view built from pdf.js page.view + page.rotate equals getPageView of the same pdf-lib page', async () => {
    const doc = await fixtureDoc('crop', 270);
    const bytes = await doc.save();
    const lib = await PDFDocument.load(bytes);
    const fromLib = getPageView(lib.getPage(0));
    await withPdfjs(bytes, async ([pj]) => {
      const fromJs = makePageView(pj.view as PdfRect, pj.rotate);
      expect(fromJs).toEqual(fromLib);
    });
  });
});
