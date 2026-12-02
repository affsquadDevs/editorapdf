// TEMPORARY scratch file of the organize-b verifier - deleted after use.
import { describe, it, expect } from 'vitest';
import { PDFDocument, PDFName, PDFDict, PDFArray, PDFRef, PDFNumber, degrees } from 'pdf-lib';
import { duplicatePages } from '@/app/lib/pdf/duplicatePages';
import { makePdf, makePdfDoc, makeOutlinePdf, makeFormPdf, toFile, loadPdf, pageTexts } from '../helpers/fixtures';

async function pdfjsInfo(bytes: Uint8Array) {
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.js');
  const lib = pdfjs.getDocument ? pdfjs : pdfjs.default;
  const doc = await lib.getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
  const n = doc.numPages;
  const res: string[] = [];
  for (let i = 1; i <= n; i++) {
    try {
      const p = await doc.getPage(i);
      res.push((await p.getTextContent()).items.map((it: any) => it.str).join(''));
    } catch (e: any) {
      res.push('ERR: ' + e.message);
    }
  }
  await doc.destroy();
  return { n, res };
}

describe('verifier scratch', () => {
  it('pdf.js on duplicate output: middle page duplicated only', async () => {
    const out = await duplicatePages(toFile(await makePdf({ pages: 4 }), 'in.pdf'), '2', 1);
    console.log('MIDDLE only:', JSON.stringify(await pdfjsInfo(out)));
  });
  it('pdf.js on duplicate output: last page duplicated', async () => {
    const out = await duplicatePages(toFile(await makePdf({ pages: 4 }), 'in.pdf'), '4', 1);
    console.log('LAST only:', JSON.stringify(await pdfjsInfo(out)));
  });
  it('pdf.js on duplicate output: single page x3', async () => {
    const out = await duplicatePages(toFile(await makePdf({ pages: 1 }), 'in.pdf'), '1', 3);
    console.log('SINGLE x3:', JSON.stringify(await pdfjsInfo(out)));
  });
  it('pdf.js on duplicate output: first page duplicated', async () => {
    const out = await duplicatePages(toFile(await makePdf({ pages: 3 }), 'in.pdf'), '1', 2);
    console.log('FIRST x2:', JSON.stringify(await pdfjsInfo(out)));
  });

  it('in-place duplicate via doc.copyPages(doc,[i]) + insertPage', async () => {
    const src = await makeFormPdf();
    const doc = await PDFDocument.load(src);
    const sel = [0, 1];
    for (let i = doc.getPageCount() - 1; i >= 0; i--) {
      if (!sel.includes(i)) continue;
      for (let c = 0; c < 2; c++) {
        const [copy] = await doc.copyPages(doc, [i]);
        doc.insertPage(i + 1, copy);
      }
    }
    const out = await doc.save();
    const re = await loadPdf(out);
    const refs = re.getPages().map((p) => p.ref.toString());
    console.log('INPLACE DUP refs', refs, 'fields', re.getForm().getFields().map((f) => f.getName()));
    // widgets of the copied form page: are they registered in AcroForm? duplicates of field names?
    const annots = re.getPages().map((p) => p.node.Annots()?.size() ?? 0);
    console.log('INPLACE DUP annots/page', annots);
    console.log('INPLACE DUP pdfjs', JSON.stringify(await pdfjsInfo(out)));
    expect(new Set(refs).size).toBe(refs.length);
  });

  it('in-place reorder on nested page tree with inherited attrs', async () => {
    // Build nested tree: root -> [nodeA(MediaBox 300x400, Rotate 90) -> p1,p2], p3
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
    const src = await doc.save();
    const before = await loadPdf(src);
    console.log('NESTED before', before.getPages().map((p) => [p.getWidth(), p.getHeight(), p.getRotation().angle]));

    // auditor's approach
    const d = await PDFDocument.load(src);
    const ps = d.getPages();
    for (const p of ps) {
      for (const k of ['Resources', 'MediaBox', 'CropBox', 'Rotate']) {
        if (!p.node.has(PDFName.of(k))) {
          const v = p.node.getInheritableAttribute(PDFName.of(k));
          if (v) p.node.set(PDFName.of(k), v);
        }
      }
    }
    const order = [2, 0, 1];
    const ordered = order.map((i) => ps[i]);
    for (let i = d.getPageCount() - 1; i >= 0; i--) d.removePage(i);
    ordered.forEach((p) => d.addPage(p));
    const out = await d.save();
    const after = await loadPdf(out);
    console.log('NESTED after', after.getPages().map((p) => [p.getWidth(), p.getHeight(), p.getRotation().angle]));
    console.log('NESTED texts', await pageTexts(out));
    expect(await pageTexts(out)).toEqual(['Page 3', 'Page 1', 'Page 2']);
    expect(after.getPages().map((p) => p.getRotation().angle)).toEqual([0, 90, 90]);
  });

  it('in-place rotate keeps everything', async () => {
    const src = await makeOutlinePdf([{ title: 'C1', pageIndex: 0 }], { pages: 2, title: 'T' });
    const d = await PDFDocument.load(src);
    const p = d.getPage(0);
    p.setRotation(degrees((p.getRotation().angle + 90) % 360));
    const out = await d.save();
    const re = await loadPdf(out);
    expect(re.getTitle()).toBe('T');
    expect(re.catalog.has(PDFName.of('Outlines'))).toBe(true);
    console.log('INPLACE ROT size', src.length, out.length, 'producer', re.getProducer());
  });
});
