/**
 * word-to-pdf — unit tests for app/lib/pdf/wordToPdf.ts.
 *
 * The lib calls mammoth.convertToHtml({ arrayBuffer }) which only exists in mammoth's BROWSER
 * build (the Node build wants { buffer } / { path }). The site only ever runs the browser build,
 * so the test swaps in the same bundle the browser gets.
 *
 * Tests whose name starts with "BUG" encode the EXPECTED behaviour and currently fail.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('mammoth', async () => {
  const m: any = await import('mammoth/mammoth.browser.js');
  const lib = m.convertToHtml ? m : m.default;
  return { ...lib, default: lib };
});

import { wordToPdf } from '@/app/lib/pdf/wordToPdf';
import {
  Document, Packer, Paragraph, TextRun, HeadingLevel, Table, TableRow, TableCell, ImageRun,
} from 'docx';
import JSZip from 'jszip';
import { loadPdf, pageTexts, makePng } from '../helpers/fixtures';
import { setUnicodeFontLoader, UNICODE_FONT_FILES, type UnicodeFontVariant } from '@/app/lib/pdf/unicodeText';

// The libs fetch /fonts/DejaVuSans*.ttf in the browser; Node tests read them from public/fonts.
const FONT_DIR = path.resolve(__dirname, '../../public/fonts');
beforeAll(() => {
  setUnicodeFontLoader(async (variant: UnicodeFontVariant) =>
    new Uint8Array(fs.readFileSync(path.join(FONT_DIR, UNICODE_FONT_FILES[variant]))),
  );
});
afterAll(() => setUnicodeFontLoader(null));

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

interface TextItem { str: string; x: number; y: number; size: number; width: number }

async function pageItems(bytes: Uint8Array): Promise<TextItem[][]> {
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.js');
  const lib = pdfjs.getDocument ? pdfjs : pdfjs.default;
  const doc = await lib.getDocument({ data: new Uint8Array(bytes), verbosity: 0, useSystemFonts: true }).promise;
  const out: TextItem[][] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const content = await page.getTextContent();
    out.push(
      content.items
        .filter((it: any) => it.str && it.str.trim())
        .map((it: any) => ({ str: it.str, x: it.transform[4], y: it.transform[5], size: Math.abs(it.transform[3]), width: it.width })),
    );
  }
  await doc.destroy();
  return out;
}

async function makeDocx(children: any[], name = 'document.docx'): Promise<File> {
  const doc = new Document({ sections: [{ children }] });
  const buf = await Packer.toBuffer(doc);
  return new File([new Uint8Array(buf)], name, { type: DOCX_MIME });
}

const para = (text: string) => new Paragraph({ children: [new TextRun(text)] });

describe('wordToPdf — working behaviour', () => {
  it('converts a simple DOCX: all text lands in the PDF on an A4 page', async () => {
    const file = await makeDocx([
      new Paragraph({ text: 'Quarterly Report', heading: HeadingLevel.HEADING_1 }),
      para('Revenue grew in the third quarter.'),
      para('Costs stayed flat.'),
    ]);
    const out = await wordToPdf(file);
    const doc = await loadPdf(out);
    expect(doc.getPageCount()).toBe(1);
    const { width, height } = doc.getPage(0).getSize();
    expect([width, height]).toEqual([595, 842]);
    const text = (await pageTexts(out)).join(' ');
    expect(text).toContain('Quarterly Report');
    expect(text).toContain('Revenue grew in the third quarter.');
    expect(text).toContain('Costs stayed flat.');
  });

  it('paginates a long document: every page has text, nothing outside the page, last paragraph present', async () => {
    const paras = Array.from({ length: 150 }, (_, i) =>
      para(`Paragraph ${i + 1} lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor marker${i + 1}end.`));
    const out = await wordToPdf(await makeDocx(paras));
    const doc = await loadPdf(out);
    expect(doc.getPageCount()).toBeGreaterThan(1);
    const items = await pageItems(out);
    expect(items.every((p) => p.length > 0)).toBe(true);
    expect(items.flat().every((it) => it.y >= 0 && it.y <= 842)).toBe(true);
    expect(items[items.length - 1].some((it) => it.str.includes('marker150end'))).toBe(true);
  });

  it('honours pageSize / orientation of the lib and does not leak between calls', async () => {
    const file = await makeDocx([para('x')]);
    const a = await wordToPdf(file, { pageSize: 'Letter', orientation: 'landscape' });
    expect(Object.values((await loadPdf(a)).getPage(0).getSize())).toEqual([792, 612]);
    const b = await wordToPdf(file, { pageSize: 'Letter' });
    expect(Object.values((await loadPdf(b)).getPage(0).getSize())).toEqual([612, 792]);
  });

  it('rejects a legacy OLE2 .doc with a clear message', async () => {
    const ole = new Uint8Array(1024);
    ole.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    await expect(wordToPdf(new File([ole], 'legacy.doc', { type: 'application/msword' }))).rejects.toThrow(/Old DOC format/);
  });

  it('rejects zero-byte, non-zip and wrong-extension uploads with a clear message', async () => {
    await expect(wordToPdf(new File([], 'empty.docx'))).rejects.toThrow(/Invalid or corrupted DOCX/);
    await expect(wordToPdf(new File(['%PDF-1.4 not a docx'], 'fake.docx'))).rejects.toThrow(/Invalid or corrupted DOCX/);
    await expect(wordToPdf(new File(['hello'], 'notes.txt'))).rejects.toThrow(/Unsupported file format/);
  });

  it('rejects a truncated DOCX (zip header but corrupt body) with a readable message', async () => {
    const good = await makeDocx([para('x')]);
    const bytes = new Uint8Array(await good.arrayBuffer()).slice(0, 200);
    await expect(wordToPdf(new File([bytes], 'broken.docx'))).rejects.toThrow(/Invalid DOCX|corrupted|Failed to convert/i);
  });
});

describe('wordToPdf — text fidelity', () => {
  it('BUG: a Ukrainian / Cyrillic DOCX must convert instead of failing with "WinAnsi cannot encode"', async () => {
    const file = await makeDocx([para('Договір оренди № 5'), para('Сторони домовились про наступне.')]);
    const out = await wordToPdf(file);
    expect((await pageTexts(out)).join(' ')).toContain('Договір');
  });

  it('BUG: CJK text must not abort the conversion', async () => {
    await expect(wordToPdf(await makeDocx([para('合同 第一条')]))).resolves.toBeInstanceOf(Uint8Array);
  });

  it('BUG: symbols Word inserts all the time (→ autocorrect arrow, ≥, ✓, non-breaking hyphen U+2011) must not abort the conversion', async () => {
    await expect(wordToPdf(await makeDocx([para('Step 1 → Step 2')]))).resolves.toBeInstanceOf(Uint8Array);
    await expect(wordToPdf(await makeDocx([para('Score ≥ 90 ✓')]))).resolves.toBeInstanceOf(Uint8Array);
    await expect(wordToPdf(await makeDocx([para('state‑of‑the‑art')]))).resolves.toBeInstanceOf(Uint8Array);
  });

  it('BUG: "&", "<", ">" in the document must be printed literally, not as &amp; &lt; &gt;', async () => {
    const out = await wordToPdf(await makeDocx([para('AT&T R&D: if a < b then b > a')]));
    const text = (await pageTexts(out)).join(' ');
    expect(text).not.toMatch(/&amp;|&lt;|&gt;/);
    expect(text).toContain('AT&T R&D: if a < b then b > a');
  });

  it('BUG: paragraphs and headings must start on their own line (not one run-on block of text)', async () => {
    const out = await wordToPdf(await makeDocx([
      new Paragraph({ text: 'Heading One', heading: HeadingLevel.HEADING_1 }),
      para('First paragraph.'),
      para('Second paragraph.'),
      para('Third paragraph.'),
    ]));
    const items = (await pageItems(out))[0];
    const ys = ['Heading One', 'First paragraph.', 'Second paragraph.', 'Third paragraph.']
      .map((needle) => items.find((it) => it.str.includes(needle))?.y);
    expect(ys.every((y) => typeof y === 'number')).toBe(true);
    expect(new Set(ys.map((y) => Math.round(y as number))).size).toBe(4);
  });

  it('BUG: table rows must stay rows (each row on its own line)', async () => {
    const row = (...cells: string[]) => new TableRow({ children: cells.map((c) => new TableCell({ children: [new Paragraph(c)] })) });
    const out = await wordToPdf(await makeDocx([
      new Table({ rows: [row('Name', 'Qty'), row('Apple', '3'), row('Banana', '12')] }),
    ]));
    const items = (await pageItems(out))[0];
    const yOf = (needle: string) => items.find((it) => it.str.includes(needle))?.y;
    const ys = [yOf('Name'), yOf('Apple'), yOf('Banana')];
    expect(ys.every((y) => typeof y === 'number')).toBe(true);
    expect(new Set(ys.map((y) => Math.round(y as number))).size).toBe(3);
  });

  it('BUG: an embedded picture must not silently vanish (PDF has no image XObject at all)', async () => {
    const png = await makePng(200, 100);
    const out = await wordToPdf(await makeDocx([
      para('Figure 1 below'),
      new Paragraph({ children: [new ImageRun({ data: Buffer.from(png), transformation: { width: 200, height: 100 } })] }),
    ]));
    const raw = Buffer.from(out).toString('latin1');
    const doc = await loadPdf(out);
    const hasImage = /\/Subtype\s*\/Image/.test(raw) ||
      doc.context.enumerateIndirectObjects().some(([, o]) => String(o).includes('/Subtype /Image'));
    expect(hasImage, 'no image object in the output PDF').toBe(true);
  });

  it('BUG: a long unbreakable word must stay inside the page', async () => {
    const out = await wordToPdf(await makeDocx([para('See https://example.com/' + 'averyveryverylongpathsegment/'.repeat(8) + ' ok')]));
    const items = (await pageItems(out)).flat();
    const overflow = items.filter((it) => it.x + it.width > 595);
    expect(overflow.length, 'text runs ending beyond the page width').toBe(0);
  });

  it('a zip that is not a Word document (xlsx renamed to .docx) is rejected with a clear message', async () => {
    const zip = new JSZip();
    zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>');
    zip.file('xl/workbook.xml', '<workbook/>');
    const bytes = await zip.generateAsync({ type: 'uint8array' });
    let message = '';
    try {
      await wordToPdf(new File([bytes], 'sheet.docx'));
    } catch (e: any) {
      message = String(e?.message ?? e);
    }
    expect(message, 'conversion "succeeded" on a non-Word zip').not.toBe('');
    // message must be understandable for an end user, not a raw library stack fragment
    expect(message).toMatch(/not a (valid )?Word|Invalid DOCX|valid \.docx/i);
  });
});

describe('word-to-pdf — what the UI promises vs. what the lib does', () => {
  const root = path.resolve(__dirname, '../..');
  const toolView = fs.readFileSync(path.join(root, 'app/components/ToolView.tsx'), 'utf8');
  const toolsPanel = fs.readFileSync(path.join(root, 'app/components/ToolsPanel.tsx'), 'utf8');
  const toolsMeta = fs.readFileSync(path.join(root, 'app/data/toolsMeta.ts'), 'utf8');

  it('BUG: tool is listed in ToolsPanel but missing from toolsMeta (page is a hard 404 because dynamicParams=false)', () => {
    expect(/'word-to-pdf'\s*:/.test(toolsMeta), "toolsMeta has no 'word-to-pdf' entry").toBe(true);
  });

  it('BUG: ".doc" is advertised (accept attribute, upload text, card description) but every real .doc is rejected', async () => {
    const ole = new Uint8Array(1024);
    ole.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    const docRejected = await wordToPdf(new File([ole], 'legacy.doc')).then(() => false, () => true);
    const configLine = toolView.split('\n').find((l) => l.includes("'word-to-pdf':") && l.includes('acceptTypes')) ?? '';
    const cardLine = toolsPanel.split('\n').find((l) => l.includes("id: 'word-to-pdf'")) ?? '';
    const advertisesDoc = /acceptTypes:\s*'[^']*\.doc,/.test(configLine) || /\.doc or \.docx/.test(configLine) || /DOCX \/ DOC/.test(cardLine);
    expect(docRejected && advertisesDoc, '.doc is advertised but unsupported').toBe(false);
  });
});

// ── added by the convert-d verifier (defect the audit missed, verified) ──
describe('wordToPdf — inline formatting (verifier)', () => {
  it('BUG: bold / italic runs must not inject spaces — "manual ," / "un believ able"', async () => {
    const out = await wordToPdf(await makeDocx([new Paragraph({ children: [
      new TextRun('Read the '), new TextRun({ text: 'manual', bold: true }), new TextRun(', then un'),
      new TextRun({ text: 'believ', italics: true }), new TextRun('able.'),
    ] })]));
    const text = (await pageTexts(out)).join(' ').replace(/\s+/g, ' ');
    expect(text).toContain('Read the manual, then unbelievable.');
  });

  it('typographic characters that ARE in WinAnsi (smart quotes, dashes, ellipsis, bullet, €, ™) convert today', async () => {
    const out = await wordToPdf(await makeDocx([para('“Smart quotes” — dash … ellipsis • bullet € ™ ‘single’')]));
    expect((await pageTexts(out)).join(' ')).toContain('“Smart quotes” — dash … ellipsis • bullet € ™ ‘single’');
  });
});
