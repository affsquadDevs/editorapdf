import { describe, it, expect } from 'vitest';
import { PDFDocument, PDFName, PDFDict, PDFArray, PDFRawStream, decodePDFRawStream, degrees } from 'pdf-lib';
import { duplicatePages } from '@/app/lib/pdf/duplicatePages';
import {
  makePdf,
  makeOutlinePdf,
  makeFormPdf,
  makeAnnotatedPdf,
  toFile,
  loadPdf,
  A4,
  LETTER,
} from '../helpers/fixtures';

/**
 * Text drawn on every page, read straight from the content streams with pdf-lib
 * (independent of pdf.js, whose acceptance of the output is asserted by dedicated tests below).
 */
async function pageLabels(bytes: Uint8Array): Promise<string[]> {
  const doc = await loadPdf(bytes);
  return doc.getPages().map((page) => {
    const contents = page.node.Contents();
    const streams = contents instanceof PDFArray ? contents.asArray().map((r) => doc.context.lookup(r)) : [contents];
    let raw = '';
    for (const st of streams) {
      if (st instanceof PDFRawStream) raw += Buffer.from(decodePDFRawStream(st).decode()).toString('latin1');
    }
    return [...raw.matchAll(/<([0-9A-Fa-f]+)>\s*Tj/g)].map((m) => Buffer.from(m[1], 'hex').toString('latin1')).join(' ');
  });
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

describe('duplicatePages (lib)', () => {
  it('puts one copy directly after each selected original', async () => {
    const out = await duplicatePages(toFile(await makePdf({ pages: 4 }), 'in.pdf'), '2, 4', 1);
    expect(await pageLabels(out)).toEqual(['Page 1', 'Page 2', 'Page 2', 'Page 3', 'Page 4', 'Page 4']);
  });

  it('honours the number of copies (3 copies of pages 1-2)', async () => {
    const out = await duplicatePages(toFile(await makePdf({ pages: 3 }), 'in.pdf'), '1-2', 3);
    expect(await pageLabels(out)).toEqual([
      'Page 1', 'Page 1', 'Page 1', 'Page 1',
      'Page 2', 'Page 2', 'Page 2', 'Page 2',
      'Page 3',
    ]);
  });

  it('copies keep the size and rotation of their original', async () => {
    const src = await makePdf({ pages: 2, sizes: [A4, LETTER], rotations: [0, 90] });
    const out = await duplicatePages(toFile(src, 'in.pdf'), '2', 1);
    const pages = (await loadPdf(out)).getPages();
    expect(pages).toHaveLength(3);
    expect([pages[2].getWidth(), pages[2].getHeight()]).toEqual(LETTER);
    expect(pages[2].getRotation().angle).toBe(90);
  });

  it('works on a single-page PDF with the maximum of 10 copies', async () => {
    const out = await duplicatePages(toFile(await makePdf({ pages: 1 }), 'in.pdf'), '1', 10);
    expect((await loadPdf(out)).getPageCount()).toBe(11);
  });

  it('a page listed twice is still only duplicated once per copy', async () => {
    const out = await duplicatePages(toFile(await makePdf({ pages: 2 }), 'in.pdf'), '1, 1, 1-1', 1);
    expect(await pageLabels(out)).toEqual(['Page 1', 'Page 1', 'Page 2']);
  });

  it('validates the range string and the copies count', async () => {
    const file = toFile(await makePdf({ pages: 3 }), 'in.pdf');
    await expect(duplicatePages(file, '   ', 1)).rejects.toThrow(/specify which pages/i);
    await expect(duplicatePages(file, '1', 0)).rejects.toThrow(/between 1 and 10/);
    await expect(duplicatePages(file, '1', 11)).rejects.toThrow(/between 1 and 10/);
    await expect(duplicatePages(file, 'abc', 1)).rejects.toThrow(/Invalid page number/);
    await expect(duplicatePages(file, '3-1', 1)).rejects.toThrow(/Invalid range/);
  });

  it('rejects corrupt / zero-byte input', async () => {
    await expect(duplicatePages(toFile(new Uint8Array(0), 'empty.pdf'), '1', 1)).rejects.toThrow();
    await expect(duplicatePages(toFile('not a pdf', 'fake.pdf'), '1', 1)).rejects.toThrow();
  });

  it('keeps annotations on the original and on the copy', async () => {
    const out = await duplicatePages(toFile(await makeAnnotatedPdf(), 'in.pdf'), '1', 1);
    const pages = (await loadPdf(out)).getPages();
    expect(pages[0].node.Annots()?.size()).toBe(3);
    expect(pages[1].node.Annots()?.size()).toBe(3);
  });
});

describe('duplicatePages (lib) - the copies must be real, independent pages', () => {
  it('every page of the output must be its own page object', async () => {
    const out = await duplicatePages(toFile(await makePdf({ pages: 2 }), 'in.pdf'), '1', 2);
    const pages = (await loadPdf(out)).getPages();
    expect(pages).toHaveLength(4);
    const refs = pages.map((p) => p.ref.toString());
    expect(new Set(refs).size).toBe(refs.length);
  });

  it('editing the copy (e.g. rotating it afterwards) must not change the original', async () => {
    const out = await duplicatePages(toFile(await makePdf({ pages: 2 }), 'in.pdf'), '1', 1);
    const doc = await loadPdf(out);
    doc.getPages()[1].setRotation(degrees(90)); // rotate only the duplicate
    const reloaded = await loadPdf(await doc.save());
    expect(reloaded.getPages().map((p) => p.getRotation().angle)).toEqual([0, 90, 0]);
  });

  it('pdf.js (Firefox viewer + every preview on this site) must see ALL pages when the LAST page was duplicated', async () => {
    // 4 pages, duplicate 2 and 4 -> 6 pages. pdf.js currently reports 3 pages and errors on the 3rd
    // ("Pages tree contains circular reference") because the same page object is listed twice in /Kids.
    const out = await duplicatePages(toFile(await makePdf({ pages: 4 }), 'in.pdf'), '2, 4', 1);
    const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.js');
    const lib = pdfjs.getDocument ? pdfjs : pdfjs.default;
    const doc = await lib.getDocument({ data: new Uint8Array(out), verbosity: 0 }).promise;
    expect(doc.numPages).toBe(6);
    const texts: string[] = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      texts.push((await page.getTextContent()).items.map((it: any) => it.str).join(''));
    }
    expect(texts).toEqual(['Page 1', 'Page 2', 'Page 2', 'Page 3', 'Page 4', 'Page 4']);
    await doc.destroy();
  });

  it('pdf.js must see all 2N pages after "Select all" on a multi-page PDF', async () => {
    // Added by the verifier. pdf.js 3.11 only survives a repeated ref when it is a copy of source page 1
    // (checkFirstPage warms its kid-count cache), so a 1-page PDF works, but as soon as the LAST /Kids entry
    // repeats any other page the whole tree is re-walked and cut at the FIRST repeated ref.
    const out = await duplicatePages(toFile(await makePdf({ pages: 3 }), 'in.pdf'), '1-3', 1);
    const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.js');
    const lib = pdfjs.getDocument ? pdfjs : pdfjs.default;
    const doc = await lib.getDocument({ data: new Uint8Array(out), verbosity: 0 }).promise;
    expect(doc.numPages).toBe(6);
    const texts: string[] = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      texts.push((await page.getTextContent()).items.map((it: any) => it.str).join(''));
    }
    expect(texts).toEqual(['Page 1', 'Page 1', 'Page 2', 'Page 2', 'Page 3', 'Page 3']);
    await doc.destroy();
  });

  it('guard for the fix: copies must share fonts/images with each other (no per-copy deep copy of resources)', async () => {
    // Added by the verifier. Passes today (the "copies" are the same object). It exists so that the fix
    // does not call copyPages() once per copy: measured 133 KB -> 796 KB for 5 copies that way, versus
    // 266 KB with ONE copyPages(doc, [i, i, i, i, i]) call (distinct page objects, shared resources).
    const sharp = (await import('sharp')).default;
    const crypto = await import('node:crypto');
    const noise = crypto.randomBytes(400 * 400 * 3);
    const jpg = await sharp(noise, { raw: { width: 400, height: 400, channels: 3 } }).jpeg({ quality: 90 }).toBuffer();
    const srcDoc = await PDFDocument.create();
    const img = await srcDoc.embedJpg(jpg);
    for (let i = 0; i < 2; i++) srcDoc.addPage(A4).drawImage(img, { x: 50, y: 300, width: 200, height: 200 });
    const src = await srcDoc.save();
    const out = await duplicatePages(toFile(src, 'in.pdf'), '2', 5);
    expect((await loadPdf(out)).getPageCount()).toBe(7);
    // at most one extra copy of the image, whatever the number of copies
    expect(out.length).toBeLessThan(src.length * 2.5);
  });
});

describe('duplicatePages (lib) - document-level data must survive', () => {
  it('bookmarks are kept', async () => {
    const src = await makeOutlinePdf(
      [
        { title: 'Chapter 1', pageIndex: 0 },
        { title: 'Chapter 2', pageIndex: 1 },
      ],
      { pages: 2 },
    );
    const out = await duplicatePages(toFile(src, 'in.pdf'), '1', 1);
    expect(outlineTitles(await loadPdf(out))).toEqual(['Chapter 1', 'Chapter 2']);
  });

  it('title / author metadata is kept', async () => {
    const src = await makePdf({ pages: 2, title: 'Quarterly Report', author: 'Jane Doe' });
    const doc = await loadPdf(await duplicatePages(toFile(src, 'in.pdf'), '2', 1));
    expect(doc.getTitle()).toBe('Quarterly Report');
    expect(doc.getAuthor()).toBe('Jane Doe');
  });

  it('the AcroForm is kept when a non-form page is duplicated', async () => {
    const out = await duplicatePages(toFile(await makeFormPdf(), 'in.pdf'), '2', 1);
    const names = (await loadPdf(out)).getForm().getFields().map((f) => f.getName()).sort();
    expect(names).toEqual(['applicant.agree', 'applicant.country', 'applicant.name']);
  });
});
