import { describe, it, expect } from 'vitest';
import { PDFName, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import { PNG } from 'pngjs';
import {
  addQrCode,
  CODE_PAGE_MARGIN_PT,
  clampCodeRect,
  isBlankQrContent,
  isQrCodeError,
  qrErrorMessage,
  renderQrToPngBytes,
  resolveCodePages,
} from '@/app/lib/pdf/addQrCode';
import {
  addBarcode,
  barcodeDrawSize,
  barcodeErrorMessage,
  gs1CheckDigit,
  isBarcodeError,
  validateBarcodeData,
} from '@/app/lib/pdf/addBarcode';
import { makePageView, normalizedToView } from '@/app/lib/pdf/pageGeometry';
import { MM_TO_PT } from '@/app/lib/pdf/pdfUnits';
import { makePdf, toFile, loadPdf, A4 } from '../helpers/fixtures';
import { visualImages } from './content-a.helpers';

const SIZE = 30 * MM_TO_PT;
const tr = (key: string, fallback: string) => fallback;
const code = (fn: () => void): string => {
  try {
    fn();
  } catch (e) {
    return isBarcodeError(e) ? e.code : `not a BarcodeError: ${String(e)}`;
  }
  return 'no error';
};

describe('content-a: barcode validation (JsBarcode rules, explained to the user)', () => {
  it('GS1 modulo-10 check digit', () => {
    expect(gs1CheckDigit('590123412345')).toBe(7); // EAN-13 5901234123457
    expect(gs1CheckDigit('03600029145')).toBe(2); // UPC-A 036000291452
    expect(gs1CheckDigit('1540014128876')).toBe(3); // ITF-14 15400141288763
  });

  it('EAN-13 / UPC-A / ITF-14 with a full-length input must carry the right check digit', () => {
    expect(code(() => validateBarcodeData('5901234123457', 'EAN13'))).toBe('no error');
    expect(code(() => validateBarcodeData('5901234123458', 'EAN13'))).toBe('CHECK_DIGIT');
    expect(code(() => validateBarcodeData('036000291452', 'UPC'))).toBe('no error');
    expect(code(() => validateBarcodeData('036000291453', 'UPC'))).toBe('CHECK_DIGIT');
    expect(code(() => validateBarcodeData('15400141288763', 'ITF14'))).toBe('no error');
    expect(code(() => validateBarcodeData('15400141288760', 'ITF14'))).toBe('CHECK_DIGIT');
    // the short form (check digit appended by the encoder) is always fine
    expect(code(() => validateBarcodeData('590123412345', 'EAN13'))).toBe('no error');
    let err: unknown;
    try {
      validateBarcodeData('5901234123458', 'EAN13');
    } catch (e) {
      err = e;
    }
    expect(isBarcodeError(err) && err.params).toEqual({ data: '5901234123458', expected: 7, length: 12 });
    expect(barcodeErrorMessage(err, tr, 'x')).toMatch(/check digit.*should be 7/i);
  });

  it('length errors keep their wording', () => {
    expect(code(() => validateBarcodeData('12345', 'EAN13'))).toBe('EAN13_LENGTH');
    expect(code(() => validateBarcodeData('1234567890128', 'UPC'))).toBe('UPC_LENGTH');
    expect(code(() => validateBarcodeData('123', 'ITF14'))).toBe('ITF14_LENGTH');
    expect(code(() => validateBarcodeData('   ', 'CODE128'))).toBe('EMPTY');
  });

  it('Code 39 charset (after upper-casing) and Code 128 ASCII-only are reported with the offending characters', () => {
    expect(code(() => validateBarcodeData('abc-123 $/+%.', 'CODE39'))).toBe('no error');
    expect(code(() => validateBarcodeData('under_score', 'CODE39'))).toBe('CODE39_CHARSET');
    expect(code(() => validateBarcodeData('INV-2024/000187', 'CODE128'))).toBe('no error');
    expect(code(() => validateBarcodeData('Привіт', 'CODE128'))).toBe('CODE128_ASCII');
    let err: unknown;
    try {
      validateBarcodeData('a_b_c', 'CODE39');
    } catch (e) {
      err = e;
    }
    expect(barcodeErrorMessage(err, tr, 'x')).toMatch(/Code 39.*"_"/);
    expect(barcodeErrorMessage(err, (k, f) => (k === 'tools.barcode.err.CODE39_CHARSET' ? 'Nicht erlaubt: {chars}' : f), 'x')).toBe(
      'Nicht erlaubt: "_"',
    );
  });

  it('unknown errors become the fallback, never a raw message', () => {
    expect(barcodeErrorMessage(new Error('TypeError: boom'), tr, 'fallback')).toBe('fallback');
    expect(qrErrorMessage(new Error('boom'), tr, 'fallback')).toBe('fallback');
    expect(qrErrorMessage('string', tr, 'fallback')).toBe('fallback');
  });
});

describe('content-a: QR content', () => {
  it('a bare scheme is as empty as nothing at all', () => {
    expect(isBlankQrContent('')).toBe(true);
    expect(isBlankQrContent('   ')).toBe(true);
    expect(isBlankQrContent('https://')).toBe(true);
    expect(isBlankQrContent('HTTP://')).toBe(true);
    expect(isBlankQrContent('https://a')).toBe(false);
    expect(isBlankQrContent('hello')).toBe(false);
  });

  it('addQrCode rejects the pre-filled "https://" with the EMPTY code', async () => {
    const file = toFile(await makePdf({ pages: 1 }), 'in.pdf');
    const err = await addQrCode(file, { content: 'https://', size: SIZE }).then(() => null, (e) => e);
    expect(isQrCodeError(err) && err.code).toBe('EMPTY');
  });

  it('capacity overflow is a coded TOO_LONG error with a translatable message', async () => {
    const err = await renderQrToPngBytes('a'.repeat(5000), 400).then(() => null, (e) => e);
    expect(isQrCodeError(err) && err.code).toBe('TOO_LONG');
    expect(qrErrorMessage(err, (k, f) => (k === 'tools.qrCode.err.TOO_LONG' ? 'Zu lang' : f), 'x')).toBe('Zu lang');
  });

  it('the image embedded in the PDF is pixel-identical to the generated QR bitmap', async () => {
    const file = toFile(await makePdf({ pages: 1 }), 'in.pdf');
    const out = await addQrCode(file, { content: 'https://example.com/bytes', size: SIZE });
    const expected = PNG.sync.read(Buffer.from(await renderQrToPngBytes('https://example.com/bytes', SIZE * 4)));
    const doc = await loadPdf(out);
    const xobjects = doc.getPage(0).node.Resources()?.lookup(PDFName.of('XObject'));
    expect(xobjects).toBeDefined();
    const dict = xobjects as unknown as { entries(): Array<[PDFName, unknown]> };
    const [, ref] = dict.entries()[0];
    const stream = doc.context.lookup(ref as never) as PDFRawStream;
    expect(stream.dict.get(PDFName.of('Width'))?.toString()).toBe(String(expected.width));
    expect(stream.dict.get(PDFName.of('Height'))?.toString()).toBe(String(expected.height));
    const samples = decodePDFRawStream(stream).decode();
    // pdf-lib stores RGB samples; the PNG is RGBA
    expect(samples.length).toBe(expected.width * expected.height * 3);
    for (let i = 0, j = 0; i < samples.length; i += 3, j += 4) {
      if (samples[i] !== expected.data[j] || samples[i + 1] !== expected.data[j + 1] || samples[i + 2] !== expected.data[j + 2]) {
        throw new Error(`pixel ${j / 4} differs`);
      }
    }
  });
});

describe('content-a: page selection is strict', () => {
  it('resolveCodePages', () => {
    expect(resolveCodePages(undefined, undefined, 3)).toEqual([0, 1, 2]);
    expect(resolveCodePages(' ALL ', undefined, 3)).toEqual([0, 1, 2]);
    expect(resolveCodePages('1,3', undefined, 3)).toEqual([0, 2]);
    expect(resolveCodePages(undefined, 2, 3)).toEqual([1]);
    expect(() => resolveCodePages(undefined, 4, 3)).toThrow(/page 4 does not exist/i);
    expect(() => resolveCodePages(undefined, 0, 3)).toThrow(/page 0/i);
    expect(() => resolveCodePages('7', undefined, 3)).toThrow(/page 7 does not exist/i);
    expect(() => resolveCodePages('3-1', undefined, 3)).toThrow(/invalid range/i);
    expect(() => resolveCodePages('2abc', undefined, 3)).toThrow(/invalid/i);
    expect(() => resolveCodePages('1.5', undefined, 3)).toThrow(/invalid/i);
  });
});

describe('content-a: one clamp rule for libs and previews', () => {
  it('shifts the code inward (never resizes) and centres a code larger than the page', () => {
    const view = makePageView({ x: 0, y: 0, width: 288, height: 432 }, 0);
    const m = CODE_PAGE_MARGIN_PT;
    const r = clampCodeRect(view, normalizedToView(view, 0.88, 0.9), 85, 85);
    expect(r).toEqual({ x: 288 - m - 85, y: 432 - m - 85, width: 85, height: 85 });
    const inside = clampCodeRect(view, { x: 144, y: 216 }, 50, 20);
    expect(inside).toEqual({ x: 119, y: 206, width: 50, height: 20 });
    const huge = clampCodeRect(view, { x: 0, y: 0 }, 400, 20);
    expect(huge.x).toBeCloseTo((288 - 400) / 2, 6);
  });

  it('barcode type QR draws a centred square of the smaller box side; linear codes fill the box', () => {
    expect(barcodeDrawSize('QR', 155.9, 51)).toEqual({ width: 51, height: 51 });
    expect(barcodeDrawSize('CODE128', 155.9, 51)).toEqual({ width: 155.9, height: 51 });
  });

  it('the preview clamp (pdf.js viewport at scale 1) predicts the output exactly on a rotated, cropped page', async () => {
    const doc = await loadPdf(await makePdf({ pages: 1, rotations: [90] }));
    doc.getPage(0).setCropBox(40, 60, 300, 500);
    const file = toFile(await doc.save(), 'in.pdf');
    const out = await addQrCode(file, { content: 'x', size: 80, position: { x: 0.97, y: 0.03 } });
    const [p] = await visualImages(out);
    // preview: the displayed page is 500 wide x 300 tall (rotated), rotation 0 in its own frame
    const view = makePageView({ x: 0, y: 0, width: p.width, height: p.height }, 0);
    const r = clampCodeRect(view, normalizedToView(view, 0.97, 0.03), 80, 80);
    expect(p.width).toBeCloseTo(500, 3);
    expect(p.height).toBeCloseTo(300, 3);
    const img = p.images[0];
    expect(img.left).toBeCloseTo(r.x, 2);
    expect(img.top).toBeCloseTo(r.y, 2);
    expect(img.width).toBeCloseTo(80, 2);
    expect(img.upright).toBe(true);
  });

  it('barcode "Top Left" preset at the default 55 x 18 mm stays fully on an A4 page', async () => {
    const file = toFile(await makePdf({ pages: 1 }), 'in.pdf');
    const out = await addBarcode(file, {
      data: 'x',
      type: 'QR',
      width: 55 * MM_TO_PT,
      height: 18 * MM_TO_PT,
      position: { x: 0.08, y: 0.08 },
    });
    const [p] = await visualImages(out);
    const img = p.images[0];
    expect(img.left).toBeGreaterThanOrEqual(CODE_PAGE_MARGIN_PT - 0.01);
    expect(img.top).toBeGreaterThanOrEqual(CODE_PAGE_MARGIN_PT - 0.01);
    expect(img.right).toBeLessThanOrEqual(A4[0]);
    expect(img.width).toBeCloseTo(img.height, 6);
  });
});
