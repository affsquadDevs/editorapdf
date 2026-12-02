import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { PDFDocument, PDFName, PDFHexString } from 'pdf-lib';
import { addPageNumbers, PAGE_NUMBER_FORMATS, type PageNumberOptions } from '@/app/lib/pdf/addPageNumbers';
import { setUnicodeFontLoader, UNICODE_FONT_FILES, type UnicodeFontVariant } from '@/app/lib/pdf/unicodeText';
import {
  makePdf,
  makeFormPdf,
  makeAnnotatedPdf,
  makeOutlinePdf,
  makePdfDoc,
  toFile,
  loadPdf,
  pageTexts,
  A4,
  LETTER,
} from '../helpers/fixtures';
import { findText, isInside, type VisualPlacement } from './enhance-b.helpers';

type Position = NonNullable<PageNumberOptions['position']>;

// Localised formats ("Сторінка {page}") need the DejaVu font; Node reads it from public/fonts.
const FONT_DIR = path.resolve(__dirname, '..', '..', 'public', 'fonts');
beforeAll(() => {
  setUnicodeFontLoader(async (variant: UnicodeFontVariant) => new Uint8Array(fs.readFileSync(path.join(FONT_DIR, UNICODE_FONT_FILES[variant]))));
});
afterAll(() => setUnicodeFontLoader(null));
const POSITIONS: Position[] = ['top-left', 'top-center', 'top-right', 'bottom-left', 'bottom-center', 'bottom-right'];

/** Body text of the fixtures never is a bare number, so a bare-number run == the stamped page number. */
const NUM = /^\d+$/;
/** Labels without digits so the stamped number is the only digit run on the page. */
const label = (n: number) => `Sheet ${'abcdefghij'[n - 1] ?? 'x'}`;

async function numberOn(bytes: Uint8Array, pageIndex: number): Promise<VisualPlacement[]> {
  return findText(bytes, pageIndex, (s) => NUM.test(s.trim()));
}

/** Same geometry as fixtures.makeOffsetBoxPdf, but with digit-free labels. */
async function offsetBoxPdf(): Promise<Uint8Array> {
  const doc = await makePdfDoc({ pages: 2, label });
  for (const page of doc.getPages()) {
    page.setMediaBox(100, 100, 595.28, 841.89);
    page.setCropBox(120, 120, 500, 700);
  }
  return doc.save();
}

/** Asserts the number sits in the expected visual third of the page, upright and fully visible. */
function expectVisualPosition(hit: VisualPlacement, position: Position) {
  const [v, h] = position.split('-') as ['top' | 'bottom', 'left' | 'center' | 'right'];
  expect(Math.abs(hit.cssAngle), 'page number must be upright for the reader').toBeLessThan(1);
  expect(isInside(hit.bounds, hit.viewport), 'page number must be inside the visible page').toBe(true);
  if (v === 'top') expect(hit.normCenter.y).toBeLessThan(0.12);
  else expect(hit.normCenter.y).toBeGreaterThan(0.88);
  if (h === 'left') expect(hit.normCenter.x).toBeLessThan(0.25);
  if (h === 'center') expect(Math.abs(hit.normCenter.x - 0.5)).toBeLessThan(0.03);
  if (h === 'right') expect(hit.normCenter.x).toBeGreaterThan(0.75);
}

describe('addPageNumbers - working behaviour', () => {
  it.each(POSITIONS)('position %s on upright A4 pages', async (position) => {
    const file = toFile(await makePdf({ pages: 3, label }), 'in.pdf');
    const out = await addPageNumbers(file, { position });
    expect((await loadPdf(out)).getPageCount()).toBe(3);
    for (let i = 0; i < 3; i++) {
      const hits = await numberOn(out, i);
      expect(hits.map((h) => h.text.trim())).toEqual([String(i + 1)]);
      expectVisualPosition(hits[0], position);
      expect(hits[0].fontSize).toBeCloseTo(12, 0);
    }
  });

  it('start number offsets every page', async () => {
    const file = toFile(await makePdf({ pages: 3, label }), 'in.pdf');
    const out = await addPageNumbers(file, { startNumber: 7 });
    const nums: string[] = [];
    for (let i = 0; i < 3; i++) nums.push((await numberOn(out, i))[0].text.trim());
    expect(nums).toEqual(['7', '8', '9']);
  });

  it('format placeholders {page} and {total}', async () => {
    const file = toFile(await makePdf({ pages: 2, label }), 'in.pdf');
    const out = await addPageNumbers(file, { format: 'Page {page} of {total}' });
    const texts = await pageTexts(out);
    expect(texts[0]).toContain('Page 1 of 2');
    expect(texts[1]).toContain('Page 2 of 2');
  });

  it('mixed page sizes: every page is numbered relative to its own size', async () => {
    const file = toFile(await makePdf({ pages: 3, sizes: [A4, LETTER, [1200, 400]], label }), 'in.pdf');
    const out = await addPageNumbers(file, { position: 'bottom-right' });
    for (let i = 0; i < 3; i++) {
      const [hit] = await numberOn(out, i);
      expectVisualPosition(hit, 'bottom-right');
    }
  });

  it('single-page PDF and big start numbers stay on the page', async () => {
    const file = toFile(await makePdf({ pages: 1, label }), 'in.pdf');
    const out = await addPageNumbers(file, { position: 'top-right', startNumber: 123456 });
    const [hit] = await numberOn(out, 0);
    expect(hit.text.trim()).toBe('123456');
    expectVisualPosition(hit, 'top-right');
  });

  it('keeps form fields, annotations and bookmarks', async () => {
    const form = await loadPdf(await addPageNumbers(toFile(await makeFormPdf(), 'f.pdf')));
    expect(form.getForm().getFields()).toHaveLength(3);
    const annots = (await loadPdf(await addPageNumbers(toFile(await makeAnnotatedPdf(), 'a.pdf')))).getPage(0).node.Annots();
    expect(annots?.size()).toBe(3);
    const outlined = await loadPdf(
      await addPageNumbers(toFile(await makeOutlinePdf([{ title: 'One', pageIndex: 0 }]), 'o.pdf')),
    );
    expect(outlined.catalog.get(PDFName.of('Outlines'))).toBeDefined();
  });

  it('gives an error (not a crash) for corrupt, empty and encrypted input', async () => {
    await expect(addPageNumbers(toFile(new Uint8Array([1, 2, 3, 4]), 'bad.pdf'))).rejects.toThrow();
    await expect(addPageNumbers(toFile(new Uint8Array(0), 'empty.pdf'))).rejects.toThrow();
    const enc = await PDFDocument.create();
    enc.addPage(A4);
    (enc.context.trailerInfo as any).Encrypt = enc.context.register(
      enc.context.obj({ Filter: 'Standard', V: 1, R: 2, P: -44, O: PDFHexString.of('00'.repeat(32)), U: PDFHexString.of('00'.repeat(32)) }),
    );
    await expect(addPageNumbers(toFile(await enc.save({ useObjectStreams: false }), 'enc.pdf'))).rejects.toThrow(/password-protected|encrypted/i);
  });
});

describe('addPageNumbers - fixed defects (regression)', () => {
  it.each([90, 180, 270])('/Rotate %i page: "bottom-center" number must be upright at the visual bottom centre', async (rot) => {
    const file = toFile(await makePdf({ pages: 1, rotations: [rot], label }), 'in.pdf');
    const out = await addPageNumbers(file, { position: 'bottom-center' });
    const hits = await numberOn(out, 0);
    expect(hits.length, 'page number visible').toBe(1);
    expectVisualPosition(hits[0], 'bottom-center');
  });

  it('/Rotate 90 page: "top-right" number must be upright at the visual top right', async () => {
    const file = toFile(await makePdf({ pages: 1, rotations: [90], label }), 'in.pdf');
    const out = await addPageNumbers(file, { position: 'top-right' });
    const hits = await numberOn(out, 0);
    expect(hits.length, 'page number visible').toBe(1);
    expectVisualPosition(hits[0], 'top-right');
  });

  it('mixed orientation scan (page 2 has /Rotate 90): numbers must be in the same visual spot on both pages', async () => {
    const file = toFile(await makePdf({ pages: 2, rotations: [0, 90], label }), 'in.pdf');
    const out = await addPageNumbers(file, { position: 'bottom-right' });
    for (const i of [0, 1]) {
      const hits = await numberOn(out, i);
      expect(hits.length, `page ${i + 1} number visible`).toBe(1);
      expectVisualPosition(hits[0], 'bottom-right');
    }
  });

  it.each(POSITIONS)('offset MediaBox/CropBox: %s number must be drawn inside the visible page', async (position) => {
    const file = toFile(await offsetBoxPdf(), 'in.pdf');
    const out = await addPageNumbers(file, { position });
    // pdfjs drops text runs that lie outside the visible page box, so "not found" == "not visible"
    const hits = await numberOn(out, 0);
    expect(hits.length, 'page number visible inside the CropBox').toBe(1);
    expectVisualPosition(hits[0], position);
  });

  it('offset MediaBox without CropBox (origin 100,100): bottom-left number must be inside the page', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage(A4);
    page.setMediaBox(100, 100, A4[0], A4[1]);
    const out = await addPageNumbers(toFile(await doc.save(), 'in.pdf'), { position: 'bottom-left' });
    const hits = await numberOn(out, 0);
    expect(hits.length, 'page number visible inside the MediaBox').toBe(1);
    expectVisualPosition(hits[0], 'bottom-left');
  });
});

describe('addPageNumbers - options promised by the tool page', () => {
  it('skipFirst leaves the cover sheet unnumbered and numbers the rest from the start number', async () => {
    const file = toFile(await makePdf({ pages: 4, label }), 'in.pdf');
    const out = await addPageNumbers(file, { skipFirst: 1 });
    expect((await numberOn(out, 0)).length, 'cover sheet stays unnumbered').toBe(0);
    const nums: string[] = [];
    for (let i = 1; i < 4; i++) nums.push((await numberOn(out, i))[0].text.trim());
    expect(nums).toEqual(['1', '2', '3']);
  });

  it('skipFirst + startNumber keep document positions ("Page 2 of 4" on the second sheet)', async () => {
    const file = toFile(await makePdf({ pages: 4, label }), 'in.pdf');
    const out = await addPageNumbers(file, { skipFirst: 1, startNumber: 2, format: PAGE_NUMBER_FORMATS.pageNumberOfTotal });
    const texts = await pageTexts(out);
    expect(texts[0]).not.toMatch(/Page \d/);
    expect(texts[1]).toContain('Page 2 of 4');
    expect(texts[3]).toContain('Page 4 of 4');
  });

  it('skipping every page is an error, not a silent "Done!"', async () => {
    const file = toFile(await makePdf({ pages: 2, label }), 'in.pdf');
    await expect(addPageNumbers(file, { skipFirst: 2 })).rejects.toThrow(/skipped/i);
  });

  it('format presets: "{page} / {total}" and "Page {page}"', async () => {
    const file = toFile(await makePdf({ pages: 2, label }), 'in.pdf');
    const slash = await pageTexts(await addPageNumbers(file, { format: PAGE_NUMBER_FORMATS.numberOfTotal }));
    expect(slash[0]).toContain('1 / 2');
    expect(slash[1]).toContain('2 / 2');
    const page = await pageTexts(await addPageNumbers(file, { format: PAGE_NUMBER_FORMATS.pageNumber }));
    expect(page[1]).toContain('Page 2');
  });

  it('localised format with non-Latin words is drawn with the embedded Unicode font', async () => {
    const file = toFile(await makePdf({ pages: 2, label }), 'in.pdf');
    const out = await addPageNumbers(file, { format: 'Сторінка {page} з {total}' });
    const texts = await pageTexts(out);
    expect(texts[0]).toContain('Сторінка 1 з 2');
    expect(texts[1]).toContain('Сторінка 2 з 2');
  });

  it('font size is applied and the number stays inside the page', async () => {
    const file = toFile(await makePdf({ pages: 1, label }), 'in.pdf');
    const out = await addPageNumbers(file, { fontSize: 36, position: 'bottom-right', startNumber: 123456 });
    const [hit] = await numberOn(out, 0);
    expect(hit.fontSize).toBeCloseTo(36, 0);
    expect(isInside(hit.bounds, hit.viewport)).toBe(true);
  });

  it('margin moves the number towards / away from the edges (both axes)', async () => {
    const file = toFile(await makePdf({ pages: 1, label }), 'in.pdf');
    const tight = (await numberOn(await addPageNumbers(file, { position: 'bottom-right', margin: 10 }), 0))[0];
    const wide = (await numberOn(await addPageNumbers(file, { position: 'bottom-right', margin: 80 }), 0))[0];
    expect(tight.bounds.right).toBeGreaterThan(wide.bounds.right + 60);
    expect(tight.bounds.bottom).toBeGreaterThan(wide.bounds.bottom + 60);
    expect(isInside(tight.bounds, tight.viewport)).toBe(true);
  });

  it('tiny pages and huge margins: the number is clamped onto the page instead of disappearing', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([80, 60]);
    const bytes = await doc.save();
    for (const position of POSITIONS) {
      const out = await addPageNumbers(toFile(bytes, 'tiny.pdf'), { position, margin: 150, startNumber: 1234 });
      const hits = await numberOn(out, 0);
      expect(hits.length, `${position}: number visible`).toBe(1);
      expect(isInside(hits[0].bounds, hits[0].viewport, 1), `${position}: inside the page`).toBe(true);
    }
  });

  it('page range is validated strictly', async () => {
    const file = toFile(await makePdf({ pages: 2, label }), 'in.pdf');
    await expect(addPageNumbers(file, { pageRange: '9' })).rejects.toThrow(/page/i);
    const out = await addPageNumbers(file, { pageRange: '2' });
    expect((await numberOn(out, 0)).length).toBe(0);
    expect((await numberOn(out, 1)).map((h) => h.text.trim())).toEqual(['1']);
  });
});

