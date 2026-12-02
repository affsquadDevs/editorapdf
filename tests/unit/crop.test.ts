import { describe, it, expect } from 'vitest';
import { PDFDocument, PDFName, PDFArray, PDFNumber, degrees } from 'pdf-lib';
import { cropPages } from '@/app/lib/pdf/cropPages';
import { MM_TO_PT } from '@/app/lib/pdf/pdfUnits';
import { makePdf, makePdfDoc, makeOffsetBoxPdf, makeFormPdf, makeAnnotatedPdf, makeOutlinePdf, toFile, loadPdf, pageTexts, A4, LETTER } from '../helpers/fixtures';

type Box = { x: number; y: number; width: number; height: number };

/** The box a viewer actually shows: CropBox clipped to MediaBox. */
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

function rawCropBox(doc: PDFDocument, index: number): number[] | null {
  const arr = doc.getPage(index).node.lookupMaybe(PDFName.of('CropBox'), PDFArray);
  if (!arr) return null;
  return arr.asArray().map((n) => (n as PDFNumber).asNumber());
}

function expectBox(actual: Box, expected: Box, precision = 1) {
  expect(actual.x).toBeCloseTo(expected.x, precision);
  expect(actual.y).toBeCloseTo(expected.y, precision);
  expect(actual.width).toBeCloseTo(expected.width, precision);
  expect(actual.height).toBeCloseTo(expected.height, precision);
}

describe('cropPages - basic margins (points)', () => {
  it('trims the four margins from every page of a plain A4 PDF', async () => {
    const file = toFile(await makePdf({ pages: 3 }), 'a.pdf');
    const out = await cropPages(file, { margins: { top: 10, right: 20, bottom: 30, left: 40 } });
    const doc = await loadPdf(out);
    expect(doc.getPageCount()).toBe(3);
    for (let i = 0; i < 3; i++) {
      expectBox(visibleBox(doc, i), { x: 40, y: 30, width: A4[0] - 60, height: A4[1] - 40 });
    }
  });

  it('keeps the page text intact (content is hidden by the box, not removed)', async () => {
    const file = toFile(await makePdf({ pages: 2 }), 'a.pdf');
    const out = await cropPages(file, { margins: { top: 10, right: 10, bottom: 10, left: 10 } });
    expect(await pageTexts(out)).toEqual(['Page 1', 'Page 2']);
  });

  it('only crops the pages in pageRange', async () => {
    const file = toFile(await makePdf({ pages: 4 }), 'a.pdf');
    const out = await cropPages(file, { pageRange: '2, 4', margins: { top: 50, right: 50, bottom: 50, left: 50 } });
    const doc = await loadPdf(out);
    expectBox(visibleBox(doc, 0), { x: 0, y: 0, width: A4[0], height: A4[1] });
    expectBox(visibleBox(doc, 1), { x: 50, y: 50, width: A4[0] - 100, height: A4[1] - 100 });
    expectBox(visibleBox(doc, 2), { x: 0, y: 0, width: A4[0], height: A4[1] });
    expectBox(visibleBox(doc, 3), { x: 50, y: 50, width: A4[0] - 100, height: A4[1] - 100 });
  });

  it('handles mixed page sizes page by page', async () => {
    const file = toFile(await makePdf({ pages: 2, sizes: [A4, LETTER] }), 'a.pdf');
    const out = await cropPages(file, { margins: { top: 20, right: 20, bottom: 20, left: 20 } });
    const doc = await loadPdf(out);
    expectBox(visibleBox(doc, 0), { x: 20, y: 20, width: A4[0] - 40, height: A4[1] - 40 });
    expectBox(visibleBox(doc, 1), { x: 20, y: 20, width: LETTER[0] - 40, height: LETTER[1] - 40 });
  });

  it('a single-page PDF works', async () => {
    const file = toFile(await makePdf({ pages: 1 }), 'a.pdf');
    const out = await cropPages(file, { margins: { top: 5, right: 5, bottom: 5, left: 5 } });
    const doc = await loadPdf(out);
    expectBox(visibleBox(doc, 0), { x: 5, y: 5, width: A4[0] - 10, height: A4[1] - 10 });
  });

  it('MM_TO_PT converts millimetres to points (25.4 mm = 72 pt)', () => {
    expect(25.4 * MM_TO_PT).toBeCloseTo(72, 6);
  });

  it('preserves outlines, form fields and link annotations', async () => {
    const outline = await makeOutlinePdf([{ title: 'Ch 1', pageIndex: 0 }, { title: 'Ch 2', pageIndex: 1 }], { pages: 2 });
    const o = await loadPdf(await cropPages(toFile(outline, 'o.pdf'), { margins: { top: 10, right: 10, bottom: 10, left: 10 } }));
    expect(o.catalog.get(PDFName.of('Outlines'))).toBeDefined();

    const f = await loadPdf(await cropPages(toFile(await makeFormPdf(), 'f.pdf'), { margins: { top: 10, right: 10, bottom: 10, left: 10 } }));
    expect(f.getForm().getFields().map((x) => x.getName()).sort()).toEqual(['applicant.agree', 'applicant.country', 'applicant.name']);
    expect(f.getForm().getTextField('applicant.name').getText()).toBe('Jane Doe');

    const a = await loadPdf(await cropPages(toFile(await makeAnnotatedPdf(), 'a.pdf'), { margins: { top: 10, right: 10, bottom: 10, left: 10 } }));
    expect(a.getPage(0).node.Annots()?.size()).toBe(3);
  });
});

describe('cropPages - zero margins must be a no-op', () => {
  it('margins 0/0/0/0 do not change the visible area of a page that already has an offset CropBox', async () => {
    // This is exactly what the UI sends today (ToolView hard-codes 0,0,0,0).
    const src = await makeOffsetBoxPdf(); // MediaBox [100 100 695.28 941.89], CropBox [120 120 620 820]
    const before = visibleBox(await loadPdf(src), 0);
    expectBox(before, { x: 120, y: 120, width: 500, height: 700 });
    const out = await cropPages(toFile(src, 'offset.pdf'), { margins: { top: 0, right: 0, bottom: 0, left: 0 } });
    const after = visibleBox(await loadPdf(out), 0);
    expectBox(after, before);
  });
});

describe('cropPages - box origin / existing CropBox', () => {
  it('margins are measured from the visible page edge when MediaBox does not start at 0,0', async () => {
    const d = await makePdfDoc({ pages: 1 });
    d.getPage(0).setMediaBox(100, 100, 400, 600); // visible area is x 100..500, y 100..700
    const out = await cropPages(toFile(await d.save(), 'm.pdf'), { margins: { top: 10, right: 20, bottom: 30, left: 40 } });
    const doc = await loadPdf(out);
    expectBox(visibleBox(doc, 0), { x: 140, y: 130, width: 340, height: 560 });
  });

  it('margins are applied on top of an existing CropBox (cropping never enlarges the visible page)', async () => {
    const src = await makeOffsetBoxPdf(); // visible 120..620 x 120..820
    const out = await cropPages(toFile(src, 'offset.pdf'), { margins: { top: 10, right: 10, bottom: 10, left: 10 } });
    const doc = await loadPdf(out);
    for (let i = 0; i < doc.getPageCount(); i++) {
      expectBox(visibleBox(doc, i), { x: 130, y: 130, width: 480, height: 680 });
    }
  });

  it('cropping a page that was already cropped from 0,0 shrinks it further', async () => {
    const d = await makePdfDoc({ pages: 1, size: [600, 800] });
    d.getPage(0).setCropBox(50, 50, 500, 700); // visible 50..550 x 50..750
    const out = await cropPages(toFile(await d.save(), 'c.pdf'), { margins: { top: 10, right: 10, bottom: 10, left: 10 } });
    expectBox(visibleBox(await loadPdf(out), 0), { x: 60, y: 60, width: 480, height: 680 });
  });
});

describe('cropPages - rotated pages ("top" is what the user sees)', () => {
  // /Rotate 90 = page shown turned 90deg clockwise: the unrotated LEFT edge is displayed on TOP,
  // unrotated TOP -> visual RIGHT, unrotated RIGHT -> visual BOTTOM, unrotated BOTTOM -> visual LEFT.
  it('/Rotate 90 - a "top" margin trims the edge displayed on top (unrotated left edge)', async () => {
    const d = await makePdfDoc({ pages: 1, size: [600, 800] });
    d.getPage(0).setRotation(degrees(90));
    const out = await cropPages(toFile(await d.save(), 'r90.pdf'), { margins: { top: 100, right: 0, bottom: 0, left: 0 } });
    expectBox(visibleBox(await loadPdf(out), 0), { x: 100, y: 0, width: 500, height: 800 });
  });

  it('/Rotate 180 - a "top" margin trims the unrotated bottom edge', async () => {
    const d = await makePdfDoc({ pages: 1, size: [600, 800] });
    d.getPage(0).setRotation(degrees(180));
    const out = await cropPages(toFile(await d.save(), 'r180.pdf'), { margins: { top: 100, right: 0, bottom: 0, left: 0 } });
    expectBox(visibleBox(await loadPdf(out), 0), { x: 0, y: 100, width: 600, height: 700 });
  });

  it('/Rotate 270 - a "top" margin trims the unrotated right edge', async () => {
    const d = await makePdfDoc({ pages: 1, size: [600, 800] });
    d.getPage(0).setRotation(degrees(270));
    const out = await cropPages(toFile(await d.save(), 'r270.pdf'), { margins: { top: 100, right: 0, bottom: 0, left: 0 } });
    expectBox(visibleBox(await loadPdf(out), 0), { x: 0, y: 0, width: 500, height: 800 });
  });

  it('/Rotate 0 - "top" trims the top edge', async () => {
    const d = await makePdfDoc({ pages: 1, size: [600, 800] });
    const out = await cropPages(toFile(await d.save(), 'r0.pdf'), { margins: { top: 100, right: 0, bottom: 0, left: 0 } });
    expectBox(visibleBox(await loadPdf(out), 0), { x: 0, y: 0, width: 600, height: 700 });
  });
});

describe('cropPages - invalid margins', () => {
  it('margins that swallow the whole page are rejected with a clear error (no inverted / empty CropBox)', async () => {
    const file = toFile(await makePdf({ pages: 1 }), 'a.pdf');
    let out: Uint8Array | null = null;
    let error: unknown = null;
    try {
      out = await cropPages(file, { margins: { top: 0, right: 400, bottom: 0, left: 400 } });
    } catch (e) {
      error = e;
    }
    if (out) {
      const raw = rawCropBox(await loadPdf(out), 0);
      // Show what was written so the failure message is useful.
      expect({ wroteCropBox: raw, error: null }).toEqual({ wroteCropBox: null, error: 'an Error about margins being too large' });
    }
    expect(error).toBeInstanceOf(Error);
    expect(String((error as Error).message)).toMatch(/margin|large|page/i);
  });

  it('negative margins are rejected (CropBox stays inside the MediaBox)', async () => {
    const file = toFile(await makePdf({ pages: 1 }), 'a.pdf');
    let raw: number[] | null = null;
    try {
      const out = await cropPages(file, { margins: { top: -50, right: -50, bottom: -50, left: -50 } });
      raw = rawCropBox(await loadPdf(out), 0);
    } catch {
      return; // rejecting is fine
    }
    if (raw) {
      expect(raw[0]).toBeGreaterThanOrEqual(0);
      expect(raw[1]).toBeGreaterThanOrEqual(0);
      expect(raw[2]).toBeLessThanOrEqual(A4[0] + 0.01);
      expect(raw[3]).toBeLessThanOrEqual(A4[1] + 0.01);
    }
  });
});

describe('cropPages - bad input', () => {
  it('rejects a zero-byte file', async () => {
    await expect(cropPages(toFile(new Uint8Array(0), 'empty.pdf'), { margins: { top: 1 } })).rejects.toBeInstanceOf(Error);
  });
  it('rejects a non-PDF file', async () => {
    await expect(cropPages(toFile('hello world, not a pdf', 'x.pdf'), { margins: { top: 1 } })).rejects.toBeInstanceOf(Error);
  });
  it('rejects garbage page ranges', async () => {
    const file = toFile(await makePdf({ pages: 3 }), 'a.pdf');
    await expect(cropPages(file, { pageRange: 'abc', margins: { top: 1 } })).rejects.toThrow(/invalid/i);
  });
});
