import { describe, it, expect } from 'vitest';
import { PDFDocument, PDFName, PDFDict, PDFArray, PDFRef } from 'pdf-lib';
import { reversePageOrder } from '@/app/lib/pdf/reversePageOrder';
import {
  makePdf,
  makeOutlinePdf,
  makeFormPdf,
  makeAnnotatedPdf,
  makeOffsetBoxPdf,
  toFile,
  loadPdf,
  pageTexts,
  A4,
  LETTER,
} from '../helpers/fixtures';

interface Bookmark { title: string; pageIndex: number }

/** Top-level bookmarks with the index of the page they point to in `doc`. */
function bookmarks(doc: PDFDocument): Bookmark[] {
  const outlines = doc.catalog.lookupMaybe(PDFName.of('Outlines'), PDFDict);
  if (!outlines) return [];
  const refs = doc.getPages().map((p) => p.ref);
  const out: Bookmark[] = [];
  let item = outlines.lookupMaybe(PDFName.of('First'), PDFDict);
  while (item) {
    const t: any = item.lookup(PDFName.of('Title'));
    const dest = item.lookupMaybe(PDFName.of('Dest'), PDFArray);
    const target = dest?.get(0);
    out.push({
      title: t?.decodeText ? t.decodeText() : String(t),
      pageIndex: target instanceof PDFRef ? refs.findIndex((r) => r === target) : -1,
    });
    item = item.lookupMaybe(PDFName.of('Next'), PDFDict);
  }
  return out;
}

describe('reversePageOrder (lib)', () => {
  it('reverses the page order', async () => {
    const out = await reversePageOrder(toFile(await makePdf({ pages: 5 }), 'in.pdf'));
    expect(await pageTexts(out)).toEqual(['Page 5', 'Page 4', 'Page 3', 'Page 2', 'Page 1']);
  });

  it('page sizes and rotations travel with their page', async () => {
    const src = await makePdf({ pages: 3, sizes: [A4, LETTER, [300, 500]], rotations: [0, 90, 270] });
    const pages = (await loadPdf(await reversePageOrder(toFile(src, 'in.pdf')))).getPages();
    expect(pages.map((p) => [p.getWidth(), p.getHeight()])).toEqual([[300, 500], LETTER, A4]);
    expect(pages.map((p) => p.getRotation().angle)).toEqual([270, 90, 0]);
  });

  it('a single-page PDF comes back as the same single page', async () => {
    const out = await reversePageOrder(toFile(await makePdf({ pages: 1 }), 'in.pdf'));
    expect(await pageTexts(out)).toEqual(['Page 1']);
  });

  it('reversing twice restores the original order', async () => {
    const once = await reversePageOrder(toFile(await makePdf({ pages: 4 }), 'in.pdf'));
    const twice = await reversePageOrder(toFile(once, 'once.pdf'));
    expect(await pageTexts(twice)).toEqual(['Page 1', 'Page 2', 'Page 3', 'Page 4']);
  });

  it('keeps offset MediaBox / CropBox and annotations', async () => {
    const boxed = (await loadPdf(await reversePageOrder(toFile(await makeOffsetBoxPdf(), 'in.pdf')))).getPage(0);
    expect(boxed.getMediaBox()).toEqual({ x: 100, y: 100, width: 595.28, height: 841.89 });
    expect(boxed.getCropBox()).toEqual({ x: 120, y: 120, width: 500, height: 700 });
    const annotated = await loadPdf(await reversePageOrder(toFile(await makeAnnotatedPdf(), 'in.pdf')));
    expect(annotated.getPage(1).node.Annots()?.size()).toBe(3); // old page 1 is now last
  });

  it('rejects corrupt / zero-byte input', async () => {
    await expect(reversePageOrder(toFile(new Uint8Array(0), 'empty.pdf'))).rejects.toThrow();
    await expect(reversePageOrder(toFile('not a pdf', 'fake.pdf'))).rejects.toThrow();
  });

  it('bookmarks are kept and still point at the same content after the flip', async () => {
    const src = await makeOutlinePdf(
      [
        { title: 'Chapter 1', pageIndex: 0 },
        { title: 'Chapter 3', pageIndex: 2 },
      ],
      { pages: 3 },
    );
    expect(bookmarks(await loadPdf(src))).toEqual([
      { title: 'Chapter 1', pageIndex: 0 },
      { title: 'Chapter 3', pageIndex: 2 },
    ]);
    const out = await reversePageOrder(toFile(src, 'in.pdf'));
    expect(bookmarks(await loadPdf(out))).toEqual([
      { title: 'Chapter 1', pageIndex: 2 },
      { title: 'Chapter 3', pageIndex: 0 },
    ]);
  });

  it('title / author metadata is kept', async () => {
    const src = await makePdf({ pages: 2, title: 'Quarterly Report', author: 'Jane Doe' });
    const doc = await loadPdf(await reversePageOrder(toFile(src, 'in.pdf')));
    expect(doc.getTitle()).toBe('Quarterly Report');
    expect(doc.getAuthor()).toBe('Jane Doe');
  });

  it('the AcroForm is kept (fields stay fillable)', async () => {
    const out = await reversePageOrder(toFile(await makeFormPdf(), 'in.pdf'));
    const names = (await loadPdf(out)).getForm().getFields().map((f) => f.getName()).sort();
    expect(names).toEqual(['applicant.agree', 'applicant.country', 'applicant.name']);
  });
});
