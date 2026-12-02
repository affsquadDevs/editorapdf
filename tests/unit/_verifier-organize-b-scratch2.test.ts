// TEMPORARY scratch file of the organize-b verifier - deleted after use.
import { it, expect } from 'vitest';
import { PDFDocument, PDFName, PDFDict, PDFRef, PDFArray } from 'pdf-lib';
import sharp from 'sharp';
import crypto from 'node:crypto';
import { makePdfDoc, loadPdf, pageTexts } from '../helpers/fixtures';

async function nested(): Promise<Uint8Array> {
  const doc = await makePdfDoc({ pages: 3 });
  const ctx = doc.context;
  const pages = doc.getPages();
  const root = doc.catalog.Pages();
  const rootRef = doc.catalog.get(PDFName.of('Pages')) as PDFRef;
  const nodeRef = ctx.nextRef();
  const node = ctx.obj({ Type: 'Pages', Kids: [pages[0].ref, pages[1].ref], Count: 2, MediaBox: [0, 0, 300, 400], Rotate: 90 }) as PDFDict;
  node.set(PDFName.of('Parent'), rootRef);
  ctx.assign(nodeRef, node);
  for (const p of [pages[0], pages[1]]) {
    p.node.delete(PDFName.of('MediaBox'));
    p.node.set(PDFName.of('Parent'), nodeRef);
  }
  root.set(PDFName.of('Kids'), ctx.obj([nodeRef, pages[2].ref]));
  return doc.save();
}

it('nested fixture sanity', async () => {
  const src = await nested();
  console.log('SRC texts', await pageTexts(src));
});

it('nested reorder: auditor approach (remove all + addPage)', async () => {
  const src = await nested();
  const d = await PDFDocument.load(src);
  const ps = d.getPages();
  for (const p of ps) for (const k of ['Resources', 'MediaBox', 'CropBox', 'Rotate']) {
    if (!p.node.has(PDFName.of(k))) { const v = p.node.getInheritableAttribute(PDFName.of(k)); if (v) p.node.set(PDFName.of(k), v); }
  }
  const ordered = [2, 0, 1].map((i) => ps[i]);
  for (let i = d.getPageCount() - 1; i >= 0; i--) d.removePage(i);
  ordered.forEach((p) => d.addPage(p));
  const out = await d.save();
  const re = await loadPdf(out);
  console.log('A texts', await pageTexts(out), 'Kids', re.catalog.Pages().lookup(PDFName.of('Kids'), PDFArray).toString(), re.getPages().map(p => [p.getWidth(), p.getHeight(), p.getRotation().angle]));
});

it('nested reorder: flatten Kids directly', async () => {
  const src = await nested();
  const d = await PDFDocument.load(src);
  const ps = d.getPages();
  const rootRef = d.catalog.get(PDFName.of('Pages')) as PDFRef;
  const root = d.catalog.Pages();
  for (const p of ps) {
    for (const k of ['Resources', 'MediaBox', 'CropBox', 'Rotate']) {
      if (!p.node.has(PDFName.of(k))) { const v = p.node.getInheritableAttribute(PDFName.of(k)); if (v) p.node.set(PDFName.of(k), v); }
    }
  }
  const ordered = [2, 0, 1].map((i) => ps[i]);
  for (const p of ps) p.node.set(PDFName.of('Parent'), rootRef);
  root.set(PDFName.of('Kids'), d.context.obj(ordered.map((p) => p.ref)));
  root.set(PDFName.of('Count'), d.context.obj(ordered.length));
  const out = await d.save();
  const re = await loadPdf(out);
  console.log('B texts', await pageTexts(out), re.getPages().map(p => [p.getWidth(), p.getHeight(), p.getRotation().angle]));
  expect(await pageTexts(out)).toEqual(['Page 3', 'Page 1', 'Page 2']);
});

it('duplicate: one copyPages call with repeated indices, vs one call per copy (size)', async () => {
  const noise = crypto.randomBytes(400 * 400 * 3);
  const jpg = await sharp(noise, { raw: { width: 400, height: 400, channels: 3 } }).jpeg({ quality: 90 }).toBuffer();
  const doc = await makePdfDoc({ pages: 2 });
  const img = await doc.embedJpg(jpg);
  for (const p of doc.getPages()) p.drawImage(img, { x: 50, y: 300, width: 200, height: 200 });
  const src = await doc.save();

  // per-copy calls (auditor's suggested fix)
  const a = await PDFDocument.load(src);
  for (let c = 0; c < 5; c++) { const [cp] = await a.copyPages(a, [1]); a.insertPage(2, cp); }
  const outA = await a.save();
  // single call
  const b = await PDFDocument.load(src);
  const cps = await b.copyPages(b, [1, 1, 1, 1, 1]);
  cps.forEach((cp) => b.insertPage(2, cp));
  const outB = await b.save();
  const reB = await loadPdf(outB);
  const refs = reB.getPages().map((p) => p.ref.toString());
  console.log('DUP SIZE src', src.length, 'perCopyCalls', outA.length, 'singleCall', outB.length, 'refs', refs, 'texts', await pageTexts(outB));
  expect(new Set(refs).size).toBe(refs.length);
});
