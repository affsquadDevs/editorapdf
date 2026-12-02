import { describe, it, expect } from 'vitest';
import {
  PDFDocument,
  PDFPage,
  PDFArray,
  PDFRawStream,
  PDFStream,
  PDFName,
  StandardFonts,
  degrees,
  decodePDFRawStream,
  pushGraphicsState,
  popGraphicsState,
  concatTransformationMatrix,
  rgb,
} from 'pdf-lib';
import {
  getPageView,
  makePageView,
  normalizeRotation,
  normalizeBox,
  getVisibleBox,
  viewToPdfPoint,
  pdfToViewPoint,
  normalizedToView,
  viewToNormalized,
  normalizedToPdfPoint,
  pdfToNormalizedPoint,
  normalizedRectToView,
  viewRectToNormalized,
  viewRectToPdfRect,
  pdfRectToViewRect,
  clampRectToView,
  rotatedExtent,
  placeRectInView,
  placeNormalizedRectInView,
  placeTextInView,
  placeCenteredTextInView,
  viewToPdfMatrix,
  pdfToViewMatrix,
  viewRectLocalMatrix,
  viewObjectMatrix,
  multiplyMatrices,
  applyMatrix,
  type PageView,
  type PageRotation,
  type Matrix,
  type ViewRect,
} from '@/app/lib/pdf/pageGeometry';
import { makePdf, makePng } from '../helpers/fixtures';

const ROTATIONS: PageRotation[] = [0, 90, 180, 270];

/* ------------------------------------------------------------------------------------------ */
/* Fixtures: plain A4, offset MediaBox, CropBox inside an offset MediaBox                       */
/* ------------------------------------------------------------------------------------------ */

type BoxKind = 'a4' | 'offset' | 'crop';
const BOX_KINDS: BoxKind[] = ['a4', 'offset', 'crop'];

const EXPECTED_BOX: Record<BoxKind, { x: number; y: number; width: number; height: number }> = {
  a4: { x: 0, y: 0, width: 595.28, height: 841.89 },
  offset: { x: 100, y: 100, width: 595, height: 842 },
  crop: { x: 120, y: 120, width: 500, height: 700 },
};

async function fixture(kind: BoxKind, rotation: number): Promise<PDFDocument> {
  const doc = await PDFDocument.load(await makePdf({ pages: 1 }));
  const page = doc.getPage(0);
  if (kind === 'offset') page.setMediaBox(100, 100, 595, 842);
  if (kind === 'crop') {
    page.setMediaBox(100, 100, 595.28, 841.89);
    page.setCropBox(120, 120, 500, 700);
  }
  if (rotation) page.setRotation(degrees(rotation));
  return doc;
}

function viewOf(kind: BoxKind, rotation: number): PageView {
  return makePageView(EXPECTED_BOX[kind], rotation);
}

const close = (a: number, b: number, tol = 1e-6) => Math.abs(a - b) <= tol;
const expectPoint = (p: { x: number; y: number }, x: number, y: number, tol = 1e-6) => {
  expect(close(p.x, x, tol), `x ${p.x} != ${x}`).toBe(true);
  expect(close(p.y, y, tol), `y ${p.y} != ${y}`).toBe(true);
};

/* ------------------------------------------------------------------------------------------ */
/* getPageView                                                                                 */
/* ------------------------------------------------------------------------------------------ */

describe('getPageView', () => {
  for (const kind of BOX_KINDS) {
    for (const rot of ROTATIONS) {
      it(`${kind} /Rotate ${rot}: box, rotation and displayed size`, async () => {
        const doc = await fixture(kind, rot);
        const view = getPageView(doc.getPage(0));
        const box = EXPECTED_BOX[kind];
        expect(view.box.x).toBeCloseTo(box.x, 6);
        expect(view.box.y).toBeCloseTo(box.y, 6);
        expect(view.box.width).toBeCloseTo(box.width, 6);
        expect(view.box.height).toBeCloseTo(box.height, 6);
        expect(view.rotation).toBe(rot);
        const swap = rot === 90 || rot === 270;
        expect(view.viewWidth).toBeCloseTo(swap ? box.height : box.width, 6);
        expect(view.viewHeight).toBeCloseTo(swap ? box.width : box.height, 6);
      });
    }
  }

  it('normalises /Rotate like pdf.js: negative, >= 360 and non-multiples of 90', () => {
    expect(normalizeRotation(-90)).toBe(270);
    expect(normalizeRotation(450)).toBe(90);
    expect(normalizeRotation(360)).toBe(0);
    expect(normalizeRotation(-180)).toBe(180);
    expect(normalizeRotation(45)).toBe(0);
    expect(normalizeRotation(NaN)).toBe(0);
  });

  it('reads inherited /Rotate and a /Rotate of -90 from a real page', async () => {
    const doc = await fixture('a4', 0);
    const page = doc.getPage(0);
    page.setRotation(degrees(-90));
    expect(getPageView(page).rotation).toBe(270);
    page.setRotation(degrees(450));
    expect(getPageView(page).rotation).toBe(90);
    // inherited: move /Rotate to the Pages node
    page.node.delete(PDFName.of('Rotate'));
    doc.catalog.Pages().set(PDFName.of('Rotate'), doc.context.obj(180));
    expect(getPageView(page).rotation).toBe(180);
  });

  it('CropBox larger than the MediaBox is clamped to the MediaBox (pdf.js intersect)', async () => {
    const doc = await fixture('a4', 0);
    const page = doc.getPage(0);
    page.setCropBox(-50, -50, 1000, 1000);
    expect(getVisibleBox(page)).toEqual({ x: 0, y: 0, width: 595.28, height: 841.89 });
  });

  it('CropBox outside the MediaBox falls back to the MediaBox', async () => {
    const doc = await fixture('offset', 0);
    const page = doc.getPage(0);
    page.setCropBox(2000, 2000, 10, 10);
    expect(getVisibleBox(page)).toEqual({ x: 100, y: 100, width: 595, height: 842 });
  });

  it('reversed box corners are normalised', async () => {
    const doc = await fixture('a4', 0);
    const page = doc.getPage(0);
    page.node.set(PDFName.of('MediaBox'), doc.context.obj([600, 800, 0, 0]));
    page.node.set(PDFName.of('CropBox'), doc.context.obj([500, 700, 50, 60]));
    expect(getVisibleBox(page)).toEqual({ x: 50, y: 60, width: 450, height: 640 });
    expect(normalizeBox({ x: 10, y: 10, width: -5, height: -5 })).toEqual({ x: 5, y: 5, width: 5, height: 5 });
    expect(normalizeBox([0, 0, 0, 10])).toBeNull();
  });

  it('a missing or malformed MediaBox falls back to US Letter like pdf.js', async () => {
    const doc = await fixture('a4', 0);
    const page = doc.getPage(0);
    page.node.delete(PDFName.of('MediaBox'));
    expect(getVisibleBox(page)).toEqual({ x: 0, y: 0, width: 612, height: 792 });
    page.node.set(PDFName.of('MediaBox'), doc.context.obj([0, 0, 100]));
    expect(getVisibleBox(page)).toEqual({ x: 0, y: 0, width: 612, height: 792 });
  });
});

/* ------------------------------------------------------------------------------------------ */
/* Points: exact corners for every rotation x box                                              */
/* ------------------------------------------------------------------------------------------ */

describe('viewToPdfPoint / pdfToViewPoint', () => {
  // displayed corners -> user space corners of the box; (x1,y1) bottom-left, (x2,y2) top-right
  const cornerTable = (b: { x: number; y: number; width: number; height: number }) => {
    const x1 = b.x, y1 = b.y, x2 = b.x + b.width, y2 = b.y + b.height;
    return {
      0: { tl: [x1, y2], tr: [x2, y2], bl: [x1, y1], br: [x2, y1] },
      90: { tl: [x1, y1], tr: [x1, y2], bl: [x2, y1], br: [x2, y2] },
      180: { tl: [x2, y1], tr: [x1, y1], bl: [x2, y2], br: [x1, y2] },
      270: { tl: [x2, y2], tr: [x2, y1], bl: [x1, y2], br: [x1, y1] },
    } as const;
  };

  for (const kind of BOX_KINDS) {
    for (const rot of ROTATIONS) {
      it(`${kind} /Rotate ${rot}: the four displayed corners map to the right box corners`, () => {
        const view = viewOf(kind, rot);
        const t = cornerTable(EXPECTED_BOX[kind])[rot];
        const W = view.viewWidth, H = view.viewHeight;
        expectPoint(viewToPdfPoint(view, 0, 0), t.tl[0], t.tl[1]);
        expectPoint(viewToPdfPoint(view, W, 0), t.tr[0], t.tr[1]);
        expectPoint(viewToPdfPoint(view, 0, H), t.bl[0], t.bl[1]);
        expectPoint(viewToPdfPoint(view, W, H), t.br[0], t.br[1]);
        expectPoint(pdfToViewPoint(view, t.tl[0], t.tl[1]), 0, 0);
        expectPoint(pdfToViewPoint(view, t.tr[0], t.tr[1]), W, 0);
        expectPoint(pdfToViewPoint(view, t.bl[0], t.bl[1]), 0, H);
        expectPoint(pdfToViewPoint(view, t.br[0], t.br[1]), W, H);
      });

      it(`${kind} /Rotate ${rot}: round trip and normalized helpers`, () => {
        const view = viewOf(kind, rot);
        for (const [vx, vy] of [[0, 0], [37.5, 11], [view.viewWidth / 3, view.viewHeight * 0.8], [view.viewWidth, view.viewHeight]]) {
          const u = viewToPdfPoint(view, vx, vy);
          expectPoint(pdfToViewPoint(view, u.x, u.y), vx, vy, 1e-9);
        }
        expectPoint(normalizedToView(view, 0.25, 0.5), view.viewWidth / 4, view.viewHeight / 2);
        expectPoint(viewToNormalized(view, view.viewWidth / 4, view.viewHeight / 2), 0.25, 0.5);
        const p = normalizedToPdfPoint(view, 0.25, 0.5);
        const q = viewToPdfPoint(view, view.viewWidth / 4, view.viewHeight / 2);
        expectPoint(p, q.x, q.y);
        expectPoint(pdfToNormalizedPoint(view, p.x, p.y), 0.25, 0.5, 1e-9);
      });
    }
  }

  it('exact numbers: offset MediaBox [100 100 695 942], /Rotate 90, view point (10, 20)', () => {
    const view = viewOf('offset', 90);
    expect(view.viewWidth).toBe(842);
    expect(view.viewHeight).toBe(595);
    expectPoint(viewToPdfPoint(view, 10, 20), 120, 110);
    expectPoint(viewToPdfPoint(view, 0, 0), 100, 100);
  });

  it('exact numbers: CropBox [120 120 620 820], /Rotate 270 and 180', () => {
    expectPoint(viewToPdfPoint(viewOf('crop', 270), 10, 20), 600, 810);
    expectPoint(viewToPdfPoint(viewOf('crop', 180), 10, 20), 610, 140);
    expectPoint(viewToPdfPoint(viewOf('crop', 0), 10, 20), 130, 800);
  });
});

/* ------------------------------------------------------------------------------------------ */
/* Rectangles                                                                                  */
/* ------------------------------------------------------------------------------------------ */

describe('viewRectToPdfRect / pdfRectToViewRect', () => {
  const rect: ViewRect = { x: 50, y: 70, width: 200, height: 75 };

  it('exact numbers for the offset MediaBox fixture in all four rotations', () => {
    expect(viewRectToPdfRect(viewOf('offset', 0), rect)).toEqual([150, 797, 350, 872]);
    expect(viewRectToPdfRect(viewOf('offset', 90), rect)).toEqual([170, 150, 245, 350]);
    expect(viewRectToPdfRect(viewOf('offset', 180), rect)).toEqual([445, 170, 645, 245]);
    expect(viewRectToPdfRect(viewOf('offset', 270), rect)).toEqual([550, 692, 625, 892]);
  });

  for (const kind of BOX_KINDS) {
    for (const rot of ROTATIONS) {
      it(`${kind} /Rotate ${rot}: rect round trip, normalized rects and clamping`, () => {
        const view = viewOf(kind, rot);
        const back = pdfRectToViewRect(view, viewRectToPdfRect(view, rect));
        expect(back.x).toBeCloseTo(rect.x, 9);
        expect(back.y).toBeCloseTo(rect.y, 9);
        expect(back.width).toBeCloseTo(rect.width, 9);
        expect(back.height).toBeCloseTo(rect.height, 9);
        // Box form of the same rectangle
        const [x1, y1, x2, y2] = viewRectToPdfRect(view, rect);
        const fromBox = pdfRectToViewRect(view, { x: x1, y: y1, width: x2 - x1, height: y2 - y1 });
        expect(fromBox.x).toBeCloseTo(rect.x, 9);
        expect(fromBox.height).toBeCloseTo(rect.height, 9);
        // the whole displayed page maps onto the whole box
        const full = viewRectToPdfRect(view, { x: 0, y: 0, width: view.viewWidth, height: view.viewHeight });
        const b = view.box;
        expect(full.map((n) => +n.toFixed(6))).toEqual([b.x, b.y, b.x + b.width, b.y + b.height].map((n) => +n.toFixed(6)));
        const n = viewRectToNormalized(view, rect);
        const v = normalizedRectToView(view, n);
        expect(v.x).toBeCloseTo(rect.x, 9);
        expect(v.width).toBeCloseTo(rect.width, 9);
        const clamped = clampRectToView(view, { x: -20, y: view.viewHeight - 10, width: 100, height: 40 }, 5);
        expect(clamped).toEqual({ x: 5, y: view.viewHeight - 45, width: 100, height: 40 });
      });
    }
  }

  it('clampRectToView centres a rect that is larger than the page', () => {
    const view = viewOf('crop', 0);
    expect(clampRectToView(view, { x: 10, y: 10, width: 600, height: 20 })).toEqual({ x: -50, y: 10, width: 600, height: 20 });
  });

  it('rotatedExtent gives the bounding box of a turned rectangle', () => {
    expect(rotatedExtent(100, 50, 0)).toEqual({ width: 100, height: 50 });
    const r90 = rotatedExtent(100, 50, 90);
    expect(r90.width).toBeCloseTo(50, 9);
    expect(r90.height).toBeCloseTo(100, 9);
    const r45 = rotatedExtent(100, 50, -45);
    expect(r45.width).toBeCloseTo((150 * Math.SQRT2) / 2, 9);
    expect(r45.height).toBeCloseTo((150 * Math.SQRT2) / 2, 9);
  });
});

/* ------------------------------------------------------------------------------------------ */
/* placeRectInView                                                                             */
/* ------------------------------------------------------------------------------------------ */

/** Corners of the object pdf-lib would draw: origin (x,y), then along `right` by w and `up` by h. */
function placedCorners(p: { x: number; y: number; width: number; height: number; angle: number }) {
  const t = (p.angle * Math.PI) / 180;
  const right = { x: Math.cos(t), y: Math.sin(t) };
  const up = { x: -Math.sin(t), y: Math.cos(t) };
  const at = (u: number, v: number) => ({ x: p.x + right.x * u + up.x * v, y: p.y + right.y * u + up.y * v });
  return { bl: at(0, 0), br: at(p.width, 0), tl: at(0, p.height), tr: at(p.width, p.height), right, up };
}

describe('placeRectInView', () => {
  const rect: ViewRect = { x: 50, y: 70, width: 200, height: 75 };

  it('exact numbers: offset MediaBox fixture, all four rotations', () => {
    const r0 = placeRectInView(viewOf('offset', 0), rect);
    expect([r0.x, r0.y, r0.width, r0.height, r0.angle]).toEqual([150, 797, 200, 75, 0]);
    const r90 = placeRectInView(viewOf('offset', 90), rect);
    expect([r90.x, r90.y, r90.width, r90.height, r90.angle].map((n) => +n.toFixed(9))).toEqual([245, 150, 200, 75, 90]);
    const r180 = placeRectInView(viewOf('offset', 180), rect);
    expect([r180.x, r180.y, r180.width, r180.height, r180.angle].map((n) => +n.toFixed(9))).toEqual([645, 245, 200, 75, 180]);
    const r270 = placeRectInView(viewOf('offset', 270), rect);
    expect([r270.x, r270.y, r270.width, r270.height, r270.angle].map((n) => +n.toFixed(9))).toEqual([550, 892, 200, 75, 270]);
    expect(r90.rotate).toEqual(degrees(90));
  });

  for (const kind of BOX_KINDS) {
    for (const rot of ROTATIONS) {
      it(`${kind} /Rotate ${rot}: the drawn object covers the view rect and is upright on screen`, () => {
        const view = viewOf(kind, rot);
        const p = placeRectInView(view, rect);
        const c = placedCorners(p);
        // the object's bottom-left corner is the displayed bottom-left of the rect, etc.
        expectPoint(pdfToViewPoint(view, c.bl.x, c.bl.y), rect.x, rect.y + rect.height, 1e-9);
        expectPoint(pdfToViewPoint(view, c.br.x, c.br.y), rect.x + rect.width, rect.y + rect.height, 1e-9);
        expectPoint(pdfToViewPoint(view, c.tl.x, c.tl.y), rect.x, rect.y, 1e-9);
        expectPoint(pdfToViewPoint(view, c.tr.x, c.tr.y), rect.x + rect.width, rect.y, 1e-9);
        expectPoint(pdfToViewPoint(view, p.center.x, p.center.y), rect.x + rect.width / 2, rect.y + rect.height / 2, 1e-9);
        // "right" of the object points to the displayed right, "up" to the displayed top
        const o = pdfToViewPoint(view, p.x, p.y);
        const r = pdfToViewPoint(view, p.x + c.right.x, p.y + c.right.y);
        const u = pdfToViewPoint(view, p.x + c.up.x, p.y + c.up.y);
        expectPoint({ x: r.x - o.x, y: r.y - o.y }, 1, 0, 1e-9);
        expectPoint({ x: u.x - o.x, y: u.y - o.y }, 0, -1, 1e-9);
      });

      it(`${kind} /Rotate ${rot}: extra clockwise rotation keeps the centre and turns clockwise on screen`, () => {
        const view = viewOf(kind, rot);
        for (const deg of [-45, 30, 90, 180]) {
          const p = placeRectInView(view, rect, deg);
          expectPoint(pdfToViewPoint(view, p.center.x, p.center.y), rect.x + rect.width / 2, rect.y + rect.height / 2, 1e-9);
          expect(p.angle).toBe(rot - deg);
          const c = placedCorners(p);
          const o = pdfToViewPoint(view, p.x, p.y);
          const r = pdfToViewPoint(view, p.x + c.right.x, p.y + c.right.y);
          const t = (deg * Math.PI) / 180;
          // clockwise on screen: (cos, sin) in a y-down frame
          expectPoint({ x: r.x - o.x, y: r.y - o.y }, Math.cos(t), Math.sin(t), 1e-9);
          // centre = midpoint of the diagonal
          expectPoint({ x: (c.bl.x + c.tr.x) / 2, y: (c.bl.y + c.tr.y) / 2 }, p.center.x, p.center.y, 1e-9);
        }
      });
    }
  }

  it('placeNormalizedRectInView equals placeRectInView on the scaled rect', () => {
    const view = viewOf('crop', 90);
    const a = placeNormalizedRectInView(view, { x: 0.1, y: 0.2, width: 0.3, height: 0.1 }, 15);
    const b = placeRectInView(view, { x: 70, y: 100, width: 210, height: 50 }, 15);
    expect(a).toEqual(b);
  });
});

/* ------------------------------------------------------------------------------------------ */
/* Text placement                                                                              */
/* ------------------------------------------------------------------------------------------ */

describe('placeTextInView / placeCenteredTextInView', () => {
  for (const kind of BOX_KINDS) {
    for (const rot of ROTATIONS) {
      it(`${kind} /Rotate ${rot}: baseline origin lands on the view point, text runs to the displayed right`, () => {
        const view = viewOf(kind, rot);
        const t = placeTextInView(view, { x: 100, baseline: 150 });
        expectPoint(pdfToViewPoint(view, t.x, t.y), 100, 150, 1e-9);
        expect(t.angle).toBe(rot);
        expect(t.rotate).toEqual(degrees(rot));
        // the centred variant puts the baseline origin textWidth/2 left and 0.35em below the centre
        const c = placeCenteredTextInView(view, { cx: 200, cy: 300, textWidth: 80, size: 20 });
        expectPoint(pdfToViewPoint(view, c.x, c.y), 160, 307, 1e-9);
        const c2 = placeCenteredTextInView(view, { cx: 200, cy: 300, textWidth: 80, size: 20, baselineOffset: 5 });
        expectPoint(pdfToViewPoint(view, c2.x, c2.y), 160, 305, 1e-9);
      });

      it(`${kind} /Rotate ${rot}: rotation about a pivot moves the origin clockwise on screen`, () => {
        const view = viewOf(kind, rot);
        const t = placeTextInView(view, { x: 100, baseline: 150, rotateDeg: 90, pivot: { x: 100, y: 100 } });
        // (100,150) is 50 below the pivot; turned 90deg clockwise on screen it is 50 to the LEFT
        expectPoint(pdfToViewPoint(view, t.x, t.y), 50, 100, 1e-9);
        expect(t.angle).toBe(rot - 90);
        const c = placeCenteredTextInView(view, { cx: 200, cy: 300, textWidth: 80, size: 20, rotateDeg: -45 });
        // the origin stays at distance hypot(40, 7) from the centre
        const o = pdfToViewPoint(view, c.x, c.y);
        expect(Math.hypot(o.x - 200, o.y - 300)).toBeCloseTo(Math.hypot(40, 7), 9);
        // -45 (counter-clockwise on screen): the origin ends up left and below the centre
        const expected = { x: 200 + (-40 * Math.cos(-Math.PI / 4) - 7 * Math.sin(-Math.PI / 4)), y: 300 + (-40 * Math.sin(-Math.PI / 4) + 7 * Math.cos(-Math.PI / 4)) };
        expectPoint(o, expected.x, expected.y, 1e-9);
      });
    }
  }
});

/* ------------------------------------------------------------------------------------------ */
/* Matrices                                                                                    */
/* ------------------------------------------------------------------------------------------ */

describe('matrices', () => {
  const rect: ViewRect = { x: 50, y: 70, width: 200, height: 75 };

  it('viewToPdfMatrix: exact numbers for the offset MediaBox fixture', () => {
    expect(viewToPdfMatrix(viewOf('offset', 0))).toEqual([1, 0, 0, -1, 100, 942]);
    expect(viewToPdfMatrix(viewOf('offset', 90))).toEqual([0, 1, 1, 0, 100, 100]);
    expect(viewToPdfMatrix(viewOf('offset', 180))).toEqual([-1, 0, 0, 1, 695, 100]);
    expect(viewToPdfMatrix(viewOf('offset', 270))).toEqual([0, -1, -1, 0, 695, 942]);
  });

  for (const kind of BOX_KINDS) {
    for (const rot of ROTATIONS) {
      it(`${kind} /Rotate ${rot}: matrices agree with the point helpers and invert each other`, () => {
        const view = viewOf(kind, rot);
        const m = viewToPdfMatrix(view);
        const inv = pdfToViewMatrix(view);
        const identity = multiplyMatrices(m, inv).map((n) => +n.toFixed(9));
        expect(identity).toEqual([1, 0, 0, 1, 0, 0]);
        for (const [vx, vy] of [[0, 0], [33, 44], [view.viewWidth, view.viewHeight]]) {
          const a = applyMatrix(m, { x: vx, y: vy });
          const b = viewToPdfPoint(view, vx, vy);
          expectPoint(a, b.x, b.y, 1e-9);
          const back = applyMatrix(inv, a);
          expectPoint(back, vx, vy, 1e-9);
        }
        // viewObjectMatrix: local (0,0) is the placement origin, local centre is the centre, upright
        for (const deg of [0, -45, 120]) {
          const om = viewObjectMatrix(view, rect, deg);
          const p = placeRectInView(view, rect, deg);
          expectPoint(applyMatrix(om, { x: 0, y: 0 }), p.x, p.y, 1e-9);
          expectPoint(applyMatrix(om, { x: rect.width / 2, y: rect.height / 2 }), p.center.x, p.center.y, 1e-9);
          const c = placedCorners(p);
          expectPoint(applyMatrix(om, { x: rect.width, y: rect.height }), c.tr.x, c.tr.y, 1e-9);
          // and it is exactly local -> view -> pdf
          const composed = multiplyMatrices(viewRectLocalMatrix(rect, deg), m);
          expect(om.map((n) => +n.toFixed(9))).toEqual(composed.map((n) => +n.toFixed(9)));
        }
        // viewRectLocalMatrix alone maps the local frame into view space (y down)
        const lm = viewRectLocalMatrix(rect);
        expectPoint(applyMatrix(lm, { x: 0, y: 0 }), rect.x, rect.y + rect.height, 1e-9);
        expectPoint(applyMatrix(lm, { x: rect.width, y: rect.height }), rect.x + rect.width, rect.y, 1e-9);
      });
    }
  }
});

/* ------------------------------------------------------------------------------------------ */
/* Acceptance: cross-check against pdf.js itself                                               */
/* ------------------------------------------------------------------------------------------ */

async function pdfjs(): Promise<any> {
  const mod: any = await import('pdfjs-dist/legacy/build/pdf.js');
  return mod.getDocument ? mod : mod.default;
}

/** Last content stream of the page (what pdf-lib appended), decoded. */
async function appendedContent(bytes: Uint8Array, pageIndex: number): Promise<string> {
  const doc = await PDFDocument.load(bytes);
  const page = doc.getPage(pageIndex);
  const contents = page.node.Contents();
  let stream: PDFStream | undefined;
  if (contents instanceof PDFArray) {
    stream = doc.context.lookup(contents.get(contents.size() - 1)) as PDFStream;
  } else if (contents instanceof PDFStream) {
    stream = contents;
  }
  if (!stream) return '';
  const raw = stream instanceof PDFRawStream ? decodePDFRawStream(stream).decode() : (stream as any).getContents();
  return Buffer.from(raw).toString('latin1');
}

/** CTM of every image `Do` in a content stream (q/Q/cm tracked). */
function imageCtms(src: string): Matrix[] {
  const tokens = src.match(/\/[^\s<>\[\]()\/]+|[^\s<>\[\]()\/]+/g) ?? [];
  const out: Matrix[] = [];
  const stack: Matrix[] = [];
  let ctm: Matrix = [1, 0, 0, 1, 0, 0];
  let operands: string[] = [];
  for (const tok of tokens) {
    if (/^[-+.\d]/.test(tok) || tok.startsWith('/')) {
      operands.push(tok);
      continue;
    }
    if (tok === 'q') stack.push(ctm);
    else if (tok === 'Q') ctm = stack.pop() ?? [1, 0, 0, 1, 0, 0];
    else if (tok === 'cm') ctm = multiplyMatrices(operands.slice(-6).map(Number) as Matrix, ctm);
    else if (tok === 'Do') out.push(ctm);
    operands = [];
  }
  return out;
}

describe('ACCEPTANCE: pdf.js displays what the helpers placed (12 fixtures)', () => {
  const MARK = { x: 100, baseline: 150 };
  const CENTRED = { cx: 200, cy: 300, size: 20 };
  const IMG_RECT: ViewRect = { x: 60, y: 400, width: 120, height: 40 };
  const CM_RECT: ViewRect = { x: 300, y: 400, width: 120, height: 40 };
  const CM_TEXT_RECT: ViewRect = { x: 20, y: 450, width: 150, height: 30 };
  const ROT_RECT: ViewRect = { x: 250, y: 440, width: 100, height: 40 };
  const ROT_DEG = 30;

  for (const kind of BOX_KINDS) {
    for (const rot of ROTATIONS) {
      it(`${kind} /Rotate ${rot}`, async () => {
        const doc = await fixture(kind, rot);
        const page: PDFPage = doc.getPage(0);
        const font = await doc.embedFont(StandardFonts.Helvetica);
        const view = getPageView(page);

        // 1. plain text marker at a displayed position
        const t = placeTextInView(view, MARK);
        page.drawText('X', { x: t.x, y: t.y, size: 12, font, rotate: t.rotate });

        // 2. centred text (watermark / stamp style)
        const textWidth = font.widthOfTextAtSize('MARK', CENTRED.size);
        const c = placeCenteredTextInView(view, { ...CENTRED, textWidth });
        page.drawText('MARK', { x: c.x, y: c.y, size: CENTRED.size, font, rotate: c.rotate });

        // 3. image through placeRectInView
        const png = await doc.embedPng(await makePng(120, 40));
        const p = placeRectInView(view, IMG_RECT);
        page.drawImage(png, { x: p.x, y: p.y, width: p.width, height: p.height, rotate: p.rotate });

        // 4. image through one cm (viewObjectMatrix) drawn at the local origin
        page.pushOperators(pushGraphicsState(), concatTransformationMatrix(...viewObjectMatrix(view, CM_RECT)));
        page.drawImage(png, { x: 0, y: 0, width: CM_RECT.width, height: CM_RECT.height });
        page.pushOperators(popGraphicsState());

        // 5. text inside the view matrix + local matrix (editor recipe), baseline 8pt above the rect bottom
        page.pushOperators(
          pushGraphicsState(),
          concatTransformationMatrix(...viewToPdfMatrix(view)),
          concatTransformationMatrix(...viewRectLocalMatrix(CM_TEXT_RECT)),
        );
        page.drawText('CM', { x: 0, y: 8, size: 14, font });
        page.pushOperators(popGraphicsState());
        page.drawRectangle({ x: 0, y: 0, width: 1, height: 1, color: rgb(0, 0, 0) }); // noise after Q, must not matter

        // 6. image rotated 30deg clockwise about its centre
        const r = placeRectInView(view, ROT_RECT, ROT_DEG);
        page.drawImage(png, { x: r.x, y: r.y, width: r.width, height: r.height, rotate: r.rotate });

        const bytes = await doc.save();

        const lib = await pdfjs();
        const pdoc = await lib.getDocument({ data: new Uint8Array(bytes), verbosity: 0, useSystemFonts: true }).promise;
        const ppage = await pdoc.getPage(1);
        const viewport = ppage.getViewport({ scale: 1 });

        // the view mirrors pdf.js exactly
        expect(viewport.rotation).toBe(rot);
        expect(viewport.width).toBeCloseTo(view.viewWidth, 6);
        expect(viewport.height).toBeCloseTo(view.viewHeight, 6);
        expect((viewport.transform as number[]).map((n) => +n.toFixed(6))).toEqual(pdfToViewMatrix(view).map((n) => +n.toFixed(6)));
        // rect mapping agrees with pdf.js convertToViewportRectangle
        const pdfRect = viewRectToPdfRect(view, IMG_RECT);
        const [vx1, vy1, vx2, vy2] = viewport.convertToViewportRectangle(pdfRect) as number[];
        expect(Math.min(vx1, vx2)).toBeCloseTo(IMG_RECT.x, 6);
        expect(Math.min(vy1, vy2)).toBeCloseTo(IMG_RECT.y, 6);
        expect(Math.abs(vx2 - vx1)).toBeCloseTo(IMG_RECT.width, 6);
        expect(Math.abs(vy2 - vy1)).toBeCloseTo(IMG_RECT.height, 6);

        const toView = (x: number, y: number) => {
          const [vx, vy] = viewport.convertToViewportPoint(x, y) as [number, number];
          return { x: vx, y: vy };
        };
        const dirInView = (dx: number, dy: number) => {
          const T = viewport.transform as number[];
          const x = T[0] * dx + T[2] * dy;
          const y = T[1] * dx + T[3] * dy;
          const len = Math.hypot(x, y) || 1;
          return { x: x / len, y: y / len };
        };

        const content = await ppage.getTextContent();
        const items: any[] = content.items.filter((it: any) => typeof it.str === 'string');
        const find = (s: string) => {
          const it = items.find((i) => i.str === s);
          expect(it, `text item ${s}`).toBeTruthy();
          return it;
        };

        // 1. marker: baseline origin at the requested displayed point, upright
        const x = find('X');
        expectPoint(toView(x.transform[4], x.transform[5]), MARK.x, MARK.baseline, 1);
        expectPoint(dirInView(x.transform[0], x.transform[1]), 1, 0, 1e-6);
        expectPoint(dirInView(x.transform[2], x.transform[3]), 0, -1, 1e-6);

        // 2. centred text: visual centre (half the width right, 0.35em up from the origin)
        const m = find('MARK');
        const size = Math.hypot(m.transform[2], m.transform[3]);
        expect(size).toBeCloseTo(CENTRED.size, 6);
        const width = m.width > 0 ? m.width : textWidth;
        const right = { x: m.transform[0] / size, y: m.transform[1] / size };
        const up = { x: m.transform[2] / size, y: m.transform[3] / size };
        const centre = {
          x: m.transform[4] + right.x * (width / 2) + up.x * 0.35 * size,
          y: m.transform[5] + right.y * (width / 2) + up.y * 0.35 * size,
        };
        expectPoint(toView(centre.x, centre.y), CENTRED.cx, CENTRED.cy, 1);
        expectPoint(dirInView(right.x, right.y), 1, 0, 1e-6);

        // 5. text drawn inside the cm recipe: origin at rect left, 8pt above the rect bottom, upright
        const cm = find('CM');
        expectPoint(toView(cm.transform[4], cm.transform[5]), CM_TEXT_RECT.x, CM_TEXT_RECT.y + CM_TEXT_RECT.height - 8, 1);
        expectPoint(dirInView(cm.transform[0], cm.transform[1]), 1, 0, 1e-6);
        expect(Math.hypot(cm.transform[2], cm.transform[3])).toBeCloseTo(14, 6);

        // 3, 4, 6: images - corners of the unit square under the Do CTM, mapped through the viewport
        const ctms = imageCtms(await appendedContent(bytes, 0));
        expect(ctms.length).toBe(3);
        const checkImage = (ctm: Matrix, rect: ViewRect, deg: number) => {
          const bl = toView(...(Object.values(applyMatrix(ctm, { x: 0, y: 0 })) as [number, number]));
          const br = toView(...(Object.values(applyMatrix(ctm, { x: 1, y: 0 })) as [number, number]));
          const tl = toView(...(Object.values(applyMatrix(ctm, { x: 0, y: 1 })) as [number, number]));
          const tr = toView(...(Object.values(applyMatrix(ctm, { x: 1, y: 1 })) as [number, number]));
          const cx = (bl.x + tr.x) / 2;
          const cy = (bl.y + tr.y) / 2;
          expectPoint({ x: cx, y: cy }, rect.x + rect.width / 2, rect.y + rect.height / 2, 1);
          expect(Math.hypot(br.x - bl.x, br.y - bl.y)).toBeCloseTo(rect.width, 3);
          expect(Math.hypot(tl.x - bl.x, tl.y - bl.y)).toBeCloseTo(rect.height, 3);
          const a = (Math.atan2(br.y - bl.y, br.x - bl.x) * 180) / Math.PI;
          expect(((a - deg) % 360 + 360) % 360).toBeCloseTo(0, 3);
          if (!deg) {
            expectPoint(bl, rect.x, rect.y + rect.height, 1);
            expectPoint(tr, rect.x + rect.width, rect.y, 1);
          }
        };
        checkImage(ctms[0], IMG_RECT, 0);
        checkImage(ctms[1], CM_RECT, 0);
        checkImage(ctms[2], ROT_RECT, ROT_DEG);

        await pdoc.destroy();
      });
    }
  }

  it('offset MediaBox + CropBox + /Rotate 90 added later (crop tool then rotate tool) still matches pdf.js', async () => {
    const doc = await fixture('crop', 0);
    const page = doc.getPage(0);
    page.setRotation(degrees(-270)); // = 90
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const view = getPageView(page);
    expect(view.rotation).toBe(90);
    const t = placeTextInView(view, { x: 40, baseline: 60 });
    page.drawText('Y', { x: t.x, y: t.y, size: 12, font, rotate: t.rotate });
    const bytes = await doc.save();
    const lib = await pdfjs();
    const pdoc = await lib.getDocument({ data: new Uint8Array(bytes), verbosity: 0, useSystemFonts: true }).promise;
    const ppage = await pdoc.getPage(1);
    const viewport = ppage.getViewport({ scale: 1 });
    const items: any[] = (await ppage.getTextContent()).items;
    const y = items.find((i) => i.str === 'Y');
    const [vx, vy] = viewport.convertToViewportPoint(y.transform[4], y.transform[5]);
    expectPoint({ x: vx, y: vy }, 40, 60, 1);
    await pdoc.destroy();
  });
});
