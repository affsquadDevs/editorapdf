import { describe, it, expect } from 'vitest';
import ExcelJS from 'exceljs';
import { pdfToExcel, type PdfToExcelOptions } from '@/app/lib/pdf/pdfToExcel';
import { makeTablePdf, makePdf, toFile } from '../helpers/fixtures';
import {
  BASIC_ROWS,
  tablePdf,
  rotatedTablePdf,
  offsetBoxTablePdf,
  textlessPdf,
  passwordProtectedPdf,
  cyrillicTablePdf,
  readXlsx,
  trimRows,
  unordered,
} from './convert-c.fixtures';

const SECOND_PAGE = [
  ['Code', 'City', 'Zip'],
  ['K1', 'Kyiv', 'UA-01001'],
  ['L2', 'Lviv', 'UA-79000'],
];

async function sheetsOf(bytes: Uint8Array, opts: PdfToExcelOptions = {}, name = 'table.pdf') {
  return readXlsx(await pdfToExcel(toFile(bytes, name), opts));
}

/**
 * Layout tests must not care whether "1.20" is stored as text or as the number 1.2
 * (that is covered by its own test), so numeric-looking cells are normalised on both sides.
 */
function normCell(value: unknown): string {
  const s = String(value ?? '');
  return /^-?\d{1,3}(,\d{3})*(\.\d+)?$|^-?\d+(\.\d+)?$/.test(s) && !/^0\d/.test(s)
    ? String(Number(s.replace(/,/g, '')))
    : s;
}
const norm = (rows: unknown[][]) => trimRows(rows).map((r) => r.map(normCell));
const same = (rows: unknown[][]) => unordered(norm(rows));

/** Rows of the first sheet (normalised, see above). */
async function rowsOf(bytes: Uint8Array, opts: PdfToExcelOptions = {}) {
  const [first] = await sheetsOf(bytes, opts);
  return norm(first.rows);
}

describe('pdfToExcel - workbook structure', () => {
  it('produces a real XLSX (zip) that exceljs and SheetJS both open, one "Page N" sheet per page', async () => {
    const out = await pdfToExcel(toFile(await tablePdf([BASIC_ROWS, SECOND_PAGE]), 'two.pdf'));
    expect(Array.from(out.slice(0, 2))).toEqual([0x50, 0x4b]); // PK
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(out) as any);
    expect(wb.worksheets.map((w) => w.name)).toEqual(['Page 1', 'Page 2']);
    const sheets = await readXlsx(out);
    expect(sheets.map((s) => s.name)).toEqual(['Page 1', 'Page 2']);
    expect(same(sheets[0].rows)).toEqual(same(BASIC_ROWS));
    expect(same(sheets[1].rows)).toEqual(same(SECOND_PAGE));
  });

  it('puts every value in the right column (row order ignored)', async () => {
    expect(unordered(await rowsOf(await makeTablePdf()))).toEqual(same(BASIC_ROWS));
  });

  it('rows come out top-to-bottom like on the page (header in row 1)', async () => {
    expect(await rowsOf(await makeTablePdf())).toEqual(norm(BASIC_ROWS));
  });

  it('numeric cells are stored as numbers so they can be summed/sorted', async () => {
    const [first] = await sheetsOf(await makeTablePdf());
    const numericCells = Object.entries(first.sheet)
      .filter(([addr]) => !addr.startsWith('!'))
      .map(([, cell]: [string, any]) => cell)
      .filter((cell) => /^-?\d+(\.\d+)?$/.test(String(cell.v)));
    expect(numericCells).toHaveLength(6); // 3, 12, 7, 1.20, 0.50, 9.99
    expect(numericCells.map((c) => c.t)).toEqual(Array(6).fill('n'));
  });

  it('keeps the written precision as a number format: "1.20" is the number 1.2 displayed as 1.20', async () => {
    const out = await pdfToExcel(toFile(await makeTablePdf(), 'table.pdf'));
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(out) as any);
    const ws = wb.worksheets[0];
    const price = ws.getRow(2).getCell(3); // Apple / 3 / 1.20
    expect(price.value).toBe(1.2);
    expect(price.numFmt).toBe('0.00');
    const qty = ws.getRow(2).getCell(2);
    expect(qty.value).toBe(3);
    expect(qty.numFmt ?? '').toBe('');
  });

  it('percentages, currency amounts, dates and codes stay text; thousands-separated amounts become numbers', async () => {
    const table = [
      ['Code', 'Share', 'Amount', 'Date', 'Total'],
      ['01001', '45%', '€ 3.50', '2024-01-05', '1,234.99'],
    ];
    const [first] = await sheetsOf(await tablePdf([table], { colX: [40, 150, 260, 370, 480] }));
    const row = first.rows[1] as unknown[];
    expect(row.slice(0, 4)).toEqual(['01001', '45%', '€ 3.50', '2024-01-05']);
    expect(row[4]).toBe(1234.99);
  });

  it('text that looks like a formula stays an inert string cell', async () => {
    const [first] = await sheetsOf(await tablePdf([[['Name', 'Note', 'Price'], ['=1+1', '+2', '@x']]]));
    const cells = Object.entries(first.sheet).filter(([a]) => !a.startsWith('!')).map(([, c]: [string, any]) => c);
    expect(cells.some((c) => c.f)).toBe(false);
    expect(cells.find((c) => c.v === '=1+1')?.t).toBe('s');
  });

  it('keeps non-Latin (Cyrillic) text intact', async () => {
    const { bytes, rows } = await cyrillicTablePdf();
    expect(unordered(await rowsOf(bytes))).toEqual(same(rows));
  });
});

describe('pdfToExcel - table layouts real documents use', () => {
  it('rows 12pt apart (10pt text, single line spacing) stay separate rows', async () => {
    const rows = await rowsOf(await tablePdf([BASIC_ROWS], { rowStep: 12, fontSize: 10 }));
    expect(unordered(rows)).toEqual(same(BASIC_ROWS));
  });

  it('right-aligned number columns give one cell per value, no duplicated/extra columns', async () => {
    const table = [
      ['Item', 'Qty', 'Amount'],
      ['Apple', '3', '1.20'],
      ['Banana', '12', '10.50'],
      ['Cherry', '700', '1,234.99'],
    ];
    const rows = await rowsOf(await tablePdf([table], { colX: [60, 300, 500], align: ['left', 'right', 'right'] }));
    expect(unordered(rows)).toEqual(same(table));
  });

  it('a 2-column (key/value) table keeps its two columns', async () => {
    const table = [
      ['Key', 'Value'],
      ['Invoice', 'INV-1'],
      ['Total', 'EUR 99'],
    ];
    expect(unordered(await rowsOf(await tablePdf([table])))).toEqual(same(table));
  });

  it('a /Rotate 90 (landscape) page is read the way it is displayed, not transposed', async () => {
    const table = [
      ['Name', 'Unit', 'Origin'],
      ['Apple', 'kg', 'PL'],
      ['Banana', 'box', 'EC'],
      ['Cherry', 'kg', 'UA'],
    ];
    expect(unordered(await rowsOf(await rotatedTablePdf(table)))).toEqual(same(table));
  });

  it('handles a MediaBox that does not start at 0,0', async () => {
    expect(unordered(await rowsOf(await offsetBoxTablePdf(BASIC_ROWS)))).toEqual(same(BASIC_ROWS));
  });

  it('plain prose pages become one line per row', async () => {
    const rows = await rowsOf(await makePdf({ pages: 1, lines: ['first line', 'second line'] }));
    expect(unordered(rows)).toEqual(same([['Page 1'], ['first line'], ['second line']]));
  });
});

describe('pdfToExcel - page range', () => {
  const twoPages = () => tablePdf([BASIC_ROWS, SECOND_PAGE]);

  it('"2" converts only page 2 into a sheet called "Page 2"', async () => {
    const sheets = await sheetsOf(await twoPages(), { pageRange: '2' });
    expect(sheets.map((s) => s.name)).toEqual(['Page 2']);
    expect(same(sheets[0].rows)).toEqual(same(SECOND_PAGE));
  });

  it('tolerates spaces and duplicates: " 1 , 1-2, 2 "', async () => {
    const sheets = await sheetsOf(await twoPages(), { pageRange: ' 1 , 1-2, 2 ' });
    expect(sheets.map((s) => s.name)).toEqual(['Page 1', 'Page 2']);
  });

  it('rejects "0" and garbage with an error instead of converting something else', async () => {
    for (const pageRange of ['0', 'abc', '-', '1-']) {
      await expect(sheetsOf(await twoPages(), { pageRange })).rejects.toThrow(/page/i);
    }
  });

  it('reversed range "2-1" is either a clear error or treated as 1-2, never something else', async () => {
    const result = await sheetsOf(await twoPages(), { pageRange: '2-1' }).then(
      (sheets) => sheets.map((s) => s.name),
      (err: Error) => err.message,
    );
    if (Array.isArray(result)) expect(result).toEqual(['Page 1', 'Page 2']);
    else expect(result).toMatch(/page/i);
  });

  it('"5-9" on a 2-page PDF is rejected instead of silently converting the last page', async () => {
    await expect(sheetsOf(await twoPages(), { pageRange: '5-9' })).rejects.toThrow(/page/i);
  });

  it('"2-9" on a 2-page PDF converts page 2 to the end (end clamped, start inside the document)', async () => {
    const sheets = await sheetsOf(await twoPages(), { pageRange: '2-9' });
    expect(sheets.map((s) => s.name)).toEqual(['Page 2']);
  });
});

describe('pdfToExcel - bad input', () => {
  it('a PDF without any text (scan) is reported as an error, not as a "successful" blank workbook', async () => {
    await expect(sheetsOf(await textlessPdf())).rejects.toThrow();
    await expect(sheetsOf(await textlessPdf(2))).rejects.toThrow(/text/i);
  });

  it('rejects a password-protected PDF with a message that mentions the password', async () => {
    await expect(pdfToExcel(toFile(await passwordProtectedPdf(), 'locked.pdf'))).rejects.toThrow(/password/i);
  });

  it('rejects zero-byte, corrupt and non-PDF input', async () => {
    await expect(pdfToExcel(toFile(new Uint8Array(0), 'empty.pdf'))).rejects.toThrow();
    await expect(pdfToExcel(toFile(new TextEncoder().encode('%PDF-1.7\ngarbage'), 'corrupt.pdf'))).rejects.toThrow();
    await expect(pdfToExcel(toFile(new TextEncoder().encode('a,b,c'), 'data.csv', 'text/csv'))).rejects.toThrow();
  });
});
