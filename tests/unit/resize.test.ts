import { describe, it, expect } from 'vitest';
import { PDFDocument, PDFName, PDFArray, PDFNumber, PDFDict, PDFString, StandardFonts, degrees } from 'pdf-lib';
import { resizePages } from '@/app/lib/pdf/resizePages';
import { makePdf, makePdfDoc, makeFormPdf, makeOutlinePdf, toFile, loadPdf, pageTexts, A4, LETTER } from '../helpers/fixtures';

const A3: [number, number] = [841.89, 1190.55];

type Box = { x: number; y: number; width: number; height: number };

/** The box a viewer actually shows: CropBox clipped to MediaBox. */
function visibleBox(doc: PDFDocument, index: number): Box {
  const page = doc.getPage(index);
  const m = page.getMediaBox();
  const c = page.getCropBox();
  const x0 = Math.max(m.x, c.x);
  const y0 = Math.max(m.y, c.y);
  const x1 = Math.min(m.x + m.width, c.x + c.width);
  const y1 = Math.min(m.y + m.height, c.y + c.height);
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

interface TextPos { str: string; x: number; y: number; size: number }

/** Position (PDF user space, after all cm operators) and effective font size of every text run. */
async function textPositions(bytes: Uint8Array, pageNumber = 1): Promise<TextPos[]> {
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.js');
  const lib = pdfjs.getDocument ? pdfjs : pdfjs.default;
  const doc = await lib.getDocument({ data: new Uint8Array(bytes), verbosity: 0, useSystemFonts: true }).promise;
  const page = await doc.getPage(pageNumber);
  const content = await page.getTextContent();
  const out = content.items
    .filter((it: any) => it.str && it.str.trim())
    .map((it: any) => ({ str: it.str, x: it.transform[4], y: it.transform[5], size: Math.hypot(it.transform[2], it.transform[3]) }));
  await doc.destroy();
  return out;
}

function rectOf(dict: PDFDict): number[] {
  return (dict.lookup(PDFName.of('Rect'), PDFArray)).asArray().map((n) => (n as PDFNumber).asNumber());
}

/** A3 page with a link annotation around the "Page 1" label and a text form field. */
async function makeA3WithLinkAndField(): Promise<Uint8Array> {
  const doc = await makePdfDoc({ pages: 1, size: A3 });
  const page = doc.getPage(0);
  const ctx = doc.context;
  const link = ctx.obj({
    Type: 'Annot',
    Subtype: 'Link',
    Rect: [50, A3[1] - 90, 250, A3[1] - 50],
    Border: [0, 0, 0],
    A: { Type: 'Action', S: 'URI', URI: PDFString.of('https://example.com') },
  });
  page.node.set(PDFName.of('Annots'), ctx.obj([ctx.register(link)]));
  const form = doc.getForm();
  const tf = form.createTextField('name');
  tf.setText('Jane Doe');
  tf.addToPage(page, { x: 100, y: 600, width: 300, height: 40 });
  return doc.save();
}

describe('resizePages - presets and content scaling', () => {
  it('A3 -> A4: page becomes A4 and the content is scaled down with it', async () => {
    const src = await makePdf({ pages: 2, size: A3 });
    const out = await resizePages(toFile(src, 'a3.pdf'), { pageSize: 'A4' });
    const doc = await loadPdf(out);
    for (let i = 0; i < 2; i++) {
      const vb = visibleBox(doc, i);
      expect(vb.width).toBeCloseTo(595, 0);
      expect(vb.height).toBeCloseTo(842, 0);
    }
    const s = Math.min(595 / A3[0], 842 / A3[1]);
    const [label] = await textPositions(out, 1);
    expect(label.str).toBe('Page 1');
    expect(label.size).toBeCloseTo(24 * s, 1);
    expect(label.x).toBeCloseTo(50 * s, 0);
    expect(await pageTexts(out)).toEqual(['Page 1', 'Page 2']);
  });

  it.each([
    ['A4', 595, 842],
    ['Letter', 612, 792],
    ['Legal', 612, 1008],
    ['A3', 842, 1191],
  ] as const)('preset %s gives %dx%d', async (preset, w, h) => {
    const out = await resizePages(toFile(await makePdf({ pages: 1, size: [500, 500] }), 'x.pdf'), { pageSize: preset });
    const vb = visibleBox(await loadPdf(out), 0);
    expect(vb.width).toBeCloseTo(w, 0);
    expect(vb.height).toBeCloseTo(h, 0);
  });

  it.each([
    ['A5', 420, 595],
    ['Tabloid', 792, 1224],
  ] as const)('preset %s gives %dx%d', async (preset, w, h) => {
    const out = await resizePages(toFile(await makePdf({ pages: 1 }), 'x.pdf'), { pageSize: preset as any });
    const vb = visibleBox(await loadPdf(out), 0);
    expect(vb.width).toBeCloseTo(w, 0);
    expect(vb.height).toBeCloseTo(h, 0);
  });

  it('custom size works', async () => {
    const out = await resizePages(toFile(await makePdf({ pages: 1 }), 'x.pdf'), { pageSize: 'custom', customSize: { width: 300, height: 400 } });
    const vb = visibleBox(await loadPdf(out), 0);
    expect(vb.width).toBeCloseTo(300, 1);
    expect(vb.height).toBeCloseTo(400, 1);
  });

  it('custom size with zero / negative / NaN dimensions is rejected with a clear error', async () => {
    const file = toFile(await makePdf({ pages: 1 }), 'x.pdf');
    await expect(resizePages(file, { pageSize: 'custom', customSize: { width: 0, height: 400 } })).rejects.toThrow(/size|width|height|dimension/i);
    await expect(resizePages(file, { pageSize: 'custom', customSize: { width: -100, height: 400 } })).rejects.toThrow(/size|width|height|dimension/i);
    await expect(resizePages(file, { pageSize: 'custom', customSize: { width: NaN, height: 400 } })).rejects.toThrow(/size|width|height|dimension/i);
  });

  it('mixed page sizes are all unified to the target size', async () => {
    const out = await resizePages(toFile(await makePdf({ pages: 3, sizes: [A4, LETTER, A3] }), 'mix.pdf'), { pageSize: 'Letter' });
    const doc = await loadPdf(out);
    for (let i = 0; i < 3; i++) {
      const vb = visibleBox(doc, i);
      expect(vb.width).toBeCloseTo(612, 0);
      expect(vb.height).toBeCloseTo(792, 0);
    }
  });

  it('only the pages in pageRange are resized', async () => {
    const out = await resizePages(toFile(await makePdf({ pages: 3, size: A3 }), 'a3.pdf'), { pageSize: 'A4', pageRange: '2' });
    const doc = await loadPdf(out);
    expect(visibleBox(doc, 0).width).toBeCloseTo(A3[0], 0);
    expect(visibleBox(doc, 1).width).toBeCloseTo(595, 0);
    expect(visibleBox(doc, 2).width).toBeCloseTo(A3[0], 0);
  });

  it('preserves outlines and form values', async () => {
    const outline = await makeOutlinePdf([{ title: 'Ch 1', pageIndex: 0 }], { pages: 2 });
    const o = await loadPdf(await resizePages(toFile(outline, 'o.pdf'), { pageSize: 'Letter' }));
    expect(o.catalog.get(PDFName.of('Outlines'))).toBeDefined();
    const f = await loadPdf(await resizePages(toFile(await makeFormPdf(), 'f.pdf'), { pageSize: 'Letter' }));
    expect(f.getForm().getTextField('applicant.name').getText()).toBe('Jane Doe');
  });
});

describe('resizePages - content placement', () => {
  it('content is centred when the aspect ratio differs (Letter -> A4 splits the 72pt gap top and bottom)', async () => {
    const src = await makePdf({ pages: 1, size: LETTER });
    const out = await resizePages(toFile(src, 'letter.pdf'), { pageSize: 'A4' });
    const s = Math.min(595 / 612, 842 / 792); // 0.9722 -> scaled content is 595 x 770
    const expectedYOffset = (842 - 792 * s) / 2; // 36pt
    const [label] = await textPositions(out, 1);
    // label was drawn at y = 792 - 80 = 712.
    // Verifier: measured relative to the visible box, so an implementation that centres by shifting the
    // page boxes (instead of translating content + every annotation) is accepted as well.
    const vb = visibleBox(await loadPdf(out), 0);
    expect(vb.width).toBeCloseTo(595, 0);
    expect(vb.height).toBeCloseTo(842, 0);
    expect(label.y - vb.y).toBeCloseTo(712 * s + expectedYOffset, 0);
    expect(label.x - vb.x).toBeCloseTo(50 * s, 0);
  });

  it('MediaBox not starting at 0,0 - content stays inside the page after resizing', async () => {
    const d = await PDFDocument.create();
    const font = await d.embedFont(StandardFonts.Helvetica);
    const page = d.addPage([600, 800]);
    page.setMediaBox(100, 100, 600, 800); // visible: x 100..700, y 100..900
    page.drawText('Offset', { x: 150, y: 800, size: 20, font }); // 50pt from left edge, 100pt from top edge
    const out = await resizePages(toFile(await d.save(), 'offset.pdf'), { pageSize: 'custom', customSize: { width: 300, height: 400 } });
    const doc = await loadPdf(out);
    const vb = visibleBox(doc, 0);
    expect(vb.width).toBeCloseTo(300, 1);
    expect(vb.height).toBeCloseTo(400, 1);
    const [label] = await textPositions(out, 1);
    expect(label.str).toBe('Offset');
    // scale 0.5 -> 25pt from the left edge, 50pt from the top edge of the *visible* page
    expect(label.x - vb.x).toBeCloseTo(25, 0);
    expect(vb.y + vb.height - label.y).toBeCloseTo(50, 0);
  });

  it('a page with a CropBox smaller than its MediaBox really gets the target size', async () => {
    const d = await makePdfDoc({ pages: 1, size: [700, 900] });
    d.getPage(0).setCropBox(50, 50, 600, 800);
    const out = await resizePages(toFile(await d.save(), 'cropped.pdf'), { pageSize: 'A4' });
    const vb = visibleBox(await loadPdf(out), 0);
    expect(vb.width).toBeCloseTo(595, 0);
    expect(vb.height).toBeCloseTo(842, 0);
  });

  it('landscape pages keep their orientation (A4 target => 842x595, not a half-empty portrait page)', async () => {
    const src = await makePdf({ pages: 1, size: [A4[1], A4[0]] });
    const out = await resizePages(toFile(src, 'landscape.pdf'), { pageSize: 'A4' });
    const vb = visibleBox(await loadPdf(out), 0);
    expect([Math.round(vb.width), Math.round(vb.height)]).toEqual([842, 595]);
    const [label] = await textPositions(out, 1);
    expect(label.size).toBeCloseTo(24, 0); // same paper format -> content must not shrink to 70%
  });

  it('a portrait page with /Rotate 90 stays landscape on screen after resizing', async () => {
    const d = await makePdfDoc({ pages: 1, size: LETTER });
    d.getPage(0).setRotation(degrees(90));
    const out = await resizePages(toFile(await d.save(), 'rot.pdf'), { pageSize: 'A4' });
    const doc = await loadPdf(out);
    expect(doc.getPage(0).getRotation().angle).toBe(90);
    const vb = visibleBox(doc, 0);
    expect([Math.round(vb.width), Math.round(vb.height)]).toEqual([595, 842]);
  });
});

describe('resizePages - annotations and form widgets follow the content', () => {
  it('link annotation rectangles are scaled together with the page content', async () => {
    const out = await resizePages(toFile(await makeA3WithLinkAndField(), 'a3.pdf'), { pageSize: 'A4' });
    const doc = await loadPdf(out);
    const annots = doc.getPage(0).node.Annots()!;
    const s = Math.min(595 / A3[0], 842 / A3[1]);
    let link: PDFDict | undefined;
    for (let i = 0; i < annots.size(); i++) {
      const a = annots.lookup(i, PDFDict);
      if (a.get(PDFName.of('Subtype')) === PDFName.of('Link')) link = a;
    }
    expect(link).toBeDefined();
    const rect = rectOf(link!);
    const [label] = await textPositions(out, 1);
    // the link must still cover the label it was drawn around
    expect(rect[0]).toBeLessThanOrEqual(label.x + 0.5);
    expect(rect[1]).toBeLessThanOrEqual(label.y + 0.5);
    expect(rect[3]).toBeGreaterThanOrEqual(label.y + label.size * 0.7);
    expect(rect[2] - rect[0]).toBeCloseTo(200 * s, 0);
    // and must be inside the new page
    expect(rect[3]).toBeLessThanOrEqual(842.5);
  });

  it('form field widgets are scaled together with the page content', async () => {
    const src = await makeA3WithLinkAndField();
    const before = (await loadPdf(src)).getForm().getTextField('name').acroField.getWidgets()[0].getRectangle();
    const out = await resizePages(toFile(src, 'a3.pdf'), { pageSize: 'A4' });
    const doc = await loadPdf(out);
    const s = Math.min(595 / A3[0], 842 / A3[1]);
    const r = doc.getForm().getTextField('name').acroField.getWidgets()[0].getRectangle();
    // tolerance of 1pt leaves room for centring offsets (A3 and A4 have almost the same aspect ratio)
    expect(Math.abs(r.x - before.x * s)).toBeLessThan(1);
    expect(Math.abs(r.y - before.y * s)).toBeLessThan(1);
    expect(Math.abs(r.width - before.width * s)).toBeLessThan(1);
    expect(Math.abs(r.height - before.height * s)).toBeLessThan(1);
  });
});

describe('resizePages - bad input', () => {
  it('rejects a zero-byte file', async () => {
    await expect(resizePages(toFile(new Uint8Array(0), 'empty.pdf'), {})).rejects.toBeInstanceOf(Error);
  });
  it('rejects a non-PDF file', async () => {
    await expect(resizePages(toFile('not a pdf', 'x.pdf'), {})).rejects.toBeInstanceOf(Error);
  });
});
