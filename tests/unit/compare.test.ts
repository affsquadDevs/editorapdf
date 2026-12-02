/**
 * compare (HIDDEN tool - /tools/compare is a 404). Lib-level audit of app/lib/pdf/comparePdfs.ts.
 * REAL but shallow implementation: per-page concatenated text equality only.
 * Promise (toolConfigs): "Upload two PDF files to highlight differences".
 */
import { describe, it, expect } from 'vitest';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { comparePdfs } from '@/app/lib/pdf/comparePdfs';
import { makePdf, makeImagePdf, makePng, toFile, A4 } from '../helpers/fixtures';

const f = (bytes: Uint8Array, name = 'a.pdf') => toFile(bytes, name);

describe('comparePdfs - working behaviour', () => {
  it('two byte-identical files are identical', async () => {
    const bytes = await makePdf({ pages: 3 });
    const res = await comparePdfs(f(bytes, 'a.pdf'), f(bytes, 'b.pdf'));
    expect(res).toEqual({ pagesMatch: true, totalPages1: 3, totalPages2: 3, textDifferences: [], identical: true });
  });

  it('reports the page whose text differs', async () => {
    const a = await makePdf({ pages: 3 });
    const b = await makePdf({ pages: 3, label: (n) => (n === 2 ? 'Changed' : `Page ${n}`) });
    const res = await comparePdfs(f(a), f(b));
    expect(res.identical).toBe(false);
    expect(res.pagesMatch).toBe(true);
    expect(res.textDifferences.map((d) => d.page)).toEqual([2]);
  });

  it('different page counts => not identical, pagesMatch false', async () => {
    const res = await comparePdfs(f(await makePdf({ pages: 2 })), f(await makePdf({ pages: 3 })));
    expect(res).toMatchObject({ identical: false, pagesMatch: false, totalPages1: 2, totalPages2: 3 });
  });

  it('a non-PDF second file rejects (no silent "identical")', async () => {
    await expect(comparePdfs(f(await makePdf({ pages: 1 })), toFile('not a pdf', 'b.pdf'))).rejects.toThrow();
  });
});

describe('comparePdfs - defects', () => {
  it('BUG wrong-output: two PDFs with the same text but different graphics/images are NOT reported as identical', async () => {
    const plain = await makePdf({ pages: 2 });
    const withImages = await makeImagePdf(2); // same "Page N" text + a PNG and a JPEG on every page
    const res = await comparePdfs(f(plain), f(withImages));
    expect(res.identical).toBe(false);
  });

  it('BUG wrong-output: same text moved to a completely different position / size is NOT reported as identical', async () => {
    const make = async (x: number, y: number, size: number) => {
      const doc = await PDFDocument.create();
      const font = await doc.embedFont(StandardFonts.Helvetica);
      doc.addPage(A4).drawText('Total: 100 USD', { x, y, size, font, color: rgb(0, 0, 0) });
      return doc.save();
    };
    const res = await comparePdfs(f(await make(50, 780, 12)), f(await make(300, 100, 48)));
    expect(res.identical).toBe(false);
  });

  it('BUG missing detail: the report says WHAT changed on the page (old/new text), not only the two string lengths', async () => {
    const a = await makePdf({ pages: 1, lines: ['Price: 100 USD'] });
    const b = await makePdf({ pages: 1, lines: ['Price: 900 USD'] });
    const res = await comparePdfs(f(a), f(b));
    const report = JSON.stringify(res);
    // Same length (both 21 chars) -> the current report is literally "differs / length 21 / length 21".
    expect(report).toMatch(/100 USD|900 USD/);
  });

  it('BUG missing detail: pages that exist only in the longer file are listed in the differences', async () => {
    const res = await comparePdfs(f(await makePdf({ pages: 1 })), f(await makePdf({ pages: 3 })));
    expect(res.textDifferences.map((d) => d.page)).toEqual(expect.arrayContaining([2, 3]));
  });

  it('BUG wrong-output: two completely different SCANNED (image-only) PDFs are NOT reported as identical ("" === "" today)', async () => {
    const scan = async (color: { r: number; g: number; b: number }) => {
      const doc = await PDFDocument.create();
      const img = await doc.embedPng(await makePng(400, 560, color));
      doc.addPage(A4).drawImage(img, { x: 0, y: 0, width: A4[0], height: A4[1] });
      return doc.save();
    };
    const res = await comparePdfs(f(await scan({ r: 255, g: 0, b: 0 })), f(await scan({ r: 0, g: 0, b: 255 })));
    // Either "not identical", or an explicit statement that nothing could be compared - never a clean "identical: true".
    const hedged = /no text|image|scan|cannot|unable/i.test(JSON.stringify(res));
    expect(res.identical === false || hedged).toBe(true);
  });
});
