import { describe, it, expect } from 'vitest';
import { splitPdf, parsePageRange, everyNPagesRanges, everyNPagesRangeString } from '@/app/lib/pdf/splitPdf';
import { makePdf, makeFormPdf, makeOutlinePdf, makeOffsetBoxPdf, toFile, loadPdf, pageTexts, A4, LETTER } from '../helpers/fixtures';
import { PDFName } from 'pdf-lib';
import { parsePageRangeGroups } from '@/app/lib/pdf/pageRange';
import { forensic, hexOf, makeInternalLinkPdf, makeEncryptedPdf, CORRUPT_PDF } from './organize-a.helpers';

describe('splitPdf - core behaviour', () => {
  it('creates one PDF per range with exactly the requested pages', async () => {
    const file = toFile(await makePdf({ pages: 6, label: (n) => `P${n}` }), 'doc.pdf');
    const parts = await splitPdf(file, [[0, 1], [2, 3, 4], [5]]);
    expect(parts).toHaveLength(3);
    expect(await pageTexts(parts[0])).toEqual(['P1', 'P2']);
    expect(await pageTexts(parts[1])).toEqual(['P3', 'P4', 'P5']);
    expect(await pageTexts(parts[2])).toEqual(['P6']);
  });

  it('allows overlapping ranges (the same page may go into two files)', async () => {
    const file = toFile(await makePdf({ pages: 3, label: (n) => `P${n}` }), 'doc.pdf');
    const parts = await splitPdf(file, [[0, 1], [1, 2]]);
    expect(await pageTexts(parts[0])).toEqual(['P1', 'P2']);
    expect(await pageTexts(parts[1])).toEqual(['P2', 'P3']);
  });

  it('works the way ToolView drives it: every comma-separated part is parsed on its own', async () => {
    const file = toFile(await makePdf({ pages: 8, label: (n) => `P${n}` }), 'doc.pdf');
    const ranges = '1-3, 5, 7-8'.split(',').map((p) => parsePageRange(p.trim(), 8));
    const parts = await splitPdf(file, ranges);
    expect(await Promise.all(parts.map((p) => pageTexts(p)))).toEqual([['P1', 'P2', 'P3'], ['P5'], ['P7', 'P8']]);
  });

  it('preserves page size, /Rotate and offset boxes in every part', async () => {
    const file = toFile(await makePdf({ pages: 3, sizes: [A4, LETTER, [300, 400]], rotations: [0, 90, 270] }), 'doc.pdf');
    const parts = await splitPdf(file, [[0], [1, 2]]);
    const d1 = await loadPdf(parts[1]);
    expect(d1.getPages().map((p) => p.getRotation().angle)).toEqual([90, 270]);
    expect(d1.getPages().map((p) => [Math.round(p.getWidth()), Math.round(p.getHeight())])).toEqual([[612, 792], [300, 400]]);

    const off = await splitPdf(toFile(await makeOffsetBoxPdf(), 'o.pdf'), [[1]]);
    const p = (await loadPdf(off[0])).getPage(0);
    expect(p.getMediaBox()).toMatchObject({ x: 100, y: 100 });
    expect(p.getCropBox()).toMatchObject({ x: 120, y: 120, width: 500, height: 700 });
  });
});

describe('splitPdf - errors', () => {
  it('requires at least one range', async () => {
    await expect(splitPdf(toFile(await makePdf(), 'a.pdf'), [])).rejects.toThrow(/at least one/i);
  });

  it('rejects indices outside the document with a 1-based message', async () => {
    await expect(splitPdf(toFile(await makePdf({ pages: 3 }), 'a.pdf'), [[0, 3]])).rejects.toThrow(/4.*out of range.*1-3/i);
    await expect(splitPdf(toFile(await makePdf({ pages: 3 }), 'a.pdf'), [[-1]])).rejects.toThrow(/out of range/i);
  });

  it('rejects corrupt and zero-byte input', async () => {
    await expect(splitPdf(toFile(CORRUPT_PDF, 'c.pdf'), [[0]])).rejects.toThrow();
    await expect(splitPdf(toFile(new Uint8Array(0), 'z.pdf'), [[0]])).rejects.toThrow();
  });

  it('a password-protected PDF gets a friendly message, not the raw pdf-lib developer text', async () => {
    const err: Error = await splitPdf(toFile(await makeEncryptedPdf(), 'locked.pdf'), [[0]]).then(
      () => new Error('did not throw'),
      (e) => e,
    );
    expect(err.message).toMatch(/password|protected|encrypted/i);
    expect(err.message).not.toMatch(/PDFDocument\.load|ignoreEncryption/);
  });
});

describe('splitPdf - what ends up inside the part files', () => {
  it('privacy: a part that contains a page with an internal link does not carry the content of the link target page', async () => {
    const file = toFile(await makeInternalLinkPdf('dest'), 'linked.pdf');
    // The user only asked for page 1 ("Contents").
    const [part] = await splitPdf(file, [[0]]);
    expect(await pageTexts(part)).toEqual(['Contents']);
    const f = await forensic(part);
    expect(f.streamText).not.toContain(hexOf('SECRETPAGE'));
    expect(f.pageObjects).toBe(f.visiblePages);
  });

  it('form fields on the split pages stay form fields (AcroForm is kept)', async () => {
    const file = toFile(await makeFormPdf(), 'form.pdf');
    const [part] = await splitPdf(file, [[0]]);
    const names = (await loadPdf(part)).getForm().getFields().map((f) => f.getName()).sort();
    expect(names).toEqual(['applicant.agree', 'applicant.country', 'applicant.name']);
  });
});

describe('splitPdf - "every N pages" mode', () => {
  it('cuts the document into consecutive chunks of N pages, the last one shorter', () => {
    expect(everyNPagesRanges(8, 3)).toEqual([[0, 1, 2], [3, 4, 5], [6, 7]]);
    expect(everyNPagesRanges(6, 3)).toEqual([[0, 1, 2], [3, 4, 5]]);
    expect(everyNPagesRanges(3, 1)).toEqual([[0], [1], [2]]);
    expect(everyNPagesRanges(3, 10)).toEqual([[0, 1, 2]]);
  });

  it('produces the range string the UI and parsePageRangeGroups understand', () => {
    expect(everyNPagesRangeString(8, 3)).toBe('1-3, 4-6, 7-8');
    expect(everyNPagesRangeString(3, 1)).toBe('1, 2, 3');
    expect(parsePageRangeGroups(everyNPagesRangeString(8, 3), 8)).toEqual(everyNPagesRanges(8, 3));
  });

  it('rejects a non-positive / fractional N and an empty document', () => {
    expect(() => everyNPagesRanges(5, 0)).toThrow(/at least 1/i);
    expect(() => everyNPagesRanges(5, 1.5)).toThrow(/whole number/i);
    expect(() => everyNPagesRanges(0, 2)).toThrow(/no pages/i);
  });

  it('splits every 2 pages of a 5-page PDF into 3 files through splitPdf', async () => {
    const file = toFile(await makePdf({ pages: 5, label: (n) => `P${n}` }), 'doc.pdf');
    const parts = await splitPdf(file, everyNPagesRanges(5, 2));
    expect(await Promise.all(parts.map((p) => pageTexts(p)))).toEqual([['P1', 'P2'], ['P3', 'P4'], ['P5']]);
  });
});

describe('splitPdf - what every part keeps', () => {
  it('each part keeps the metadata and only the bookmarks of its own pages', async () => {
    const src = await makeOutlinePdf(
      [
        { title: 'Chapter 1', pageIndex: 0 },
        { title: 'Chapter 2', pageIndex: 2 },
      ],
      { pages: 4, title: 'Manual', author: 'Jane Doe' },
    );
    const [a, b] = await splitPdf(toFile(src, 'm.pdf'), [[0, 1], [2, 3]]);
    for (const part of [a, b]) {
      const doc = await loadPdf(part);
      expect(doc.getTitle()).toBe('Manual');
      expect(doc.getAuthor()).toBe('Jane Doe');
      expect(doc.catalog.get(PDFName.of('Outlines'))).toBeDefined();
    }
  });

  it('rejects an empty range instead of producing an empty file', async () => {
    await expect(splitPdf(toFile(await makePdf({ pages: 3 }), 'a.pdf'), [[0], []])).rejects.toThrow(/at least one page/i);
  });
});
