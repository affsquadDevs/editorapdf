/**
 * Group "organize-b" (rotate / insert-blank / duplicate-pages / reverse-order):
 * internal "go to page" links (table of contents, cross references) must keep pointing at a real
 * page of the output. All four libs rebuild the document with PDFDocument.create() + copyPages(),
 * which leaves every internal link pointing at an orphan copy of the target page that is not in
 * the page tree -> the link is dead in every viewer.
 */
import { describe, it, expect } from 'vitest';
import { PDFName, PDFArray, PDFDict, PDFRef } from 'pdf-lib';
import { rotatePages } from '@/app/lib/pdf/rotatePages';
import { insertBlankPages } from '@/app/lib/pdf/insertBlankPages';
import { duplicatePages } from '@/app/lib/pdf/duplicatePages';
import { reversePageOrder } from '@/app/lib/pdf/reversePageOrder';
import { makePdfDoc, toFile, loadPdf, pageTexts } from '../helpers/fixtures';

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

/** Text label ("Page N") of the page the first link annotation of the document jumps to, or null if it is dead. */
async function linkTargetLabel(bytes: Uint8Array): Promise<string | null> {
  const doc = await loadPdf(bytes);
  const pages = doc.getPages();
  for (const p of pages) {
    const annots = p.node.Annots();
    if (!annots || annots.size() === 0) continue;
    const dest = annots.lookup(0, PDFDict).lookup(PDFName.of('Dest'), PDFArray);
    const target = dest.get(0) as PDFRef;
    const idx = pages.findIndex((x) => x.ref === target);
    if (idx === -1) return null;
    // identify the target by its content: fixtures label pages "Page N"
    return (await pageTexts(bytes))[idx];
  }
  throw new Error('no link annotation found in output');
}

describe('organize-b: internal page links survive', () => {
  it('fixture sanity: the source link points at "Page 3"', async () => {
    expect(await linkTargetLabel(await makeInternalLinkPdf())).toBe('Page 3');
  });

  it('rotate: link to page 3 still works after rotating page 2', async () => {
    const out = await rotatePages(toFile(await makeInternalLinkPdf(), 'in.pdf'), { 2: 90 });
    expect(await linkTargetLabel(out)).toBe('Page 3');
  });

  it('reverse-order: link still jumps to the "Page 3" content after the flip', async () => {
    const out = await reversePageOrder(toFile(await makeInternalLinkPdf(), 'in.pdf'));
    expect(await linkTargetLabel(out)).toBe('Page 3');
  });

  it('insert-blank: link still jumps to "Page 3" after a blank page was added in front', async () => {
    const out = await insertBlankPages(toFile(await makeInternalLinkPdf(), 'in.pdf'), 'beginning', 1);
    expect(await linkTargetLabel(out)).toBe('Page 3');
  });

  it('duplicate-pages: link on the original page still jumps to "Page 3"', async () => {
    const out = await duplicatePages(toFile(await makeInternalLinkPdf(), 'in.pdf'), '2', 1);
    const doc = await loadPdf(out);
    const pages = doc.getPages();
    const dest = pages[0].node.Annots()!.lookup(0, PDFDict).lookup(PDFName.of('Dest'), PDFArray);
    const idx = pages.findIndex((x) => x.ref === (dest.get(0) as PDFRef));
    // output order is 1,2,2,3 -> the link must land on index 3
    expect(idx).toBe(3);
  });
});
