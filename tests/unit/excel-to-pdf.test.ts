/**
 * excel-to-pdf — unit tests for app/lib/pdf/excelToPdf.ts (xlsx + pdf-lib, runs in Node).
 *
 * Tests whose name starts with "BUG" encode the EXPECTED behaviour and currently fail.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { excelToPdf } from '@/app/lib/pdf/excelToPdf';
import { loadPdf, pageTexts } from '../helpers/fixtures';
import { setUnicodeFontLoader, UNICODE_FONT_FILES, type UnicodeFontVariant } from '@/app/lib/pdf/unicodeText';

// The libs fetch /fonts/DejaVuSans*.ttf in the browser; Node tests read them from public/fonts.
const FONT_DIR = path.resolve(__dirname, '../../public/fonts');
beforeAll(() => {
  setUnicodeFontLoader(async (variant: UnicodeFontVariant) =>
    new Uint8Array(fs.readFileSync(path.join(FONT_DIR, UNICODE_FONT_FILES[variant]))),
  );
});
afterAll(() => setUnicodeFontLoader(null));

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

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

async function makeXlsx(build: (wb: ExcelJS.Workbook) => void, name = 'book.xlsx'): Promise<File> {
  const wb = new ExcelJS.Workbook();
  build(wb);
  const buf = await wb.xlsx.writeBuffer();
  return new File([new Uint8Array(buf as ArrayBuffer)], name, { type: XLSX_MIME });
}

describe('excelToPdf — working behaviour', () => {
  it('converts a small single-sheet workbook: every short cell value is in the PDF (A4 portrait)', async () => {
    const file = await makeXlsx((wb) => {
      const s = wb.addWorksheet('Fruit');
      s.addRow(['Name', 'Qty', 'Price']);
      s.addRow(['Apple', 3, 1.2]);
      s.addRow(['Banana', 12, 0.5]);
    });
    const out = await excelToPdf(file);
    const doc = await loadPdf(out);
    expect(doc.getPageCount()).toBe(1);
    expect(Object.values(doc.getPage(0).getSize())).toEqual([595, 842]);
    const text = (await pageTexts(out)).join(' ');
    for (const v of ['Name', 'Qty', 'Price', 'Apple', '3', '1.2', 'Banana', '12', '0.5']) expect(text).toContain(v);
  });

  it('keeps the rows in order, one baseline per row, columns left to right', async () => {
    const file = await makeXlsx((wb) => {
      const s = wb.addWorksheet('S');
      s.addRow(['r1c1', 'r1c2']);
      s.addRow(['r2c1', 'r2c2']);
    });
    const items = (await pageItems(await excelToPdf(file)))[0];
    const at = (t: string) => items.find((i) => i.str === t)!;
    expect(at('r1c1').y).toBeGreaterThan(at('r2c1').y);
    expect(Math.round(at('r1c1').y)).toBe(Math.round(at('r1c2').y));
    expect(at('r1c1').x).toBeLessThan(at('r1c2').x);
  });

  it('`sheets` option of the lib selects a single sheet', async () => {
    const file = await makeXlsx((wb) => {
      wb.addWorksheet('First').addRow(['alpha']);
      wb.addWorksheet('Second').addRow(['beta']);
    });
    const out = await excelToPdf(file, { sheets: [1] });
    const text = (await pageTexts(out)).join(' ');
    expect(text).toContain('beta');
    expect(text).not.toContain('alpha');
  });

  it('page size / orientation options work and do not leak between calls', async () => {
    const file = await makeXlsx((wb) => { wb.addWorksheet('S').addRow(['x']); });
    const a = await excelToPdf(file, { pageSize: 'Letter', orientation: 'landscape' });
    expect(Object.values((await loadPdf(a)).getPage(0).getSize())).toEqual([792, 612]);
    const b = await excelToPdf(file, { pageSize: 'Letter' });
    expect(Object.values((await loadPdf(b)).getPage(0).getSize())).toEqual([612, 792]);
  });
});

describe('excelToPdf — multiple sheets', () => {
  it('BUG: a workbook with two sheets must convert (currently: TypeError "Cannot read properties of undefined (reading \'drawText\')")', async () => {
    const file = await makeXlsx((wb) => {
      wb.addWorksheet('First').addRow(['alpha']);
      wb.addWorksheet('Second').addRow(['beta']);
    });
    const out = await excelToPdf(file);
    const texts = await pageTexts(out);
    expect(texts.length).toBe(2);
    expect(texts[0]).toContain('alpha');
    expect(texts[0]).toContain('Sheet: First');
    expect(texts[1]).toContain('beta');
    expect(texts[1]).toContain('Sheet: Second');
  });

  it('BUG: three sheets — each "Sheet: <name>" header must sit on the first page of ITS sheet', async () => {
    const file = await makeXlsx((wb) => {
      wb.addWorksheet('One').addRow(['v1']);
      wb.addWorksheet('Two').addRow(['v2']);
      wb.addWorksheet('Three').addRow(['v3']);
    });
    const texts = await pageTexts(await excelToPdf(file));
    expect(texts.length).toBe(3);
    ['One', 'Two', 'Three'].forEach((name, i) => {
      expect(texts[i]).toContain(`Sheet: ${name}`);
      expect(texts[i]).toContain(`v${i + 1}`);
    });
  });

  it('BUG: an empty sheet next to a filled one must not break the conversion', async () => {
    const file = await makeXlsx((wb) => {
      wb.addWorksheet('Data').addRow(['filled']);
      wb.addWorksheet('Blank');
    });
    const out = await excelToPdf(file);
    expect((await pageTexts(out)).join(' ')).toContain('filled');
  });
});

describe('excelToPdf — cell values', () => {
  it('BUG: numeric 0 and boolean FALSE must be printed, not dropped', async () => {
    const file = await makeXlsx((wb) => {
      const s = wb.addWorksheet('S');
      s.addRow(['Item', 'Stock', 'Active']);
      s.addRow(['Widget', 0, false]);
    });
    const items = (await pageItems(await excelToPdf(file)))[0].map((i) => i.str);
    expect(items).toContain('0');
    expect(items.map((s) => s.toLowerCase())).toContain('false');
  });

  it('BUG: date cells must be printed as dates, not as Excel serial numbers (45306)', async () => {
    const file = await makeXlsx((wb) => {
      const s = wb.addWorksheet('S');
      s.addRow(['Invoice date']);
      const r = s.addRow([new Date(Date.UTC(2024, 0, 15))]);
      r.getCell(1).numFmt = 'yyyy-mm-dd';
    });
    const text = (await pageTexts(await excelToPdf(file))).join(' ');
    expect(text).not.toContain('45306');
    expect(text).toContain('2024-01-15');
  });

  it('BUG: number formats (currency, percent) must be honoured and float noise must not leak', async () => {
    const file = await makeXlsx((wb) => {
      const s = wb.addWorksheet('S');
      s.addRow(['Price', 'Tax', 'Sum']);
      const r = s.addRow([1234.5, 0.15, 0.1 + 0.2]);
      r.getCell(1).numFmt = '"$"#,##0.00';
      r.getCell(2).numFmt = '0%';
      r.getCell(3).numFmt = '0.00';
    });
    const text = (await pageTexts(await excelToPdf(file))).join(' ');
    expect(text).toContain('$1,234.50');
    expect(text).toContain('15%');
    expect(text).toContain('0.30');
    expect(text).not.toContain('0.3000000');
  });

  it('BUG: ordinary text longer than ~14 characters must not be cut to "Internation..." (6-column sheet)', async () => {
    const file = await makeXlsx((wb) => {
      const s = wb.addWorksheet('S');
      s.addRow(['Company', 'A', 'B', 'C', 'D', 'E']);
      s.addRow(['International Business Machines', 1, 2, 3, 4, 5]);
    });
    const text = (await pageTexts(await excelToPdf(file))).join(' ').replace(/\s+/g, ' ');
    expect(text).not.toContain('...');
    expect(text).toContain('International Business Machines');
  });

  it('BUG: a wide sheet (26 columns) must keep its values instead of printing "..." in every cell', async () => {
    const file = await makeXlsx((wb) => {
      const s = wb.addWorksheet('Wide');
      s.addRow(Array.from({ length: 26 }, (_, i) => `Header${i + 1}`));
      s.addRow(Array.from({ length: 26 }, (_, i) => `Value${i + 1}`));
    });
    const text = (await pageTexts(await excelToPdf(file))).join(' ');
    const missing = Array.from({ length: 26 }, (_, i) => `Value${i + 1}`).filter((v) => !text.includes(v));
    expect(missing, `cell values missing from the PDF: ${missing.length}/26`).toEqual([]);
  });

  it('BUG: Cyrillic cell text must convert instead of failing with "WinAnsi cannot encode"', async () => {
    const file = await makeXlsx((wb) => {
      const s = wb.addWorksheet('S');
      s.addRow(['Назва', 'Кількість']);
      s.addRow(['Яблуко', 3]);
    });
    const out = await excelToPdf(file);
    expect((await pageTexts(out)).join(' ')).toContain('Яблуко');
  });

  it('BUG: a Cyrillic SHEET NAME must not abort a multi-sheet conversion either', async () => {
    const file = await makeXlsx((wb) => {
      wb.addWorksheet('Аркуш1').addRow(['a']);
      wb.addWorksheet('Аркуш2').addRow(['b']);
    });
    await expect(excelToPdf(file)).resolves.toBeInstanceOf(Uint8Array);
  });

  it('BUG: multi-line cells ("wrap text") must not overprint the row below', async () => {
    const file = await makeXlsx((wb) => {
      const s = wb.addWorksheet('S');
      s.addRow(['first line\nsecond line\nthird line']);
      s.addRow(['row below']);
    });
    const items = (await pageItems(await excelToPdf(file)))[0];
    const below = items.find((i) => i.str === 'row below')!;
    const third = items.find((i) => i.str.includes('third line'));
    expect(third, 'third line of the cell missing').toBeTruthy();
    // the continuation lines of row 1 must stay above the baseline area of row 2
    expect(third!.y).toBeGreaterThan(below.y + below.size * 0.5);
  });
});

describe('excelToPdf — long sheets', () => {
  const longSheet = (rows: number) => makeXlsx((wb) => {
    const s = wb.addWorksheet('Long');
    s.addRow(['No', 'Label']);
    for (let i = 1; i <= rows; i++) s.addRow([i, `row-${i}-end`]);
  });

  it('BUG: 300 rows (fitToPage, the only mode the UI uses) must paginate with a readable font, not shrink to ~1.5pt on one page', async () => {
    const out = await excelToPdf(await longSheet(300), { fitToPage: true });
    const doc = await loadPdf(out);
    const items = await pageItems(out);
    const minSize = Math.min(...items.flat().map((i) => i.size));
    expect(minSize, `smallest font size used: ${minSize.toFixed(2)}pt`).toBeGreaterThanOrEqual(6);
    expect(doc.getPageCount()).toBeGreaterThan(1);
    expect(items.flat().some((i) => i.str === 'row-300-end')).toBe(true);
  });

  it('BUG: fitToPage=false — rows after the first page must go onto the NEW page, not be overprinted on page 1', async () => {
    const out = await excelToPdf(await longSheet(100), { fitToPage: false });
    const items = await pageItems(out);
    expect(items.length).toBeGreaterThan(1);
    const emptyPages = items.map((p, i) => (p.length === 0 ? i + 1 : 0)).filter(Boolean);
    expect(emptyPages, `pages without any text: ${emptyPages.join(',')}`).toEqual([]);
    const seen = new Map<string, string>();
    let collisions = 0;
    for (const it of items[0]) {
      const key = `${Math.round(it.x)}:${Math.round(it.y)}`;
      if (seen.has(key) && seen.get(key) !== it.str) collisions++;
      seen.set(key, it.str);
    }
    expect(collisions, 'different cells printed at the same position on page 1').toBe(0);
  });
});

describe('excelToPdf — bad input', () => {
  it('BUG: a workbook without any data must not be reported as a successful conversion of a blank page', async () => {
    const file = await makeXlsx((wb) => { wb.addWorksheet('Empty'); });
    let ok = false;
    try {
      const out = await excelToPdf(file);
      ok = (await pageItems(out)).flat().length > 0;
    } catch {
      ok = true; // a clear error is fine
    }
    expect(ok, 'blank PDF returned without any error').toBe(true);
  });

  it('BUG: zero-byte ".xlsx" must be rejected with an error, not converted into a blank PDF', async () => {
    await expect(excelToPdf(new File([], 'empty.xlsx', { type: XLSX_MIME }))).rejects.toThrow();
  });

  it('BUG: a non-spreadsheet file renamed to .xlsx (here: a PDF header) must be rejected, not "converted" as if it were CSV text', async () => {
    await expect(excelToPdf(new File(['%PDF-1.4\n1 0 obj\n<<>>\nendobj\n'], 'fake.xlsx', { type: XLSX_MIME }))).rejects.toThrow();
  });
});

describe('excel-to-pdf — what the UI promises vs. what it wires up', () => {
  const root = path.resolve(__dirname, '../..');
  const toolView = fs.readFileSync(path.join(root, 'app/components/ToolView.tsx'), 'utf8');
  const toolsMeta = fs.readFileSync(path.join(root, 'app/data/toolsMeta.ts'), 'utf8');

  it('BUG: tool is listed in ToolsPanel but missing from toolsMeta (page is a hard 404 because dynamicParams=false)', () => {
    expect(/'excel-to-pdf'\s*:/.test(toolsMeta), "toolsMeta has no 'excel-to-pdf' entry").toBe(true);
  });

  it('BUG: step 2 promises "Choose sheets to include" but ToolView never passes `sheets` to excelToPdf', () => {
    const en = JSON.parse(fs.readFileSync(path.join(root, 'i18n/locales/en.json'), 'utf8'));
    const promises = /'excel-to-pdf':[^\n]*Choose sheets to include/.test(toolView) ||
      /sheets/i.test(en['tools.view.excel-to-pdf.steps.2'] ?? '');
    const start = toolView.indexOf("} else if (tool.id === 'excel-to-pdf') {");
    const call = toolView.slice(start, toolView.indexOf("} else if (tool.id === 'compress')", start));
    const wired = /sheets\s*:/.test(call);
    expect(promises && !wired, 'sheet selection promised but not wired').toBe(false);
  });
});

// ── added by the convert-d verifier (defects the audit missed or left untested, verified) ──
describe('excelToPdf — verifier additions', () => {
  it('an EMPTY first sheet followed by a filled one converts today (the multi-sheet crash needs a non-empty first sheet)', async () => {
    const XLSX = await import('xlsx');
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([]), 'Blank');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['filled']]), 'Data');
    const bytes = new Uint8Array(XLSX.write(wb, { bookType: 'xlsx', type: 'array' }));
    const out = await excelToPdf(new File([bytes], 'b.xlsx', { type: XLSX_MIME }));
    expect((await pageTexts(out)).join(' ')).toContain('filled');
  });

  it('BUG (low): a very long sheet (130k rows) must not die with "Maximum call stack size exceeded" (Math.max(...rows))', async () => {
    const XLSX = await import('xlsx');
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(Array.from({ length: 130_000 }, (_, i) => [i])), 'Big');
    const bytes = new Uint8Array(XLSX.write(wb, { bookType: 'xlsx', type: 'array' }));
    let message = '';
    try {
      await excelToPdf(new File([bytes], 'big.xlsx', { type: XLSX_MIME }));
    } catch (e: any) {
      message = String(e?.message ?? e);
    }
    // converting, or refusing with a clear "too many rows" message, are both fine — a raw RangeError is not
    expect(message).not.toMatch(/call stack/i);
  }, 300_000);

  it('BUG (low): hidden sheets must not be printed when the caller did not ask for them explicitly', async () => {
    const XLSX = await import('xlsx');
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['visible data']]), 'Report');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['secret salary']]), 'Hidden');
    wb.Workbook = { Sheets: [{ Hidden: 0 }, { Hidden: 1 }] } as any;
    const bytes = new Uint8Array(XLSX.write(wb, { bookType: 'xlsx', type: 'array' }));
    const out = await excelToPdf(new File([bytes], 'h.xlsx', { type: XLSX_MIME }));
    const text = (await pageTexts(out)).join(' ');
    expect(text).toContain('visible data');
    expect(text).not.toContain('secret salary');
  });
});

describe('excelToPdf — guard for the bad-input fix (verifier)', () => {
  // Web apps routinely "export to Excel" as an HTML table / TSV / SpreadsheetML file named .xls.
  // These convert today; a strict "PK or D0CF magic bytes only" check would break them.
  it('text-based .xls exports (HTML table, TSV, SpreadsheetML 2003) keep converting', async () => {
    const samples: Array<[string, string]> = [
      ['html.xls', '<html><body><table><tr><th>Name</th><th>Qty</th></tr><tr><td>Apple</td><td>3</td></tr></table></body></html>'],
      ['tsv.xls', 'Name\tQty\nApple\t3\n'],
      ['xml2003.xls', '<?xml version="1.0"?><?mso-application progid="Excel.Sheet"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="S"><Table><Row><Cell><Data ss:Type="String">Name</Data></Cell></Row><Row><Cell><Data ss:Type="String">Apple</Data></Cell></Row></Table></Worksheet></Workbook>'],
    ];
    for (const [name, body] of samples) {
      const out = await excelToPdf(new File([body], name, { type: 'application/vnd.ms-excel' }));
      expect((await pageTexts(out)).join(' '), name).toContain('Apple');
    }
  });
});
