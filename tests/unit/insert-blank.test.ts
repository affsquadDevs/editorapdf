import { describe, it, expect } from 'vitest';
import { PDFDocument, PDFName, PDFDict, PDFPage } from 'pdf-lib';
import { insertBlankPages } from '@/app/lib/pdf/insertBlankPages';
import {
  makePdf,
  makeOutlinePdf,
  makeFormPdf,
  makeOffsetBoxPdf,
  toFile,
  loadPdf,
  pageTexts,
  A4,
  LETTER,
} from '../helpers/fixtures';

const LANDSCAPE: [number, number] = [792, 612];

/** Size the way a viewer shows the page: CropBox (falls back to MediaBox) with /Rotate applied. */
function visibleSize(page: PDFPage): [number, number] {
  const box = page.getCropBox();
  const rot = ((page.getRotation().angle % 360) + 360) % 360;
  const w = Math.round(box.width * 100) / 100;
  const h = Math.round(box.height * 100) / 100;
  return rot === 90 || rot === 270 ? [h, w] : [w, h];
}

function outlineTitles(doc: PDFDocument): string[] {
  const outlines = doc.catalog.lookupMaybe(PDFName.of('Outlines'), PDFDict);
  if (!outlines) return [];
  const titles: string[] = [];
  let item = outlines.lookupMaybe(PDFName.of('First'), PDFDict);
  while (item) {
    const t: any = item.lookup(PDFName.of('Title'));
    titles.push(t?.decodeText ? t.decodeText() : String(t));
    item = item.lookupMaybe(PDFName.of('Next'), PDFDict);
  }
  return titles;
}

describe('insertBlankPages (lib) - positions and counts', () => {
  it("'beginning' puts N blank pages before page 1", async () => {
    const out = await insertBlankPages(toFile(await makePdf({ pages: 3 }), 'in.pdf'), 'beginning', 2);
    expect(await pageTexts(out)).toEqual(['', '', 'Page 1', 'Page 2', 'Page 3']);
  });

  it("'end' appends N blank pages after the last page", async () => {
    const out = await insertBlankPages(toFile(await makePdf({ pages: 3 }), 'in.pdf'), 'end', 2);
    expect(await pageTexts(out)).toEqual(['Page 1', 'Page 2', 'Page 3', '', '']);
  });

  it("'after' N inserts directly after page N (first, middle, last)", async () => {
    const file = toFile(await makePdf({ pages: 3 }), 'in.pdf');
    expect(await pageTexts(await insertBlankPages(file, 'after', 1, 1))).toEqual(['Page 1', '', 'Page 2', 'Page 3']);
    expect(await pageTexts(await insertBlankPages(file, 'after', 2, 2))).toEqual(['Page 1', 'Page 2', '', '', 'Page 3']);
    expect(await pageTexts(await insertBlankPages(file, 'after', 1, 3))).toEqual(['Page 1', 'Page 2', 'Page 3', '']);
  });

  it('works on a single-page PDF and with the maximum of 100 pages', async () => {
    const file = toFile(await makePdf({ pages: 1 }), 'in.pdf');
    const out = await insertBlankPages(file, 'beginning', 100);
    const doc = await loadPdf(out);
    expect(doc.getPageCount()).toBe(101);
    expect((await pageTexts(out))[100]).toBe('Page 1');
  });

  it('blank pages of a uniform document have the same size as its pages', async () => {
    const out = await insertBlankPages(toFile(await makePdf({ pages: 2, size: LETTER }), 'in.pdf'), 'end', 1);
    const blank = (await loadPdf(out)).getPage(2);
    expect([blank.getWidth(), blank.getHeight()]).toEqual(LETTER);
  });

  it('keeps the rotation and size of the original pages', async () => {
    const src = await makePdf({ pages: 2, sizes: [A4, LANDSCAPE], rotations: [90, 0] });
    const out = await insertBlankPages(toFile(src, 'in.pdf'), 'after', 1, 1);
    const pages = (await loadPdf(out)).getPages();
    expect(pages[0].getRotation().angle).toBe(90);
    expect([pages[2].getWidth(), pages[2].getHeight()]).toEqual(LANDSCAPE);
  });

  it('validates count and the "after" page number', async () => {
    const file = toFile(await makePdf({ pages: 3 }), 'in.pdf');
    await expect(insertBlankPages(file, 'end', 0)).rejects.toThrow(/between 1 and 100/);
    await expect(insertBlankPages(file, 'end', 101)).rejects.toThrow(/between 1 and 100/);
    await expect(insertBlankPages(file, 'after', 1, 0)).rejects.toThrow(/between 1 and 3/);
    await expect(insertBlankPages(file, 'after', 1, 4)).rejects.toThrow(/between 1 and 3/);
    await expect(insertBlankPages(file, 'after', 1)).rejects.toThrow(/between 1 and 3/);
  });

  it('rejects corrupt / zero-byte input', async () => {
    await expect(insertBlankPages(toFile(new Uint8Array(0), 'empty.pdf'), 'end', 1)).rejects.toThrow();
    await expect(insertBlankPages(toFile('not a pdf', 'fake.pdf'), 'end', 1)).rejects.toThrow();
  });
});

describe('insertBlankPages (lib) - blank page size / orientation ("takes on the size and orientation of the pages already in your file")', () => {
  it('blank inserted after a landscape page in a mixed-size PDF must match that neighbour, not page 1', async () => {
    // page 1 = A4 portrait, pages 2-3 = Letter landscape
    const src = await makePdf({ pages: 3, sizes: [A4, LANDSCAPE, LANDSCAPE] });
    const out = await insertBlankPages(toFile(src, 'in.pdf'), 'after', 1, 2);
    const blank = (await loadPdf(out)).getPage(2);
    expect(visibleSize(blank)).toEqual(LANDSCAPE);
  });

  it("blank appended at the 'end' of a mixed-size PDF must match the last page, not page 1", async () => {
    const src = await makePdf({ pages: 3, sizes: [A4, LANDSCAPE, LANDSCAPE] });
    const out = await insertBlankPages(toFile(src, 'in.pdf'), 'end', 1);
    const blank = (await loadPdf(out)).getPage(3);
    expect(visibleSize(blank)).toEqual(LANDSCAPE);
  });

  it('blank page in a PDF whose pages are landscape via /Rotate 90 must also display landscape', async () => {
    // Very common for scans: portrait MediaBox + /Rotate 90 => displayed landscape.
    const src = await makePdf({ pages: 2, rotations: [90, 90] });
    const srcVisible = visibleSize((await loadPdf(src)).getPage(0));
    expect(srcVisible).toEqual([841.89, 595.28]);
    const out = await insertBlankPages(toFile(src, 'in.pdf'), 'end', 1);
    const blank = (await loadPdf(out)).getPage(2);
    expect(visibleSize(blank)).toEqual(srcVisible);
  });

  it('blank page must match the visible (CropBox) size of cropped pages', async () => {
    const src = await makeOffsetBoxPdf(); // MediaBox 595x842 @100,100, CropBox 500x700
    expect(visibleSize((await loadPdf(src)).getPage(0))).toEqual([500, 700]);
    const out = await insertBlankPages(toFile(src, 'in.pdf'), 'end', 1);
    const blank = (await loadPdf(out)).getPage(2);
    expect(visibleSize(blank)).toEqual([500, 700]);
  });
});

describe('insertBlankPages (lib) - document-level data must survive', () => {
  it('bookmarks are kept (and still point at the same content)', async () => {
    const src = await makeOutlinePdf(
      [
        { title: 'Chapter 1', pageIndex: 0 },
        { title: 'Chapter 2', pageIndex: 1 },
      ],
      { pages: 2 },
    );
    const out = await insertBlankPages(toFile(src, 'in.pdf'), 'beginning', 1);
    expect(outlineTitles(await loadPdf(out))).toEqual(['Chapter 1', 'Chapter 2']);
  });

  it('title / author metadata is kept', async () => {
    const src = await makePdf({ pages: 2, title: 'Quarterly Report', author: 'Jane Doe' });
    const doc = await loadPdf(await insertBlankPages(toFile(src, 'in.pdf'), 'end', 1));
    expect(doc.getTitle()).toBe('Quarterly Report');
    expect(doc.getAuthor()).toBe('Jane Doe');
  });

  it('the AcroForm is kept (fields stay fillable)', async () => {
    const out = await insertBlankPages(toFile(await makeFormPdf(), 'in.pdf'), 'end', 1);
    const names = (await loadPdf(out)).getForm().getFields().map((f) => f.getName()).sort();
    expect(names).toEqual(['applicant.agree', 'applicant.country', 'applicant.name']);
  });
});
