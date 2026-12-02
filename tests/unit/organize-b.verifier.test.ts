/**
 * Adversarial verifier probes for group organize-b (reorder, rotate, insert-blank, duplicate-pages, reverse-order).
 * Part 1 characterises the duplicate-pages pdf.js failure independently of the auditor's tests.
 * Part 2 validates (and finds pitfalls in) the auditor's suggested in-place fix strategies.
 */
import { describe, it, expect } from 'vitest';
import crypto from 'node:crypto';
import sharp from 'sharp';
import { PDFDocument, PDFName, PDFArray, PDFDict, PDFNumber, PDFRef, PDFPageLeaf, degrees } from 'pdf-lib';
import { duplicatePages } from '@/app/lib/pdf/duplicatePages';
import { makePdf, makePdfDoc, makeOutlinePdf, makeFormPdf, toFile, loadPdf, pageTexts } from '../helpers/fixtures';

async function pdfjsInfo(bytes: Uint8Array) {
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.js');
  const lib = pdfjs.getDocument ? pdfjs : pdfjs.default;
  const doc = await lib.getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
  const res: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    try {
      const page = await doc.getPage(i);
      res.push((await page.getTextContent()).items.map((it: any) => it.str).join(''));
    } catch (e: any) {
      res.push('ERR: ' + e.message);
    }
  }
  const n = doc.numPages;
  await doc.destroy();
  return { numPages: n, res };
}

/** 4 pages in a 2-level page tree; MediaBox + Rotate live ONLY on the intermediate nodes (inherited). */
async function makeNestedTreePdf(): Promise<Uint8Array> {
  const doc = await makePdfDoc({ pages: 4, size: [400, 600] });
  const ctx = doc.context;
  const pages = doc.getPages();
  const rootRef = doc.catalog.get(PDFName.of('Pages')) as PDFRef;
  const root = doc.catalog.Pages();
  const mk = (kids: typeof pages, rotate: number) => {
    const ref = ctx.nextRef();
    const node = ctx.obj({ Type: 'Pages', Kids: kids.map((p) => p.ref), Count: kids.length, MediaBox: [0, 0, 400, 600], Rotate: rotate });
    (node as PDFDict).set(PDFName.of('Parent'), rootRef);
    ctx.assign(ref, node);
    kids.forEach((p) => {
      p.node.set(PDFName.of('Parent'), ref);
      p.node.delete(PDFName.of('MediaBox'));
      p.node.delete(PDFName.of('Rotate'));
    });
    return ref;
  };
  const a = mk(pages.slice(0, 2), 0);
  const b = mk(pages.slice(2, 4), 90);
  root.set(PDFName.of('Kids'), ctx.obj([a, b]));
  root.set(PDFName.of('Count'), PDFNumber.of(4));
  return doc.save();
}

async function sharedImagePdf(pages: number): Promise<Uint8Array> {
  const noise = crypto.randomBytes(400 * 400 * 3);
  const jpg = await sharp(noise, { raw: { width: 400, height: 400, channels: 3 } }).jpeg({ quality: 90 }).toBuffer();
  const doc = await makePdfDoc({ pages });
  const img = await doc.embedJpg(jpg);
  for (const p of doc.getPages()) p.drawImage(img, { x: 50, y: 300, width: 200, height: 200 });
  return doc.save();
}

describe('verifier part 1: duplicate-pages output in pdf.js', () => {
  it('characterisation: a duplicate that is NOT the last page / a single-page source happen to work in pdf.js', async () => {
    // (corrects the auditor: a 1-page source is NOT affected; the trigger is "last page of a multi-page source duplicated")
    const a = await pdfjsInfo(await duplicatePages(toFile(await makePdf({ pages: 3 }), 'in.pdf'), '1', 1));
    expect(a.res).toEqual(['Page 1', 'Page 1', 'Page 2', 'Page 3']);
    const b = await pdfjsInfo(await duplicatePages(toFile(await makePdf({ pages: 1 }), 'in.pdf'), '1', 1));
    expect(b.res).toEqual(['Page 1', 'Page 1']);
  });

  it('duplicating the last page -> pdf.js must still read every page', async () => {
    const r = await pdfjsInfo(await duplicatePages(toFile(await makePdf({ pages: 3 }), 'in.pdf'), '3', 1));
    expect(r.res).toEqual(['Page 1', 'Page 2', 'Page 3', 'Page 3']);
  });

  it('"select all" (1-3 of 3) -> pdf.js must see 6 pages', async () => {
    const r = await pdfjsInfo(await duplicatePages(toFile(await makePdf({ pages: 3 }), 'in.pdf'), '1-3', 1));
    expect(r.numPages).toBe(6);
    expect(r.res).toEqual(['Page 1', 'Page 1', 'Page 2', 'Page 2', 'Page 3', 'Page 3']);
  });
});

describe('verifier part 2: suggested fix strategies', () => {
  it('nested fixture sanity', async () => {
    const src = await makeNestedTreePdf();
    expect(await pageTexts(src)).toEqual(['Page 1', 'Page 2', 'Page 3', 'Page 4']);
    const doc = await loadPdf(src);
    expect(doc.getPages().map((p) => p.getRotation().angle)).toEqual([0, 0, 90, 90]);
  });

  it('reorder in place via removePage/addPage WITHOUT materialising inherited attrs -> broken on nested trees', async () => {
    const doc = await loadPdf(await makeNestedTreePdf());
    const pages = doc.getPages();
    const order = [3, 0, 2, 1];
    for (let i = pages.length - 1; i >= 0; i--) doc.removePage(i);
    order.forEach((i) => doc.addPage(pages[i]));
    let problem = '';
    try {
      const out = await loadPdf(await doc.save());
      const rot = out.getPages().map((p) => p.getRotation().angle);
      const w = out.getPages().map((p) => p.getWidth());
      problem = JSON.stringify({ rot, w });
    } catch (e: any) {
      problem = 'THROWS: ' + e.message;
    }
    // pitfall for the fix phase: moving leaves out of their intermediate /Pages node loses inherited MediaBox/Rotate
    expect(problem).toMatch(/THROWS|"w":\[null|NaN/);
  });

  it('reorder in place WITH materialising (auditor recipe): order, rotation, size, bookmarks, pdf.js all OK?', async () => {
    const doc = await loadPdf(await makeNestedTreePdf());
    const pages = doc.getPages();
    for (const p of pages) {
      for (const k of ['Resources', 'MediaBox', 'CropBox', 'Rotate']) {
        if (!p.node.has(PDFName.of(k))) {
          const v = p.node.getInheritableAttribute(PDFName.of(k));
          if (v) p.node.set(PDFName.of(k), v);
        }
      }
    }
    const order = [3, 0, 2, 1];
    for (let i = pages.length - 1; i >= 0; i--) doc.removePage(i);
    order.forEach((i) => doc.addPage(pages[i]));
    const bytes = await doc.save();
    const out = await loadPdf(bytes);
    expect(out.getPageCount()).toBe(4);
    expect(out.getPages().map((p) => p.getRotation().angle)).toEqual([90, 0, 90, 0]);
    expect(out.getPages().map((p) => p.getWidth())).toEqual([400, 400, 400, 400]);
    expect(await pageTexts(bytes)).toEqual(['Page 4', 'Page 1', 'Page 3', 'Page 2']);
    const kids = out.catalog.Pages().lookup(PDFName.of('Kids'), PDFArray);
    expect(kids.size()).toBe(4); // emptied intermediate nodes are gone
  });

  it('rotate in place keeps outline, title, form, and size', async () => {
    const src = await makeOutlinePdf([{ title: 'Chapter 1', pageIndex: 0 }], { pages: 2, title: 'T' });
    const doc = await PDFDocument.load(src);
    doc.getPage(1).setRotation(degrees(90));
    const out = await loadPdf(await doc.save());
    expect(out.getTitle()).toBe('T');
    expect(out.catalog.has(PDFName.of('Outlines'))).toBe(true);
    const f = await PDFDocument.load(await makeFormPdf());
    f.getPage(0).setRotation(degrees(90));
    const fo = await loadPdf(await f.save());
    expect(fo.getForm().getFields().length).toBe(3);
  });

  it('duplicate: size cost of the candidate strategies (1 page with a ~130 KB image, 10 copies)', async () => {
    const src = await sharedImagePdf(1);
    // (a) auditor's in-place recipe: one copyPages call PER copy
    const a = await PDFDocument.load(src);
    for (let c = 0; c < 10; c++) {
      const [copy] = await a.copyPages(a, [0]);
      a.insertPage(1, copy);
    }
    const aBytes = await a.save();
    // (b) in place, ONE copyPages call with the index repeated
    const b = await PDFDocument.load(src);
    const copies = await b.copyPages(b, Array(10).fill(0));
    copies.forEach((cp, i) => b.insertPage(1 + i, cp));
    const bBytes = await b.save();
    const bRefs = (await loadPdf(bBytes)).getPages().map((p) => p.ref.toString());
    // (c) rebuild, ONE copyPages call with repeated indices
    const s = await PDFDocument.load(src);
    const c = await PDFDocument.create();
    (await c.copyPages(s, Array(11).fill(0))).forEach((p) => c.addPage(p));
    const cBytes = await c.save();
    const cRefs = (await loadPdf(cBytes)).getPages().map((p) => p.ref.toString());
    console.log('DUP-SIZES', JSON.stringify({ src: src.length, perCopyCall: aBytes.length, oneCallInPlace: bBytes.length, oneCallRebuild: cBytes.length, bUnique: new Set(bRefs).size, cUnique: new Set(cRefs).size }));
    // pitfall: one copyPages call PER copy re-copies fonts/images for every copy (~N x); a single call does not
    expect(aBytes.length).toBeGreaterThan(src.length * 5);
    expect(cBytes.length).toBeLessThan(src.length * 1.5);
    expect(new Set(cRefs).size).toBe(11);
    expect((await pdfjsInfo(bBytes)).numPages).toBe(11);
    expect((await pdfjsInfo(cBytes)).numPages).toBe(11);
  });

  it('duplicate in place of a FORM page: what happens to the widgets of the copy?', async () => {
    const doc = await PDFDocument.load(await makeFormPdf());
    const [copy] = await doc.copyPages(doc, [0]);
    doc.insertPage(1, copy);
    const out = await loadPdf(await doc.save());
    const fields = out.getForm().getFields().map((f) => f.getName());
    const annotsOrig = out.getPage(0).node.Annots()?.size();
    const annotsCopy = out.getPage(1).node.Annots()?.size();
    console.log('DUP-FORM', JSON.stringify({ fields, annotsOrig, annotsCopy, pages: out.getPageCount(), objects: out.context.enumerateIndirectObjects().filter(([, o]) => o instanceof PDFPageLeaf).length }));
  });
});
