/**
 * convert-d (html-to-pdf, word-to-pdf, excel-to-pdf) — defects found by the VERIFIER pass that the
 * first audit did not file. Same convention: "BUG" tests encode the expected behaviour and fail today.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';

vi.mock('mammoth', async () => {
  const m: any = await import('mammoth/mammoth.browser.js');
  const lib = m.convertToHtml ? m : m.default;
  return { ...lib, default: lib };
});

import ExcelJS from 'exceljs';
import * as XLSX from 'xlsx';
import { Document, Packer, Paragraph, TextRun } from 'docx';
import { htmlToPdf } from '@/app/lib/pdf/htmlToPdf';
import { wordToPdf } from '@/app/lib/pdf/wordToPdf';
import { excelToPdf } from '@/app/lib/pdf/excelToPdf';
import { pageTexts } from '../helpers/fixtures';
import fs from 'node:fs';
import path from 'node:path';
import { setUnicodeFontLoader, UNICODE_FONT_FILES, type UnicodeFontVariant } from '@/app/lib/pdf/unicodeText';

// The libs fetch /fonts/DejaVuSans*.ttf in the browser; Node tests read them from public/fonts.
const FONT_DIR = path.resolve(__dirname, '../../public/fonts');
beforeAll(() => {
  setUnicodeFontLoader(async (variant: UnicodeFontVariant) =>
    new Uint8Array(fs.readFileSync(path.join(FONT_DIR, UNICODE_FONT_FILES[variant]))),
  );
});
afterAll(() => setUnicodeFontLoader(null));

interface Run { str: string; x: number; w: number }

async function runs(bytes: Uint8Array): Promise<{ width: number; runs: Run[] }[]> {
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.js');
  const lib = pdfjs.getDocument ? pdfjs : pdfjs.default;
  const doc = await lib.getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
  const out: { width: number; runs: Run[] }[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const c = await page.getTextContent();
    out.push({
      width: page.view[2],
      runs: c.items.filter((it: any) => it.str?.trim()).map((it: any) => ({ str: it.str, x: it.transform[4], w: it.width })),
    });
  }
  await doc.destroy();
  return out;
}

// Upper-case text is ~0.68em wide in Helvetica; both libs wrap with a fixed 0.6em-per-character guess.
const CAPS = Array.from({ length: 60 }, () => 'WARNING IMPORTANT MESSAGE COMPANY ANNOUNCEMENT').join(' ');

describe('line wrapping uses a 0.6em guess instead of real glyph widths', () => {
  it('BUG: htmlToPdf — an ALL-CAPS paragraph must stay inside the page (today lines run past the right page edge and are cut off)', async () => {
    const pages = await runs(await htmlToPdf(`<p>${CAPS}</p>`));
    const clipped = pages.flatMap((p) => p.runs.filter((r) => r.x + r.w > p.width));
    const maxRight = Math.max(...pages.flatMap((p) => p.runs.map((r) => r.x + r.w)));
    expect(clipped.length, `${clipped.length} lines end beyond the page edge (max right = ${maxRight.toFixed(1)}pt on a 595pt page)`).toBe(0);
  });

  it('wordToPdf — an ALL-CAPS paragraph stays inside the page (50pt margins absorb the bad estimate; passes today)', async () => {
    const buf = await Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph({ children: [new TextRun(CAPS)] })] }] }));
    const file = new File([new Uint8Array(buf)], 'caps.docx');
    const pages = await runs(await wordToPdf(file));
    const clipped = pages.flatMap((p) => p.runs.filter((r) => r.x + r.w > p.width));
    const maxRight = Math.max(...pages.flatMap((p) => p.runs.map((r) => r.x + r.w)));
    expect(clipped.length, `${clipped.length} lines end beyond the page edge (max right = ${maxRight.toFixed(1)}pt on a 595pt page)`).toBe(0);
  });
});

describe('excelToPdf — hidden sheets and very long sheets', () => {
  // Fails today because of the multi-sheet crash (excel-multi-sheet-crash). It is here as a guard for that fix:
  // once all sheets are converted, hidden sheets (workbook.Workbook.Sheets[i].Hidden) must be skipped —
  // verified: excelToPdf(file, { sheets: [1] }) prints the hidden sheet's cells, nothing in the lib looks at `Hidden`.
  it('BUG: visible + hidden sheet — only the visible one is converted (Excel never prints hidden sheets)', async () => {
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet('Visible').addRow(['public-data']);
    wb.addWorksheet('Secret', { state: 'hidden' }).addRow(['salary-secret']);
    const buf = await wb.xlsx.writeBuffer();
    const text = (await pageTexts(await excelToPdf(new File([new Uint8Array(buf as ArrayBuffer)], 'h.xlsx')))).join(' ');
    expect(text).toContain('public-data');
    expect(text).not.toContain('salary-secret');
  });

  it('BUG (low): a 200k-row sheet must not die with "Maximum call stack size exceeded" (Math.max(...rows))', async () => {
    const ws = XLSX.utils.aoa_to_sheet(Array.from({ length: 200_000 }, (_, i) => [i]));
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, ws, 'S');
    const buf = XLSX.write(book, { type: 'array', bookType: 'xlsx' });
    let message = '';
    try {
      await excelToPdf(new File([buf], 'big.xlsx'));
    } catch (e: any) {
      message = String(e?.message ?? e);
    }
    // converting or refusing with a clear "too many rows" message are both fine — a raw RangeError is not
    expect(message).not.toMatch(/call stack/i);
  }, 300_000);
});

// ── second verifier pass: reproductions that fail FOR THE CLAIMED REASON + guards for the fixes ──
describe('convert-d — second verifier pass', () => {
  it('BUG: the arrow Word REALLY inserts for "-->" (w:sym Wingdings F0E0, mammoth maps it to U+1F86A) must not abort; DejaVu Sans lacks that glyph, so the Unicode-font fix needs a fallback instead of drawing glyph 0', async () => {
    const { SymbolRun } = await import('docx');
    const buf = await Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph({ children: [
      new TextRun('Open Settings '), new SymbolRun({ char: 'F0E0', symbolfont: 'Wingdings' }), new TextRun(' Privacy'),
    ] })] }] }));
    const out = await wordToPdf(new File([new Uint8Array(buf)], 'arrow.docx'));
    const text = (await pageTexts(out)).join(' ');
    expect(text).toContain('Open Settings');
    expect(text).toContain('Privacy');
    // a glyph the embedded font does not have must be substituted ("->", "?"), not emitted as .notdef (pdfjs reads it back as NUL)
    expect(text.includes(String.fromCharCode(0)), 'text contains NUL (.notdef glyph drawn)').toBe(false);
  });

  it('BUG: classic Excel workbook "Sheet1 with data + empty Sheet2/Sheet3" must convert to ONE page (real empty sheets carry <dimension ref="A1"/>, so sheet_to_json returns [[""]] and the `data.length === 0` skip never fires)', async () => {
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet('Sheet1').addRow(['only-data']);
    wb.addWorksheet('Sheet2');
    wb.addWorksheet('Sheet3');
    const buf = await wb.xlsx.writeBuffer();
    const texts = await pageTexts(await excelToPdf(new File([new Uint8Array(buf as ArrayBuffer)], 'classic.xlsx')));
    expect(texts.join(' ')).toContain('only-data');
    expect(texts.length, 'empty sheets must not produce (blank, bordered) pages').toBe(1);
  });

  it('BUG: htmlToPdf — a literal "<" in the text must not swallow everything up to the next ">" (silent text loss: "if a d then stop")', async () => {
    const text = (await pageTexts(await htmlToPdf('<p>if a < b and c > d then stop</p>'))).join(' ').replace(/\s+/g, ' ');
    expect(text).toContain('b and c');
  });
});
