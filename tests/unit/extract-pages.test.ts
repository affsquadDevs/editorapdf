import { describe, it, expect } from 'vitest';
import { PDFName, PDFDict, PDFArray } from 'pdf-lib';
import { extractPages } from '@/app/lib/pdf/extractPages';
import {
  makePdf,
  makePdfDoc,
  makeFormPdf,
  makeAnnotatedPdf,
  makeOffsetBoxPdf,
  makeImagePdf,
  toFile,
  loadPdf,
  pageTexts,
  A4,
  LETTER,
} from '../helpers/fixtures';
import { forensic, hexOf, makeInternalLinkPdf, makeCrossPageRadioPdf, makeEncryptedPdf, CORRUPT_PDF } from './organize-a.helpers';

describe('extractPages - core behaviour', () => {
  it('extracts single pages and ranges ("1, 3-4")', async () => {
    const out = await extractPages(toFile(await makePdf({ pages: 5, label: (n) => `P${n}` }), 'e.pdf'), '1, 3-4');
    expect(await pageTexts(out)).toEqual(['P1', 'P3', 'P4']);
  });

  it('extracts every page when everything is selected', async () => {
    const out = await extractPages(toFile(await makePdf({ pages: 3, label: (n) => `P${n}` }), 'e.pdf'), '1-3');
    expect(await pageTexts(out)).toEqual(['P1', 'P2', 'P3']);
  });

  it('works on a single-page PDF', async () => {
    const out = await extractPages(toFile(await makePdf({ pages: 1, label: () => 'Only' }), 'e.pdf'), '1');
    expect(await pageTexts(out)).toEqual(['Only']);
  });

  it('keeps size, /Rotate and offset boxes', async () => {
    const src = await makePdf({ pages: 4, sizes: [A4, LETTER, [300, 400], A4], rotations: [0, 90, 180, 270] });
    const doc = await loadPdf(await extractPages(toFile(src, 'e.pdf'), '2-3'));
    expect(doc.getPages().map((p) => p.getRotation().angle)).toEqual([90, 180]);
    expect(doc.getPages().map((p) => [Math.round(p.getWidth()), Math.round(p.getHeight())])).toEqual([[612, 792], [300, 400]]);

    const off = await loadPdf(await extractPages(toFile(await makeOffsetBoxPdf(), 'o.pdf'), '2'));
    expect(off.getPage(0).getMediaBox()).toMatchObject({ x: 100, y: 100 });
    expect(off.getPage(0).getCropBox()).toMatchObject({ x: 120, y: 120, width: 500, height: 700 });
  });

  it('keeps annotations and images of the extracted page', async () => {
    const annotated = await loadPdf(await extractPages(toFile(await makeAnnotatedPdf(), 'a.pdf'), '1'));
    expect(annotated.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray).size()).toBe(3);
    const img = await loadPdf(await extractPages(toFile(await makeImagePdf(2), 'i.pdf'), '2'));
    expect(img.getPage(0).node.Resources()!.lookup(PDFName.of('XObject'), PDFDict).keys().length).toBe(2);
  });

  it('handles pages that inherit MediaBox / Resources / Rotate from the page tree', async () => {
    const doc = await makePdfDoc({ pages: 3, label: (n) => `P${n}`, size: LETTER });
    const pagesNode = doc.catalog.Pages();
    const first = doc.getPage(0).node;
    pagesNode.set(PDFName.of('MediaBox'), first.get(PDFName.of('MediaBox'))!);
    pagesNode.set(PDFName.of('Resources'), first.get(PDFName.of('Resources'))!);
    pagesNode.set(PDFName.of('Rotate'), doc.context.obj(90));
    for (const p of doc.getPages()) {
      p.node.delete(PDFName.of('MediaBox'));
      p.node.delete(PDFName.of('Resources'));
      p.node.delete(PDFName.of('Rotate'));
    }
    const out = await extractPages(toFile(await doc.save(), 'inherit.pdf'), '2-3');
    expect(await pageTexts(out)).toEqual(['P2', 'P3']);
    const res = await loadPdf(out);
    expect(res.getPages().map((p) => [p.getWidth(), p.getHeight(), p.getRotation().angle])).toEqual([[612, 792, 90], [612, 792, 90]]);
  });

  it('does not carry non-selected pages for a plain PDF', async () => {
    const src = await makePdf({ pages: 3, label: (n) => (n === 3 ? 'SECRETPAGE' : `Public${n}`) });
    const f = await forensic(await extractPages(toFile(src, 'e.pdf'), '1'));
    expect(f.streamText).not.toContain(hexOf('SECRETPAGE'));
    expect(f.pageObjects).toBe(1);
  });
});

describe('extractPages - errors', () => {
  it('requires a selection', async () => {
    await expect(extractPages(toFile(await makePdf(), 'e.pdf'), '')).rejects.toThrow(/specify/i);
  });

  it('rejects corrupt and zero-byte input', async () => {
    await expect(extractPages(toFile(CORRUPT_PDF, 'c.pdf'), '1')).rejects.toThrow();
    await expect(extractPages(toFile(new Uint8Array(0), 'z.pdf'), '1')).rejects.toThrow();
  });

  it('asking for page 9 of a 5-page PDF fails instead of returning page 5', async () => {
    const file = toFile(await makePdf({ pages: 5, label: (n) => `P${n}` }), 'e.pdf');
    const result = await extractPages(file, '9').then(
      async (bytes) => ({ texts: await pageTexts(bytes) }),
      (e: Error) => ({ error: e.message }),
    );
    expect(result).toHaveProperty('error');
  });

  it('a password-protected PDF gets a friendly message, not the raw pdf-lib developer text', async () => {
    const err: Error = await extractPages(toFile(await makeEncryptedPdf(), 'locked.pdf'), '1').then(
      () => new Error('did not throw'),
      (e) => e,
    );
    expect(err.message).toMatch(/password|protected|encrypted/i);
    expect(err.message).not.toMatch(/PDFDocument\.load|ignoreEncryption/);
  });
});

describe('extractPages - privacy: the new PDF must contain ONLY the selected pages', () => {
  it('extracting the "Contents" page does not ship the content of the page it links to', async () => {
    const out = await extractPages(toFile(await makeInternalLinkPdf('dest'), 'linked.pdf'), '1');
    expect(await pageTexts(out)).toEqual(['Contents']);
    const f = await forensic(out);
    expect(f.streamText).not.toContain(hexOf('SECRETPAGE'));
    expect(f.pageObjects).toBe(1);
  });

  it('no leak through a /GoTo action either', async () => {
    const f = await forensic(await extractPages(toFile(await makeInternalLinkPdf('goto'), 'linked.pdf'), '1'));
    expect(f.streamText).not.toContain(hexOf('SECRETPAGE'));
  });

  it('no leak through a form field with widgets on several pages', async () => {
    const f = await forensic(await extractPages(toFile(await makeCrossPageRadioPdf(), 'radio.pdf'), '1'));
    expect(f.streamText).not.toContain(hexOf('SECRETPAGE'));
  });
});

describe('extractPages - content that must survive', () => {
  it('form fields on the extracted page stay form fields (AcroForm is kept)', async () => {
    const doc = await loadPdf(await extractPages(toFile(await makeFormPdf(), 'form.pdf'), '1'));
    const names = doc.getForm().getFields().map((f) => f.getName()).sort();
    expect(names).toEqual(['applicant.agree', 'applicant.country', 'applicant.name']);
  });
});
