/**
 * bates-numbering (HIDDEN tool - not in the catalogue, /tools/bates-numbering is a 404).
 * Lib-level audit of app/lib/pdf/batesNumbering.ts - a REAL implementation.
 */
import { describe, it, expect } from 'vitest';
import { batesNumbering } from '@/app/lib/pdf/batesNumbering';
import { makePdf, makeOffsetBoxPdf, makeFormPdf, makeAnnotatedPdf, makeOutlinePdf, toFile, loadPdf, pageTexts, A4, LETTER } from '../helpers/fixtures';
import { PDFName } from 'pdf-lib';
import { textItems } from './hidden.helpers';

const pdfFile = async (opts = {}) => toFile(await makePdf(opts), 'in.pdf');
const batesRun = async (bytes: Uint8Array, pageIndex: number, re = /^[A-Z-]*\d{3,}/) =>
  (await textItems(bytes, pageIndex)).find((t) => re.test(t.str));

describe('batesNumbering - working behaviour', () => {
  it('numbers every page sequentially with prefix, zero padding and suffix', async () => {
    const out = await batesNumbering(await pdfFile({ pages: 3 }), { prefix: 'DOC-', suffix: '-X', startNumber: 9, digits: 4 });
    const texts = await pageTexts(out);
    expect(texts[0]).toContain('DOC-0009-X');
    expect(texts[1]).toContain('DOC-0010-X');
    expect(texts[2]).toContain('DOC-0011-X');
    texts.forEach((t, i) => expect(t).toContain(`Page ${i + 1}`));
  });

  it('defaults: 6 digits, start 1, bottom-right, 10pt', async () => {
    const out = await batesNumbering(await pdfFile({ pages: 1 }));
    const run = (await batesRun(out, 0))!;
    expect(run.str).toBe('000001');
    expect(run.height).toBeCloseTo(10, 0);
    expect(run.x + run.width).toBeCloseTo(A4[0] - 50, 0);
    expect(run.y).toBeCloseTo(30, 0);
  });

  it('places the number in each of the four corners', async () => {
    const f = await pdfFile({ pages: 1 });
    const at = async (position: any) => (await batesRun(await batesNumbering(f, { position }), 0))!;
    const tl = await at('top-left');
    const tr = await at('top-right');
    const bl = await at('bottom-left');
    const br = await at('bottom-right');
    expect([tl.x, bl.x]).toEqual([50, 50]);
    expect(tr.x + tr.width).toBeCloseTo(A4[0] - 50, 0);
    expect(br.x + br.width).toBeCloseTo(A4[0] - 50, 0);
    expect(tl.y).toBeCloseTo(A4[1] - 30, 0);
    expect(tr.y).toBeCloseTo(A4[1] - 30, 0);
    expect(bl.y).toBeCloseTo(30, 0);
    expect(br.y).toBeCloseTo(30, 0);
  });

  it('mixed page sizes: the number follows each page\'s own width', async () => {
    const out = await batesNumbering(await pdfFile({ pages: 2, sizes: [A4, LETTER] }));
    const a = (await batesRun(out, 0))!;
    const b = (await batesRun(out, 1))!;
    expect(a.x + a.width).toBeCloseTo(A4[0] - 50, 0);
    expect(b.x + b.width).toBeCloseTo(LETTER[0] - 50, 0);
  });

  it('pageRange: numbers only the selected pages and counts from startNumber across them', async () => {
    const out = await batesNumbering(await pdfFile({ pages: 4 }), { pageRange: '2,4', startNumber: 100, digits: 3 });
    const texts = await pageTexts(out);
    expect(texts[0]).not.toMatch(/\b10\d\b/);
    expect(texts[1]).toContain('100');
    expect(texts[2]).not.toMatch(/\b10\d\b/);
    expect(texts[3]).toContain('101');
  });

  it('a number longer than `digits` is not truncated', async () => {
    const out = await batesNumbering(await pdfFile({ pages: 1 }), { startNumber: 12345, digits: 3 });
    expect((await pageTexts(out))[0]).toContain('12345');
  });

  it('keeps form fields, annotations and bookmarks', async () => {
    const form = await loadPdf(await batesNumbering(toFile(await makeFormPdf(), 'f.pdf')));
    expect(form.getForm().getFields().map((f) => f.getName()).sort()).toEqual(['applicant.agree', 'applicant.country', 'applicant.name']);
    const annotated = await loadPdf(await batesNumbering(toFile(await makeAnnotatedPdf(), 'a.pdf')));
    expect(annotated.getPage(0).node.Annots()!.size()).toBe(3);
    const outlined = await loadPdf(
      await batesNumbering(toFile(await makeOutlinePdf([{ title: 'One', pageIndex: 0 }], { pages: 2 }), 'o.pdf')),
    );
    expect(outlined.catalog.has(PDFName.of('Outlines'))).toBe(true);
  });

  it('reversed range "3-1" is rejected with a readable message', async () => {
    await expect(batesNumbering(await pdfFile({ pages: 3 }), { pageRange: '3-1' })).rejects.toThrow(/start .* must be <= end/i);
  });
});

describe('batesNumbering - defects', () => {
  it('BUG coordinates: on a page whose MediaBox/CropBox does not start at 0,0 the number is inside the visible area', async () => {
    const out = await batesNumbering(toFile(await makeOffsetBoxPdf(), 'offset.pdf'), { prefix: 'DOC-' });
    // CropBox = [120 120 620 820]. The lib draws at y = 30, i.e. 90pt BELOW the visible page -> the
    // Bates number is invisible (pdfjs drops the out-of-box glyphs entirely, so no run is found).
    const run = await batesRun(out, 0, /^DOC-\d+/);
    expect(run, 'Bates number is visible on the page').toBeTruthy();
    expect(run!.y).toBeGreaterThanOrEqual(120);
    expect(run!.y).toBeLessThanOrEqual(820);
    expect(run!.x).toBeGreaterThanOrEqual(120);
    expect(run!.x + run!.width).toBeLessThanOrEqual(620);
  });

  it('BUG rotation: on a /Rotate 90 page "bottom-right" ends up in the viewer\'s bottom-right corner, reading horizontally', async () => {
    const out = await batesNumbering(await pdfFile({ pages: 1, rotations: [90] }), { position: 'bottom-right' });
    const run = (await batesRun(out, 0))!;
    // For /Rotate 90 the viewer's bottom edge is the PDF's right edge (x = W) and the viewer's right
    // edge is the PDF's top edge (y = H); upright text must be drawn rotated by 90deg in user space.
    expect(Math.abs(run.angle)).toBeCloseTo(90, 0);
    expect(run.x).toBeGreaterThan(A4[0] - 60);
    expect(run.y).toBeGreaterThan(A4[1] / 2);
  });

  it('BUG page range: an out-of-range page ("9" on a 3-page PDF) is rejected or ignored - not silently moved to the last page', async () => {
    const result = await batesNumbering(await pdfFile({ pages: 3 }), { pageRange: '9', digits: 4 }).then(
      async (bytes) => ({ ok: true as const, texts: await pageTexts(bytes) }),
      (e) => ({ ok: false as const, message: String(e?.message ?? e) }),
    );
    if (result.ok) expect(result.texts.map((t) => t.includes('0001'))).toEqual([false, false, false]);
  });

  it('BUG page range: page "0" is rejected or ignored - not silently treated as page 1', async () => {
    const result = await batesNumbering(await pdfFile({ pages: 3 }), { pageRange: '0', digits: 4 }).then(
      async (bytes) => ({ ok: true as const, texts: await pageTexts(bytes) }),
      (e) => ({ ok: false as const, message: String(e?.message ?? e) }),
    );
    if (result.ok) expect(result.texts.map((t) => t.includes('0001'))).toEqual([false, false, false]);
  });

  it('BUG page range: " all " with surrounding spaces means all pages (lib only trims for the empty check)', async () => {
    const out = await batesNumbering(await pdfFile({ pages: 2 }), { pageRange: ' all ', digits: 4 });
    expect((await pageTexts(out)).map((t) => /000[12]/.test(t))).toEqual([true, true]);
  });

  it('BUG i18n: a Cyrillic prefix gives a clear error (or works) - not pdf-lib\'s raw "WinAnsi cannot encode"', async () => {
    const result = await batesNumbering(await pdfFile({ pages: 1 }), { prefix: 'ДОК-' }).then(
      () => ({ ok: true as const }),
      (e) => ({ ok: false as const, message: String(e?.message ?? e) }),
    );
    if (!result.ok) expect(result.message).not.toMatch(/WinAnsi cannot encode/);
  });
});
