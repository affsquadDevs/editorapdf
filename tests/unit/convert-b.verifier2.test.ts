/**
 * Adversarial-verifier probes (second pass) for the convert-b group.
 * Everything here PASSES today; "pass" = the described (defective) behaviour is present.
 */
import { describe, it, expect } from 'vitest';
import path from 'node:path';
import { PDFDocument, PDFName, PDFString, PDFHexString } from 'pdf-lib';
import { getPdfjs } from '@/app/lib/pdf/pdfjsLoader';
import { loadPdfDocument } from '@/app/lib/pdf/pdfRender';
import { pdfToText } from '@/app/lib/pdf/pdfToText';
import { pdfToWord } from '@/app/lib/pdf/pdfToWord';
import { toFile, A4 } from '../helpers/fixtures';
import { tableRowsPdf, inlineBoldPdf, splitWordPdf, docxParagraphs } from './convert-b.fixtures';

const file = (bytes: Uint8Array, name = 'in.pdf') => toFile(bytes, name);

/** Non-embedded CJK font with a PREDEFINED CMap (UniJIS-UCS2-H) - typical for older Asian office software / printer drivers. */
async function predefinedCmapPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage(A4);
  const ctx = doc.context;
  const desc = ctx.register(ctx.obj({
    Type: 'FontDescriptor', FontName: 'HeiseiMin-W3', Flags: 6, FontBBox: [-123, -257, 1001, 910],
    ItalicAngle: 0, Ascent: 859, Descent: -140, CapHeight: 709, StemV: 69,
  }));
  const sysInfo = ctx.obj({});
  sysInfo.set(PDFName.of('Registry'), PDFString.of('Adobe'));
  sysInfo.set(PDFName.of('Ordering'), PDFString.of('Japan1'));
  sysInfo.set(PDFName.of('Supplement'), ctx.obj(2));
  const cid = ctx.obj({ Type: 'Font', Subtype: 'CIDFontType0', BaseFont: 'HeiseiMin-W3', FontDescriptor: desc, DW: 1000 });
  cid.set(PDFName.of('CIDSystemInfo'), sysInfo);
  const cidRef = ctx.register(cid);
  const font = ctx.register(ctx.obj({ Type: 'Font', Subtype: 'Type0', BaseFont: 'HeiseiMin-W3-UniJIS-UCS2-H', Encoding: 'UniJIS-UCS2-H', DescendantFonts: [cidRef] }));
  page.node.setFontDictionary(PDFName.of('FJ'), font);
  // UCS-2 codes of 日本語
  page.node.addContentStream(ctx.register(ctx.stream('BT /FJ 14 Tf 50 700 Td <65E5672C8A9E> Tj ET')));
  void PDFHexString;
  return doc.save();
}

describe('convert-b verifier 2 - missed: predefined CMaps are not configured (cMapUrl)', () => {
  it('loadPdfDocument() passes no cMapUrl: text set in a non-embedded CJK font with a predefined CMap is lost', async () => {
    const bytes = await predefinedCmapPdf();
    const out = await pdfToText(file(bytes));
    console.log('pdfToText output for predefined-CMap PDF:', JSON.stringify(out));
    expect(out).not.toContain('日本語');
  });

  it('...while the same PDF extracts fine once cMapUrl/cMapPacked are given (assets already exist in public/pdfjs/cmaps)', async () => {
    const pdfjs = await getPdfjs();
    const bytes = await predefinedCmapPdf();
    const cMapUrl = path.resolve(import.meta.dirname, '../../node_modules/pdfjs-dist/cmaps') + '/';
    const doc = await pdfjs.getDocument({ data: bytes, cMapUrl, cMapPacked: true }).promise;
    const tc = await (await doc.getPage(1)).getTextContent();
    const text = (tc.items as any[]).map((i) => i.str).join('');
    console.log('with cMapUrl:', JSON.stringify(text));
    expect(text).toContain('日本語');
  });
});

describe('convert-b verifier 2 - facts for the gap-based joining fix', () => {
  it('pdf.js reports usable item.width (user-space points), so gap = next.x - (prev.x + prev.width) is computable', async () => {
    const doc = await loadPdfDocument(file(await splitWordPdf()));
    const tc = await (await doc.getPage(1)).getTextContent();
    const items = (tc.items as any[]).filter((i) => i.str.trim());
    expect(items.map((i) => i.str)).toEqual(['Hel', 'lo']);
    const gap = items[1].transform[4] - (items[0].transform[4] + items[0].width);
    expect(Math.abs(gap)).toBeLessThan(0.5); // adjacent -> no space
    const doc2 = await loadPdfDocument(file(await tableRowsPdf()));
    const tc2 = await (await doc2.getPage(1)).getTextContent();
    const row = (tc2.items as any[]).filter((i) => ['Name', 'Qty'].includes(i.str));
    const gap2 = row[1].transform[4] - (row[0].transform[4] + row[0].width);
    expect(gap2).toBeGreaterThan(100); // table cell -> space/tab
  });

  it('pdf.js itself emits a whitespace item between "This is" and the bold word - extractTextFromPage throws it away', async () => {
    const doc = await loadPdfDocument(file(await inlineBoldPdf()));
    const tc = await (await doc.getPage(1)).getTextContent();
    const strs = (tc.items as any[]).map((i) => i.str);
    console.log('raw pdf.js items:', JSON.stringify(strs));
    const i = strs.indexOf('This is');
    const j = strs.indexOf('important');
    expect(strs.slice(i + 1, j).some((s) => s.trim() === '' && s.length > 0)).toBe(true);
  });

  it('pdfToWord: merged neighbouring lines are glued without a space as well (tolerance bug x glue bug)', async () => {
    const { bodyTextPdf } = await import('./convert-b.fixtures');
    const paras = (await docxParagraphs(await pdfToWord(file(await bodyTextPdf(1))))).map((p) => p.text);
    expect(paras.some((p) => /p1(Bravo|Delta|Alpha|Charlie)/.test(p))).toBe(true);
  });
});

describe('convert-b verifier 2 - PITFALL in the suggested rotated-page fix (viewport-space baseline)', () => {
  it('/Rotate 90 page whose text is NOT counter-rotated (page rotated afterwards, e.g. with the rotate tool): today lines stay separate, but in viewport space they all share one y', async () => {
    const { makePdf } = await import('../helpers/fixtures');
    const { textLines } = await import('./convert-b.fixtures');
    const bytes = await makePdf({ pages: 1, rotations: [90], lines: ['sideways one', 'sideways two', 'sideways three'] });
    // today: 4 separate lines (only the order is reversed by the sort bug)
    const today = textLines(await pdfToText(file(bytes)));
    expect([...today].reverse()).toEqual(['Page 1', 'sideways one', 'sideways two', 'sideways three']);

    // naive "group by viewport-space m[5]" would put ALL of them on one line
    const pdfjs = await getPdfjs();
    const doc = await loadPdfDocument(file(bytes));
    const page = await doc.getPage(1);
    const viewport = page.getViewport({ scale: 1 });
    const tc = await page.getTextContent();
    const rows = (tc.items as any[]).filter((i) => i.str.trim()).map((i) => {
      const m = pdfjs.Util.transform(viewport.transform, i.transform);
      return { str: i.str, vx: m[4], vy: m[5], angle: Math.round((Math.atan2(m[1], m[0]) * 180) / Math.PI) };
    });
    console.log('sideways items in viewport space:', JSON.stringify(rows));
    const ys = rows.map((r) => r.vy);
    expect(Math.max(...ys) - Math.min(...ys)).toBeLessThan(1); // identical baseline coordinate -> would collapse
    expect(new Set(rows.map((r) => r.angle)).size).toBe(1);
    expect(Math.abs(rows[0].angle)).toBe(90); // the text direction is what tells the two cases apart
  });
});

describe('convert-b verifier 2 - includeImages is dead (pass today = defect present)', () => {
  it('DOCX has no word/media and HTML has no <img> even with includeImages: true', async () => {
    const JSZip = (await import('jszip')).default;
    const { makeImagePdf } = await import('../helpers/fixtures');
    const { pdfToHtml } = await import('@/app/lib/pdf/pdfToHtml');
    const f = file(await makeImagePdf(1));
    const zip = await JSZip.loadAsync(await pdfToWord(f, { includeImages: true }));
    expect(Object.keys(zip.files).some((n) => n.startsWith('word/media'))).toBe(false);
    expect(/<img/i.test(await pdfToHtml(f, { includeImages: true }))).toBe(false);
  });
});
