import { describe, it, expect } from 'vitest';
import { PDFName } from 'pdf-lib';
import { addBarcode, renderBarcodeToPngBytes } from '@/app/lib/pdf/addBarcode';
import { MM_TO_PT } from '@/app/lib/pdf/pdfUnits';
import {
  makePdf,
  makeFormPdf,
  makeAnnotatedPdf,
  makeOutlinePdf,
  makeOffsetBoxPdf,
  toFile,
  loadPdf,
  pageTexts,
  A4,
} from '../helpers/fixtures';
import { cropPages } from '@/app/lib/pdf/cropPages';
import { visualImages, makeEncryptedPdf } from './content-a.helpers';

/**
 * Node has no <canvas>, so the linear symbologies (JsBarcode) are exercised in tests/e2e/add-barcode.e2e.test.ts.
 * Here: validation (runs before the canvas is touched) and all geometry / page-range logic through type 'QR'
 * (rendered with the pure-JS qrcode PNG encoder) - placement code is identical for every type.
 */
const W = 55 * MM_TO_PT; // UI default width
const H = 18 * MM_TO_PT; // UI default height

describe('addBarcode - per-format validation (clear error before anything is rendered)', () => {
  const file = async () => toFile(await makePdf({ pages: 1 }), 'in.pdf');

  it('empty / whitespace data', async () => {
    await expect(addBarcode(await file(), { data: '   ', type: 'CODE128' })).rejects.toThrow('Barcode data is required');
  });
  it('EAN-13: wrong length', async () => {
    await expect(addBarcode(await file(), { data: '12345', type: 'EAN13' })).rejects.toThrow('EAN-13 requires 12 or 13 digits');
  });
  it('EAN-13: letters', async () => {
    await expect(addBarcode(await file(), { data: '59012341234AB', type: 'EAN13' })).rejects.toThrow('EAN-13 requires 12 or 13 digits');
  });
  it('UPC-A: wrong length (the 13-digit UI default data)', async () => {
    await expect(addBarcode(await file(), { data: '1234567890128', type: 'UPC' })).rejects.toThrow('UPC-A requires 11 or 12 digits');
  });
  it('ITF-14: wrong length', async () => {
    await expect(addBarcode(await file(), { data: '123', type: 'ITF14' })).rejects.toThrow('ITF-14 requires 13 or 14 digits');
  });
  it('renderBarcodeToPngBytes validates too', async () => {
    await expect(renderBarcodeToPngBytes('', 'CODE128', 60)).rejects.toThrow('Barcode data is required');
    await expect(renderBarcodeToPngBytes('12', 'UPC', 60)).rejects.toThrow('UPC-A requires 11 or 12 digits');
  });
  it('QR type renders a real PNG without a DOM', async () => {
    const png = await renderBarcodeToPngBytes('https://example.com', 'QR', 60);
    expect(Array.from(png.slice(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);
  });
});

describe('addBarcode - placement (type QR, runs in Node)', () => {
  it('draws one image per page, centred on the normalized position (y from the top)', async () => {
    const file = toFile(await makePdf({ pages: 3 }), 'in.pdf');
    const out = await addBarcode(file, { data: 'hello', type: 'QR', width: 100, height: 100, position: { x: 0.5, y: 0.92 } });
    const pages = await visualImages(out);
    expect(pages.map((p) => p.images.length)).toEqual([1, 1, 1]);
    for (const p of pages) {
      expect(p.images[0].cx).toBeCloseTo(0.5 * A4[0], 2);
      expect(p.images[0].cy).toBeCloseTo(0.92 * A4[1], 2);
      expect(p.images[0].width).toBeCloseTo(100, 2);
      expect(p.images[0].height).toBeCloseTo(100, 2);
    }
    expect(await pageTexts(out)).toEqual(['Page 1', 'Page 2', 'Page 3']);
  });

  it('type "QR" with the default 55 x 18 mm box stays SQUARE (a stretched QR cannot be scanned)', async () => {
    const file = toFile(await makePdf({ pages: 1 }), 'in.pdf');
    const out = await addBarcode(file, { data: 'https://example.com', type: 'QR', width: W, height: H, position: { x: 0.5, y: 0.5 } });
    const [p] = await visualImages(out);
    const img = p.images[0];
    expect(img.pxWidth).toBe(img.pxHeight); // the bitmap is square...
    expect(img.width / img.height).toBeCloseTo(1, 1); // ...so it must be drawn square, fitted inside the box
    expect(img.width).toBeLessThanOrEqual(W + 0.01);
    expect(img.height).toBeLessThanOrEqual(H + 0.01);
  });
});

describe('addBarcode - page range', () => {
  const run = async (pageRange: string | undefined, pages = 4) => {
    const file = toFile(await makePdf({ pages }), 'in.pdf');
    const out = await addBarcode(file, { data: 'x', type: 'QR', width: 60, height: 60, pageRange });
    return (await visualImages(out)).map((p) => p.images.length);
  };

  it('undefined / empty / "all" = every page', async () => {
    expect(await run(undefined)).toEqual([1, 1, 1, 1]);
    expect(await run('')).toEqual([1, 1, 1, 1]);
    expect(await run('All')).toEqual([1, 1, 1, 1]);
  });
  it('"1,3-4"', async () => {
    expect(await run('1,3-4')).toEqual([1, 0, 1, 1]);
  });
  it('reversed / garbage ranges are rejected with a clear message', async () => {
    await expect(run('4-2')).rejects.toThrow(/invalid range/i);
    await expect(run('two')).rejects.toThrow(/invalid/i);
  });
  it('page "9" of a 4-page PDF is rejected (never silently stamps the last page)', async () => {
    let counts: number[] | null = null;
    try {
      counts = await run('9');
    } catch (e) {
      expect(String(e)).toMatch(/range|page/i);
      return;
    }
    expect(counts).toEqual([0, 0, 0, 0]);
  });
  it('page "0" is rejected (never silently stamps page 1)', async () => {
    let counts: number[] | null = null;
    try {
      counts = await run('0');
    } catch (e) {
      expect(String(e)).toMatch(/range|page/i);
      return;
    }
    expect(counts).toEqual([0, 0, 0, 0]);
  });
});

describe('addBarcode - rotated pages (/Rotate)', () => {
  for (const rot of [90, 180, 270]) {
    it(`on a /Rotate ${rot} page the barcode is upright and where the preview shows it`, async () => {
      const file = toFile(await makePdf({ pages: 1, rotations: [rot] }), 'in.pdf');
      const out = await addBarcode(file, { data: 'x', type: 'QR', width: 120, height: 60, position: { x: 0.5, y: 0.92 } });
      const [p] = await visualImages(out);
      expect(p.rotation).toBe(rot);
      const img = p.images[0];
      expect({ nx: +img.nx.toFixed(3), ny: +img.ny.toFixed(3) }).toEqual({ nx: 0.5, ny: 0.92 });
      expect(img.upright).toBe(true);
      // the box the user configured is 120 wide x 60 tall ON SCREEN
      expect(img.width).toBeLessThanOrEqual(120.01);
      expect(img.height).toBeLessThanOrEqual(60.01);
    });
  }
});

describe('addBarcode - MediaBox / CropBox not at 0,0', () => {
  it('the barcode lands at the requested spot of the VISIBLE page (CropBox), not relative to 0,0', async () => {
    const file = toFile(await makeOffsetBoxPdf(), 'offset.pdf');
    const out = await addBarcode(file, { data: 'x', type: 'QR', width: 60, height: 60, position: { x: 0.5, y: 0.92 } });
    const [p] = await visualImages(out);
    const img = p.images[0];
    expect({ nx: +img.nx.toFixed(3), ny: +img.ny.toFixed(3) }).toEqual({ nx: 0.5, ny: 0.92 });
  });

  it('with the UI default position (bottom centre) the barcode is inside the visible page', async () => {
    const file = toFile(await makeOffsetBoxPdf(), 'offset.pdf');
    const out = await addBarcode(file, { data: 'x', type: 'QR', width: 60, height: 60, position: { x: 0.5, y: 0.92 } });
    const [p] = await visualImages(out);
    const img = p.images[0];
    expect(img.top).toBeGreaterThanOrEqual(0);
    expect(img.bottom).toBeLessThanOrEqual(p.height + 0.01);
    expect(img.left).toBeGreaterThanOrEqual(0);
    expect(img.right).toBeLessThanOrEqual(p.width + 0.01);
  });
});

describe('addBarcode - PDF that was cropped with this site\'s own Crop tool (CropBox only)', () => {
  it('the barcode sits at the requested spot of the cropped (visible) page', async () => {
    const cropped = await cropPages(toFile(await makePdf({ pages: 1 }), 'in.pdf'), {
      margins: { top: 100, right: 100, bottom: 100, left: 100 },
    });
    const out = await addBarcode(toFile(cropped, 'cropped.pdf'), { data: 'x', type: 'QR', width: 60, height: 60, position: { x: 0.5, y: 0.92 } });
    const [p] = await visualImages(out);
    const img = p.images[0];
    expect({ nx: +img.nx.toFixed(3), ny: +img.ny.toFixed(3) }).toEqual({ nx: 0.5, ny: 0.92 });
    expect(img.bottom).toBeLessThanOrEqual(p.height + 0.01);
  });
});

describe('addBarcode - keeps the rest of the document', () => {
  it('keeps AcroForm fields, annotations, bookmarks and metadata', async () => {
    const form = await addBarcode(toFile(await makeFormPdf(), 'f.pdf'), { data: 'x', type: 'QR', width: 60, height: 60 });
    expect((await loadPdf(form)).getForm().getTextField('applicant.name').getText()).toBe('Jane Doe');

    const annot = await addBarcode(toFile(await makeAnnotatedPdf(), 'a.pdf'), { data: 'x', type: 'QR', width: 60, height: 60 });
    expect((await loadPdf(annot)).getPage(0).node.Annots()?.size()).toBe(3);

    const src = await makeOutlinePdf([{ title: 'One', pageIndex: 0 }], { pages: 2, title: 'My Title' });
    const outl = await loadPdf(await addBarcode(toFile(src, 'o.pdf'), { data: 'x', type: 'QR', width: 60, height: 60 }));
    expect(outl.catalog.has(PDFName.of('Outlines'))).toBe(true);
    expect(outl.getTitle()).toBe('My Title');
  });
});

describe('addBarcode - bad input files', () => {
  it('zero-byte and non-PDF files reject (no hang)', async () => {
    await expect(addBarcode(toFile(new Uint8Array(0), 'empty.pdf'), { data: 'x', type: 'QR' })).rejects.toThrow();
    await expect(addBarcode(toFile('hello', 'note.pdf'), { data: 'x', type: 'QR' })).rejects.toThrow();
  });

  it('password-protected PDF produces a user-facing message, not pdf-lib developer advice', async () => {
    const err = await addBarcode(toFile(await makeEncryptedPdf(), 'locked.pdf'), { data: 'x', type: 'QR' }).then(
      () => null,
      (e) => e as Error,
    );
    expect(err).toBeInstanceOf(Error);
    expect(err!.message).toMatch(/password|encrypted|protected/i);
    expect(err!.message).not.toMatch(/PDFDocument\.load|ignoreEncryption/);
  });
});
