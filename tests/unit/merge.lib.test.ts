import { describe, it, expect } from 'vitest';
import { PDFDocument, PDFName, PDFArray, PDFDict } from 'pdf-lib';
import { mergePdf } from '@/app/lib/pdf/mergePdf';
import {
  makePdf,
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
import { makeEncryptedPdf, CORRUPT_PDF } from './organize-a.helpers';

describe('mergePdf - core behaviour', () => {
  it('keeps the order of three inputs, including a single-page one', async () => {
    const a = toFile(await makePdf({ pages: 2, label: (n) => `A${n}` }), 'a.pdf');
    const b = toFile(await makePdf({ pages: 1, label: () => 'B1' }), 'b.pdf');
    const c = toFile(await makePdf({ pages: 3, label: (n) => `C${n}` }), 'c.pdf');
    const out = await mergePdf([c, a, b]);
    expect(await pageTexts(out)).toEqual(['C1', 'C2', 'C3', 'A1', 'A2', 'B1']);
  });

  it('accepts the same file twice', async () => {
    const a = toFile(await makePdf({ pages: 2, label: (n) => `A${n}` }), 'a.pdf');
    const out = await mergePdf([a, a]);
    expect(await pageTexts(out)).toEqual(['A1', 'A2', 'A1', 'A2']);
  });

  it('preserves mixed page sizes and /Rotate values', async () => {
    const a = toFile(await makePdf({ pages: 2, sizes: [A4, LETTER], rotations: [90, 0] }), 'a.pdf');
    const b = toFile(await makePdf({ pages: 2, size: [300, 400], rotations: [180, 270] }), 'b.pdf');
    const doc = await loadPdf(await mergePdf([a, b]));
    const pages = doc.getPages();
    expect(pages.map((p) => p.getRotation().angle)).toEqual([90, 0, 180, 270]);
    expect(pages.map((p) => [Math.round(p.getWidth()), Math.round(p.getHeight())])).toEqual([
      [595, 842],
      [612, 792],
      [300, 400],
      [300, 400],
    ]);
  });

  it('preserves MediaBox / CropBox that do not start at 0,0', async () => {
    const a = toFile(await makeOffsetBoxPdf(), 'offset.pdf');
    const b = toFile(await makePdf({ pages: 1 }), 'b.pdf');
    const doc = await loadPdf(await mergePdf([a, b]));
    const p = doc.getPage(0);
    expect(p.getMediaBox()).toMatchObject({ x: 100, y: 100 });
    expect(p.getCropBox()).toMatchObject({ x: 120, y: 120, width: 500, height: 700 });
  });

  it('keeps link / note / highlight annotations', async () => {
    const a = toFile(await makeAnnotatedPdf(), 'annot.pdf');
    const b = toFile(await makePdf({ pages: 1 }), 'b.pdf');
    const doc = await loadPdf(await mergePdf([b, a]));
    const annots = doc.getPage(1).node.lookup(PDFName.of('Annots'), PDFArray);
    const subtypes = annots.asArray().map((r) => (doc.context.lookup(r, PDFDict).get(PDFName.of('Subtype')) as PDFName).decodeText());
    expect(subtypes.sort()).toEqual(['Highlight', 'Link', 'Text']);
  });

  it('keeps embedded images', async () => {
    const a = toFile(await makeImagePdf(1), 'img.pdf');
    const b = toFile(await makePdf({ pages: 1 }), 'b.pdf');
    const doc = await loadPdf(await mergePdf([a, b]));
    const xobjects = doc.getPage(0).node.Resources()!.lookup(PDFName.of('XObject'), PDFDict);
    expect(xobjects.keys().length).toBe(2);
  });
});

describe('mergePdf - errors', () => {
  it('refuses fewer than two files', async () => {
    await expect(mergePdf([])).rejects.toThrow(/at least 2/i);
    await expect(mergePdf([toFile(await makePdf(), 'a.pdf')])).rejects.toThrow(/at least 2/i);
  });

  it('names the offending file when one input is not a PDF', async () => {
    const good = toFile(await makePdf(), 'good.pdf');
    const bad = toFile(CORRUPT_PDF, 'broken.pdf');
    await expect(mergePdf([good, bad])).rejects.toThrow(/broken\.pdf/);
  });

  it('names the offending file when one input is zero bytes', async () => {
    const good = toFile(await makePdf(), 'good.pdf');
    const empty = toFile(new Uint8Array(0), 'empty.pdf');
    await expect(mergePdf([good, empty])).rejects.toThrow(/empty\.pdf/);
  });

  it('a password-protected input is named and reported as protected', async () => {
    const good = toFile(await makePdf(), 'good.pdf');
    const locked = toFile(await makeEncryptedPdf(), 'locked.pdf');
    // sanity: pdf-lib really does treat the fixture as encrypted
    await expect(PDFDocument.load(await makeEncryptedPdf())).rejects.toThrow(/encrypted/i);
    const err: Error = await mergePdf([good, locked]).then(
      () => new Error('did not throw'),
      (e) => e,
    );
    expect(err.message).toMatch(/locked\.pdf/);
    expect(err.message).toMatch(/password|encrypt|protect/i);
  });
});

describe('mergePdf - content that must survive', () => {
  it('form fields of the inputs stay form fields after merging (AcroForm is carried over)', async () => {
    const form = toFile(await makeFormPdf(), 'form.pdf');
    const other = toFile(await makePdf({ pages: 1 }), 'other.pdf');
    const doc = await loadPdf(await mergePdf([form, other]));
    const names = doc.getForm().getFields().map((f) => f.getName()).sort();
    expect(names).toEqual(['applicant.agree', 'applicant.country', 'applicant.name']);
  });
});
