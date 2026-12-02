import { describe, it, expect } from 'vitest';
import { PDFName, PDFDict, PDFArray } from 'pdf-lib';
import { deletePages } from '@/app/lib/pdf/deletePages';
import {
  makePdf,
  makeFormPdf,
  makeAnnotatedPdf,
  makeOutlinePdf,
  makeOffsetBoxPdf,
  makeImagePdf,
  toFile,
  loadPdf,
  pageTexts,
  A4,
  LETTER,
} from '../helpers/fixtures';
import {
  forensic,
  hexOf,
  makeInternalLinkPdf,
  makeCrossPageRadioPdf,
  makeEncryptedPdf,
  CORRUPT_PDF,
} from './organize-a.helpers';

describe('deletePages - core behaviour', () => {
  it('removes a single page', async () => {
    const out = await deletePages(toFile(await makePdf({ pages: 5, label: (n) => `P${n}` }), 'd.pdf'), '2');
    expect(await pageTexts(out)).toEqual(['P1', 'P3', 'P4', 'P5']);
  });

  it('removes a mix of ranges and single pages as produced by the PageSelector ("1-2, 4")', async () => {
    const out = await deletePages(toFile(await makePdf({ pages: 6, label: (n) => `P${n}` }), 'd.pdf'), '1-2, 4');
    expect(await pageTexts(out)).toEqual(['P3', 'P5', 'P6']);
  });

  it('removes first and last page', async () => {
    const out = await deletePages(toFile(await makePdf({ pages: 4, label: (n) => `P${n}` }), 'd.pdf'), '1, 4');
    expect(await pageTexts(out)).toEqual(['P2', 'P3']);
  });

  it('keeps size, /Rotate and offset boxes of the remaining pages', async () => {
    const src = await makePdf({ pages: 4, sizes: [A4, LETTER, [300, 400], A4], rotations: [0, 90, 180, 270] });
    const doc = await loadPdf(await deletePages(toFile(src, 'd.pdf'), '1'));
    expect(doc.getPages().map((p) => p.getRotation().angle)).toEqual([90, 180, 270]);
    expect(doc.getPages().map((p) => [Math.round(p.getWidth()), Math.round(p.getHeight())])).toEqual([[612, 792], [300, 400], [595, 842]]);

    const off = await loadPdf(await deletePages(toFile(await makeOffsetBoxPdf(), 'o.pdf'), '1'));
    expect(off.getPage(0).getMediaBox()).toMatchObject({ x: 100, y: 100 });
    expect(off.getPage(0).getCropBox()).toMatchObject({ x: 120, y: 120, width: 500, height: 700 });
  });

  it('keeps annotations and images on the remaining pages', async () => {
    const annotated = await loadPdf(await deletePages(toFile(await makeAnnotatedPdf(), 'a.pdf'), '2'));
    expect(annotated.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray).size()).toBe(3);
    const img = await loadPdf(await deletePages(toFile(await makeImagePdf(2), 'i.pdf'), '1'));
    expect(img.getPage(0).node.Resources()!.lookup(PDFName.of('XObject'), PDFDict).keys().length).toBe(2);
  });

  it('really drops the deleted page content for a plain PDF (no orphan page objects)', async () => {
    const src = await makePdf({ pages: 3, label: (n) => (n === 3 ? 'SECRETPAGE' : `Public${n}`) });
    const f = await forensic(await deletePages(toFile(src, 'd.pdf'), '3'));
    expect(f.streamText).not.toContain(hexOf('SECRETPAGE'));
    expect(f.pageObjects).toBe(2);
  });
});

describe('deletePages - errors', () => {
  it('refuses to delete every page', async () => {
    const file = toFile(await makePdf({ pages: 3 }), 'd.pdf');
    await expect(deletePages(file, '1-3')).rejects.toThrow(/cannot delete all/i);
    await expect(deletePages(file, '1, 2, 3')).rejects.toThrow(/cannot delete all/i);
  });

  it('refuses the only page of a single-page PDF', async () => {
    await expect(deletePages(toFile(await makePdf({ pages: 1 }), 'd.pdf'), '1')).rejects.toThrow(/cannot delete all/i);
  });

  it('requires a selection', async () => {
    await expect(deletePages(toFile(await makePdf(), 'd.pdf'), '  ')).rejects.toThrow(/specify/i);
  });

  it('rejects corrupt and zero-byte input', async () => {
    await expect(deletePages(toFile(CORRUPT_PDF, 'c.pdf'), '1')).rejects.toThrow();
    await expect(deletePages(toFile(new Uint8Array(0), 'z.pdf'), '1')).rejects.toThrow();
  });

  it('asking to delete page 9 of a 5-page PDF fails instead of deleting page 5', async () => {
    const file = toFile(await makePdf({ pages: 5, label: (n) => `P${n}` }), 'd.pdf');
    const result = await deletePages(file, '9').then(
      async (bytes) => ({ texts: await pageTexts(bytes) }),
      (e: Error) => ({ error: e.message }),
    );
    if ('texts' in result) expect(result.texts).toEqual(['P1', 'P2', 'P3', 'P4', 'P5']);
    else expect(result.error).toMatch(/range|9/i);
  });

  it('a password-protected PDF gets a friendly message, not the raw pdf-lib developer text', async () => {
    const err: Error = await deletePages(toFile(await makeEncryptedPdf(), 'locked.pdf'), '1').then(
      () => new Error('did not throw'),
      (e) => e,
    );
    expect(err.message).toMatch(/password|protected|encrypted/i);
    expect(err.message).not.toMatch(/PDFDocument\.load|ignoreEncryption/);
  });
});

describe('deletePages - privacy: a deleted page must not be recoverable from the output file', () => {
  it('deleted page 3 leaves no content in the file although page 1 links to it via /Dest', async () => {
    const out = await deletePages(toFile(await makeInternalLinkPdf('dest'), 'linked.pdf'), '3');
    expect(await pageTexts(out)).toEqual(['Contents', 'Public2']);
    const f = await forensic(out);
    expect(f.streamText).not.toContain(hexOf('SECRETPAGE'));
    expect(f.pageObjects).toBe(2);
  });

  it('no leak when the link uses a /GoTo action either', async () => {
    const out = await deletePages(toFile(await makeInternalLinkPdf('goto'), 'linked.pdf'), '3');
    const f = await forensic(out);
    expect(f.streamText).not.toContain(hexOf('SECRETPAGE'));
    expect(f.pageObjects).toBe(2);
  });

  it('no leak through a form field that has widgets on a kept and on a deleted page', async () => {
    const out = await deletePages(toFile(await makeCrossPageRadioPdf(), 'radio.pdf'), '2');
    expect(await pageTexts(out)).toEqual(['Public1']);
    const f = await forensic(out);
    expect(f.streamText).not.toContain(hexOf('SECRETPAGE'));
  });
});

describe('deletePages - "remove pages from YOUR PDF": everything else should still be there', () => {
  it('document metadata (title / author) survives', async () => {
    const src = await makePdf({ pages: 3, title: 'Quarterly Report', author: 'Jane Doe' });
    const doc = await loadPdf(await deletePages(toFile(src, 'd.pdf'), '3'));
    expect(doc.getTitle()).toBe('Quarterly Report');
    expect(doc.getAuthor()).toBe('Jane Doe');
  });

  it('bookmarks that point at remaining pages survive', async () => {
    const src = await makeOutlinePdf(
      [
        { title: 'Chapter 1', pageIndex: 0 },
        { title: 'Chapter 2', pageIndex: 1 },
        { title: 'Appendix', pageIndex: 3 },
      ],
      { pages: 4 },
    );
    const doc = await loadPdf(await deletePages(toFile(src, 'd.pdf'), '4'));
    expect(doc.catalog.get(PDFName.of('Outlines'))).toBeDefined();
  });

  it('fillable form fields on remaining pages stay form fields', async () => {
    const doc = await loadPdf(await deletePages(toFile(await makeFormPdf(), 'form.pdf'), '2'));
    const names = doc.getForm().getFields().map((f) => f.getName()).sort();
    expect(names).toEqual(['applicant.agree', 'applicant.country', 'applicant.name']);
  });
});
