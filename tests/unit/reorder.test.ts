/**
 * reorderPages lib (the reorder logic used to live inside ToolView and rebuilt the document with
 * one copyPages() call per page). The tool promises "formatting, images and text fidelity stay
 * untouched", so document-level data and shared resources must survive.
 */
import { describe, it, expect } from 'vitest';
import sharp from 'sharp';
import crypto from 'node:crypto';
import { PDFDocument, PDFName, PDFDict, PDFArray, PDFRef } from 'pdf-lib';
import { reorderPages } from '@/app/lib/pdf/reorderPages';
import { countOrphanPages } from '@/app/lib/pdf/pageOps';
import {
  makePdf,
  makePdfDoc,
  makeOutlinePdf,
  makeFormPdf,
  makeAnnotatedPdf,
  makeDirtyPdf,
  toFile,
  loadPdf,
  pageTexts,
  A4,
  LETTER,
} from '../helpers/fixtures';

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

/** 3 pages; page 1 carries a link annotation whose /Dest is page 3. */
async function makeInternalLinkPdf(): Promise<Uint8Array> {
  const doc = await makePdfDoc({ pages: 3 });
  const pages = doc.getPages();
  const link = doc.context.obj({
    Type: 'Annot',
    Subtype: 'Link',
    Rect: [50, 700, 250, 720],
    Border: [0, 0, 0],
    Dest: [pages[2].ref, PDFName.of('Fit')],
  });
  pages[0].node.set(PDFName.of('Annots'), doc.context.obj([doc.context.register(link)]));
  return doc.save();
}

describe('reorderPages (lib)', () => {
  it('puts the pages into the requested order; size and rotation travel with the page', async () => {
    const src = await makePdf({ pages: 4, sizes: [A4, LETTER, A4, [300, 500]], rotations: [0, 90, 0, 0] });
    const out = await reorderPages(toFile(src, 'in.pdf'), [3, 0, 1, 2]);
    expect(await pageTexts(out)).toEqual(['Page 4', 'Page 1', 'Page 2', 'Page 3']);
    const pages = (await loadPdf(out)).getPages();
    expect([pages[0].getWidth(), pages[0].getHeight()]).toEqual([300, 500]);
    expect([pages[2].getWidth(), pages[2].getHeight()]).toEqual(LETTER);
    expect(pages.map((p) => p.getRotation().angle)).toEqual([0, 0, 90, 0]);
    expect(await countOrphanPages(out)).toBe(0);
  });

  it('identity order and a single page come back unchanged', async () => {
    const out = await reorderPages(toFile(await makePdf({ pages: 3 }), 'in.pdf'), [0, 1, 2]);
    expect(await pageTexts(out)).toEqual(['Page 1', 'Page 2', 'Page 3']);
    const one = await reorderPages(toFile(await makePdf({ pages: 1 }), 'one.pdf'), [0]);
    expect(await pageTexts(one)).toEqual(['Page 1']);
  });

  it('keeps annotations on the moved page', async () => {
    const src = await makeAnnotatedPdf(); // 2 pages, 3 annots on page 1
    const out = await reorderPages(toFile(src, 'in.pdf'), [1, 0]);
    expect((await loadPdf(out)).getPage(1).node.Annots()?.size()).toBe(3);
  });

  it('rejects an order that is not a permutation of the pages', async () => {
    const file = toFile(await makePdf({ pages: 3 }), 'in.pdf');
    await expect(reorderPages(file, [])).rejects.toThrow(/arrange/i);
    await expect(reorderPages(file, [0, 1])).rejects.toThrow(/lists 2 pages/);
    await expect(reorderPages(file, [0, 1, 1])).rejects.toThrow(/exactly once/);
    await expect(reorderPages(file, [0, 1, 3])).rejects.toThrow(/exactly once/);
  });

  it('rejects corrupt / zero-byte / encrypted input with a user-facing message', async () => {
    await expect(reorderPages(toFile(new Uint8Array(0), 'empty.pdf'), [0])).rejects.toThrow(/empty/i);
    await expect(reorderPages(toFile('not a pdf', 'fake.pdf'), [0])).rejects.toThrow(/not a PDF/i);
  });

  it('keeps bookmarks, metadata, the AcroForm and attachments', async () => {
    const outlined = await makeOutlinePdf(
      [
        { title: 'Chapter 1', pageIndex: 0 },
        { title: 'Chapter 3', pageIndex: 2 },
      ],
      { pages: 3, title: 'Quarterly Report', author: 'Jane Doe' },
    );
    const out = await loadPdf(await reorderPages(toFile(outlined, 'in.pdf'), [0, 2, 1]));
    expect(outlineTitles(out)).toEqual(['Chapter 1', 'Chapter 3']);
    expect(out.getTitle()).toBe('Quarterly Report');
    expect(out.getAuthor()).toBe('Jane Doe');

    const form = await loadPdf(await reorderPages(toFile(await makeFormPdf(), 'form.pdf'), [1, 0]));
    expect(form.getForm().getFields().map((f) => f.getName()).sort()).toEqual([
      'applicant.agree',
      'applicant.country',
      'applicant.name',
    ]);

    const dirty = await loadPdf(await reorderPages(toFile(await makeDirtyPdf(), 'dirty.pdf'), [1, 0]));
    const names = dirty.catalog.lookupMaybe(PDFName.of('Names'), PDFDict);
    expect(!!names?.lookupMaybe(PDFName.of('EmbeddedFiles'), PDFDict)).toBe(true);
  });

  it('internal links keep pointing at the same page after the move', async () => {
    const out = await loadPdf(await reorderPages(toFile(await makeInternalLinkPdf(), 'in.pdf'), [0, 2, 1]));
    const pages = out.getPages();
    const dest = pages[0].node.Annots()!.lookup(0, PDFDict).lookup(PDFName.of('Dest'), PDFArray);
    const idx = pages.findIndex((p) => p.ref === (dest.get(0) as PDFRef));
    expect(idx).toBe(1); // old page 3 now sits at index 1
  });

  it('does not duplicate resources shared between pages (file size stays close to the input)', async () => {
    const noise = crypto.randomBytes(400 * 400 * 3);
    const jpg = await sharp(noise, { raw: { width: 400, height: 400, channels: 3 } }).jpeg({ quality: 90 }).toBuffer();
    const doc = await makePdfDoc({ pages: 10 });
    const img = await doc.embedJpg(jpg);
    for (const p of doc.getPages()) p.drawImage(img, { x: 50, y: 300, width: 200, height: 200 });
    const src = await doc.save();
    const out = await reorderPages(toFile(src, 'in.pdf'), [1, 0, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect((await loadPdf(out)).getPageCount()).toBe(10);
    expect(out.length).toBeLessThan(src.length * 1.5);
  });
});
