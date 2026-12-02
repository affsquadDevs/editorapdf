/**
 * Adversarial-verifier probes for the "convert-b" group (pdf-to-word/text/html/markdown).
 * Everything here PASSES today: the tests pin down facts that the fix phase relies on
 * (what pdf.js really returns, whether the proposed fix ingredients work) and a few
 * page-range parsing defects the auditor did not list.
 */
import { describe, it, expect } from 'vitest';
import { getPdfjs } from '@/app/lib/pdf/pdfjsLoader';
import { loadPdfDocument } from '@/app/lib/pdf/pdfRender';
import { extractTextFromPage } from '@/app/lib/pdf/pdfExtract';
import { pdfToText } from '@/app/lib/pdf/pdfToText';
import { makePdf, toFile } from '../helpers/fixtures';
import { inlineBoldPdf, rotatedUprightPdf, unicodeTextPdf, offsetBoxTextPdf, textLines, bodyTextPdf } from './convert-b.fixtures';

const file = (bytes: Uint8Array, name = 'in.pdf') => toFile(bytes, name);

describe('convert-b verifier - facts behind the findings', () => {
  it('y is already top-down (top of page = smallest y), so "b.y - a.y" is bottom-to-top', async () => {
    const doc = await loadPdfDocument(file(await makePdf({ pages: 1, lines: ['first', 'second'] })));
    const items = await extractTextFromPage(doc, 1);
    const y = (t: string) => items.find((i) => i.text === t)!.y;
    expect(y('Page 1')).toBeLessThan(y('first'));
    expect(y('first')).toBeLessThan(y('second'));
  });

  it('0.02 of an A4 page is 16.8pt: 14pt-leading neighbours differ by < 0.02 in normalized y', async () => {
    const doc = await loadPdfDocument(file(await bodyTextPdf(1)));
    const items = await extractTextFromPage(doc, 1);
    const body = items.filter((i) => i.fontSize === 11).sort((a, b) => a.y - b.y);
    expect(body).toHaveLength(4);
    expect(body[1].y - body[0].y).toBeLessThan(0.02);
    expect(body[1].y - body[0].y).toBeCloseTo(14 / 841.89, 4);
  });

  it('fontName from pdf.js is an internal id; the real name is reachable via commonObjs after getOperatorList()', async () => {
    const doc = await loadPdfDocument(file(await inlineBoldPdf()));
    const items = await extractTextFromPage(doc, 1);
    const bold = items.find((i) => i.text === 'important')!;
    expect(bold.fontName).toMatch(/^g_d\d+_f\d+$/);
    const page = await doc.getPage(1);
    await page.getOperatorList();
    const objs = (page as any).commonObjs;
    expect(objs.has(bold.fontName)).toBe(true);
    expect(String(objs.get(bold.fontName).name)).toMatch(/bold/i);
    // pdf.js also exports ready-made style flags (EXPORT_DATA_PROPERTIES: bold / italic / black)
    expect(objs.get(bold.fontName).bold).toBe(true);
    const plain = items.find((i) => i.text === 'This is')!;
    expect(String(objs.get(plain.fontName).name)).not.toMatch(/bold/i);
    expect(objs.get(plain.fontName).bold).toBe(false);
  });

  it('textContent.styles only gives a generic family (no bold information) - not enough on its own', async () => {
    const doc = await loadPdfDocument(file(await inlineBoldPdf()));
    const page = await doc.getPage(1);
    const tc = await page.getTextContent();
    const fams = Object.values(tc.styles).map((s: any) => s.fontFamily);
    expect(fams.every((f) => /^(sans-serif|serif|monospace)$/.test(f))).toBe(true);
  });

  it('/Rotate 90: viewport-space transform separates the lines and yields the real font size', async () => {
    const pdfjs = await getPdfjs();
    const doc = await loadPdfDocument(file(await rotatedUprightPdf()));
    const page = await doc.getPage(1);
    const viewport = page.getViewport({ scale: 1 });
    const tc = await page.getTextContent();
    const rows = (tc.items as any[]).filter((i) => i.str?.trim()).map((i) => {
      const m = pdfjs.Util.transform(viewport.transform, i.transform);
      return { str: i.str, x: m[4], y: m[5], size: Math.hypot(m[2], m[3]), raw: Math.abs(i.transform[0]) };
    });
    expect(rows).toHaveLength(3);
    // today's code: font size ~0 (truthy, so the "|| 12" fallback does not apply)
    expect(rows[0].raw).toBeLessThan(1e-10);
    expect(rows[0].raw).toBeGreaterThan(0);
    // proposed fix: correct size, top-down y that separates the three lines in reading order
    for (const r of rows) expect(r.size).toBeCloseTo(14, 5);
    expect(rows[0].y).toBeLessThan(rows[1].y);
    expect(rows[1].y).toBeLessThan(rows[2].y);
    expect(rows[1].y - rows[0].y).toBeCloseTo(30, 3);
  });

  it('offset MediaBox/CropBox: viewport-space y stays inside the page box (normalized y of today does not)', async () => {
    const pdfjs = await getPdfjs();
    const doc = await loadPdfDocument(file(await offsetBoxTextPdf()));
    const page = await doc.getPage(1);
    const viewport = page.getViewport({ scale: 1 });
    const tc = await page.getTextContent();
    for (const i of (tc.items as any[]).filter((it) => it.str?.trim())) {
      const m = pdfjs.Util.transform(viewport.transform, i.transform);
      expect(m[5]).toBeGreaterThan(0);
      expect(m[5]).toBeLessThan(viewport.height);
    }
  });

  it('control characters really arrive from pdf.js (U+0001 and U+FFFE both survive extraction)', async () => {
    const C = (n: number) => String.fromCharCode(n);
    const doc = await loadPdfDocument(file(await unicodeTextPdf([`bad${C(1)}char and ${C(0xfffe)} nonchar`])));
    const text = (await extractTextFromPage(doc, 1)).map((i) => i.text).join('');
    expect(text.includes(C(1)) || text.includes(C(0xfffe))).toBe(true);
    // recorded for the fix notes:
    console.log('control chars surviving pdf.js:', JSON.stringify({ u0001: text.includes(C(1)), ufffe: text.includes(C(0xfffe)) }));
  });
});

describe('convert-b verifier - page-range parsing defects not listed by the auditor (pass today = bug present)', () => {
  it('lenient parseInt: "2abc", "1.9", "2-3x", "1-2-3" are silently accepted', async () => {
    const f = file(await makePdf({ pages: 3 }));
    expect(textLines(await pdfToText(f, { pageRange: '2abc' }))).toEqual(['Page 2']);
    expect(textLines(await pdfToText(f, { pageRange: '1.9' }))).toEqual(['Page 1']);
    expect(textLines(await pdfToText(f, { pageRange: '2-3x' }))).toEqual(['Page 2', 'Page 3']);
    expect(textLines(await pdfToText(f, { pageRange: '1-2-3' }))).toEqual(['Page 1', 'Page 2']);
  });

  it('en dash range "1–3" (what phones / macOS autocorrect type) silently converts ONLY page 1', async () => {
    const f = file(await makePdf({ pages: 3 }));
    expect(textLines(await pdfToText(f, { pageRange: '1–3' }))).toEqual(['Page 1']);
  });

  it('partially invalid list "2,9" silently drops the invalid part', async () => {
    const f = file(await makePdf({ pages: 3 }));
    expect(textLines(await pdfToText(f, { pageRange: '2,9' }))).toEqual(['Page 2']);
  });

  it('" all " with surrounding blanks is rejected although "" and "all" mean all pages', async () => {
    const f = file(await makePdf({ pages: 3 }));
    await expect(pdfToText(f, { pageRange: ' all ' })).rejects.toThrow(/no valid pages/i);
  });
});
