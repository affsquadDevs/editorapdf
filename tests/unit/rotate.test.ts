import { describe, it, expect } from 'vitest';
import sharp from 'sharp';
import crypto from 'node:crypto';
import { PDFDocument, PDFName, PDFDict, PDFNumber } from 'pdf-lib';
import { rotatePages } from '@/app/lib/pdf/rotatePages';
import {
  makePdf,
  makePdfDoc,
  makeOutlinePdf,
  makeFormPdf,
  makeAnnotatedPdf,
  makeDirtyPdf,
  makeOffsetBoxPdf,
  toFile,
  loadPdf,
  pageTexts,
  A4,
  LETTER,
} from '../helpers/fixtures';

const rotationsOf = async (bytes: Uint8Array) =>
  (await loadPdf(bytes)).getPages().map((p) => p.getRotation().angle);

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

describe('rotatePages (lib)', () => {
  it('rotates only the requested pages and keeps every page, its text and its size', async () => {
    const src = await makePdf({ pages: 4, sizes: [A4, LETTER, A4, [300, 500]] });
    const out = await rotatePages(toFile(src, 'in.pdf'), { 2: 90, 4: 270 });
    expect(await rotationsOf(out)).toEqual([0, 90, 0, 270]);
    expect(await pageTexts(out)).toEqual(['Page 1', 'Page 2', 'Page 3', 'Page 4']);
    const sizes = (await loadPdf(out)).getPages().map((p) => [p.getWidth(), p.getHeight()]);
    expect(sizes[0]).toEqual([A4[0], A4[1]]);
    expect(sizes[1]).toEqual([LETTER[0], LETTER[1]]);
    expect(sizes[3]).toEqual([300, 500]);
  });

  it('is additive to an existing /Rotate (90+90=180, 270+180=90, 180+180=0, 90+270=0)', async () => {
    const src = await makePdf({ pages: 4, rotations: [90, 270, 180, 90] });
    const out = await rotatePages(toFile(src, 'in.pdf'), { 1: 90, 2: 180, 3: 180, 4: 270 });
    expect(await rotationsOf(out)).toEqual([180, 90, 0, 0]);
  });

  it('is additive to a /Rotate inherited from the parent /Pages node', async () => {
    const doc = await makePdfDoc({ pages: 2 });
    doc.catalog.Pages().set(PDFName.of('Rotate'), PDFNumber.of(90));
    const src = await doc.save();
    expect(await rotationsOf(src)).toEqual([90, 90]);
    const out = await rotatePages(toFile(src, 'in.pdf'), { 1: 90 });
    expect(await rotationsOf(out)).toEqual([180, 90]);
  });

  it('a rotation of 0 leaves the page untouched', async () => {
    const src = await makePdf({ pages: 2, rotations: [90, 0] });
    const out = await rotatePages(toFile(src, 'in.pdf'), { 1: 0, 2: 180 });
    expect(await rotationsOf(out)).toEqual([90, 180]);
  });

  it('works on a single-page PDF', async () => {
    const out = await rotatePages(toFile(await makePdf({ pages: 1 }), 'in.pdf'), { 1: 180 });
    expect(await rotationsOf(out)).toEqual([180]);
  });

  it('keeps an offset MediaBox / CropBox intact', async () => {
    const out = await rotatePages(toFile(await makeOffsetBoxPdf(), 'in.pdf'), { 1: 90 });
    const page = (await loadPdf(out)).getPage(0);
    expect(page.getMediaBox()).toEqual({ x: 100, y: 100, width: 595.28, height: 841.89 });
    expect(page.getCropBox()).toEqual({ x: 120, y: 120, width: 500, height: 700 });
    expect(page.getRotation().angle).toBe(90);
  });

  it('keeps page annotations (link / note / highlight)', async () => {
    const out = await rotatePages(toFile(await makeAnnotatedPdf(), 'in.pdf'), { 1: 90 });
    const annots = (await loadPdf(out)).getPage(0).node.Annots();
    expect(annots?.size()).toBe(3);
  });

  it('rejects an empty rotation map, bad page numbers and bad angles', async () => {
    const file = toFile(await makePdf({ pages: 2 }), 'in.pdf');
    await expect(rotatePages(file, {})).rejects.toThrow(/at least one page/i);
    await expect(rotatePages(file, { 3: 90 })).rejects.toThrow(/Invalid page number/);
    await expect(rotatePages(file, { 0: 90 })).rejects.toThrow(/Invalid page number/);
    await expect(rotatePages(file, { 1: 45 })).rejects.toThrow(/Invalid rotation angle/);
  });

  it('rejects corrupt / zero-byte / non-PDF input instead of producing output', async () => {
    await expect(rotatePages(toFile(new Uint8Array(0), 'empty.pdf'), { 1: 90 })).rejects.toThrow();
    await expect(rotatePages(toFile('this is not a pdf', 'fake.pdf'), { 1: 90 })).rejects.toThrow();
  });

  // ---- content that must survive a rotation (the tool only promises to change orientation) ----

  it('rotating a page must not strip the document outline (bookmarks)', async () => {
    const src = await makeOutlinePdf(
      [
        { title: 'Chapter 1', pageIndex: 0 },
        { title: 'Chapter 2', pageIndex: 2 },
      ],
      { pages: 3 },
    );
    expect(outlineTitles(await loadPdf(src))).toEqual(['Chapter 1', 'Chapter 2']);
    const out = await rotatePages(toFile(src, 'in.pdf'), { 1: 90 });
    expect(outlineTitles(await loadPdf(out))).toEqual(['Chapter 1', 'Chapter 2']);
  });

  it('rotating a page must not strip document metadata (title / author)', async () => {
    const src = await makePdf({ pages: 2, title: 'Quarterly Report', author: 'Jane Doe' });
    const out = await rotatePages(toFile(src, 'in.pdf'), { 1: 90 });
    const doc = await loadPdf(out);
    expect(doc.getTitle()).toBe('Quarterly Report');
    expect(doc.getAuthor()).toBe('Jane Doe');
  });

  it('rotating a page must keep the AcroForm (fillable fields stay fillable)', async () => {
    const out = await rotatePages(toFile(await makeFormPdf(), 'in.pdf'), { 2: 90 });
    const names = (await loadPdf(out)).getForm().getFields().map((f) => f.getName()).sort();
    expect(names).toEqual(['applicant.agree', 'applicant.country', 'applicant.name']);
  });

  it('rotating a page must not drop embedded file attachments', async () => {
    const src = await makeDirtyPdf(); // carries hidden.txt as an embedded file
    const hasAttachment = (doc: PDFDocument) => {
      const names = doc.catalog.lookupMaybe(PDFName.of('Names'), PDFDict);
      return !!names?.lookupMaybe(PDFName.of('EmbeddedFiles'), PDFDict);
    };
    expect(hasAttachment(await loadPdf(src))).toBe(true);
    const out = await rotatePages(toFile(src, 'in.pdf'), { 1: 90 });
    expect(hasAttachment(await loadPdf(out))).toBe(true);
  });

  it('output size must stay close to the input when pages share resources', async () => {
    // 10 pages that all draw the SAME embedded image (think: logo / letterhead / embedded font).
    const noise = crypto.randomBytes(400 * 400 * 3);
    const jpg = await sharp(noise, { raw: { width: 400, height: 400, channels: 3 } }).jpeg({ quality: 90 }).toBuffer();
    const doc = await makePdfDoc({ pages: 10 });
    const img = await doc.embedJpg(jpg);
    for (const p of doc.getPages()) p.drawImage(img, { x: 50, y: 300, width: 200, height: 200 });
    const src = await doc.save();

    const out = await rotatePages(toFile(src, 'in.pdf'), { 1: 90 });
    expect(await rotationsOf(out)).toEqual([90, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    // generous allowance: 1.5x. Currently ~10x (135 KB -> 1.3 MB).
    expect(out.length).toBeLessThan(src.length * 1.5);
  });
});
