/**
 * excel-to-pdf — browser tests against the real ToolView (xlsx + pdf-lib run in headless Chrome).
 * See convert-d.harness.ts for how the page is reached while the route is a 404.
 * "BUG" tests encode expected behaviour and fail today.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser } from 'playwright-core';
import ExcelJS from 'exceljs';
import * as XLSX from 'xlsx';
import { launchBrowser } from '../helpers/browser';
import { loadPdf, pageTexts } from '../helpers/fixtures';
import { openTool, realErrors, pageItems, outcome } from './convert-d.harness';

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

let browser: Browser;
beforeAll(async () => { browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); });

async function xlsx(name: string, build: (wb: ExcelJS.Workbook) => void) {
  const wb = new ExcelJS.Workbook();
  build(wb);
  const buf = await wb.xlsx.writeBuffer();
  return { name, mimeType: XLSX_MIME, bytes: new Uint8Array(buf as ArrayBuffer) };
}

describe('excel-to-pdf tool page', () => {
  it('happy path: single-sheet .xlsx -> Convert -> download <name>.pdf with the cell values', async () => {
    const { session: s } = await openTool(browser, 'excel-to-pdf');
    await s.upload([await xlsx('fruit.xlsx', (wb) => {
      const sh = wb.addWorksheet('Fruit');
      sh.addRow(['Name', 'Qty', 'Price']);
      sh.addRow(['Apple', 3, 1.2]);
      sh.addRow(['Banana', 12, 0.5]);
    })]);
    await s.run();
    expect(outcome(await s.waitForResult())).toBe('complete');
    const files = await s.download();
    expect(files).toHaveLength(1);
    expect(files[0].filename).toBe('fruit.pdf');
    expect((await loadPdf(files[0].bytes)).getPageCount()).toBe(1);
    const text = (await pageTexts(files[0].bytes)).join(' ');
    for (const v of ['Name', 'Qty', 'Price', 'Apple', 'Banana', '12', '0.5']) expect(text).toContain(v);
    expect(realErrors(s)).toEqual([]);
    await s.close();
  });

  it('legacy .xls (BIFF8) is accepted as advertised', async () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Legacy', 'Format'], ['works', 1]]), 'Old');
    const bytes = new Uint8Array(XLSX.write(wb, { bookType: 'biff8', type: 'array' }));
    const { session: s } = await openTool(browser, 'excel-to-pdf');
    await s.upload([{ name: 'old.xls', mimeType: 'application/vnd.ms-excel', bytes }]);
    await s.run();
    expect(outcome(await s.waitForResult())).toBe('complete');
    const [file] = await s.download();
    expect(file.filename).toBe('old.pdf');
    expect((await pageTexts(file.bytes)).join(' ')).toContain('Legacy');
    await s.close();
  });

  it('BUG: a workbook with 2 sheets must convert; today the user sees «Cannot read properties of undefined (reading \'drawText\')»', async () => {
    const { session: s } = await openTool(browser, 'excel-to-pdf');
    await s.upload([await xlsx('two-sheets.xlsx', (wb) => {
      wb.addWorksheet('Income').addRow(['alpha', 1]);
      wb.addWorksheet('Costs').addRow(['beta', 2]);
    })]);
    await s.run();
    const result = await s.waitForResult();
    expect(outcome(result)).toBe('complete');
    const [file] = await s.download();
    await s.close();
    const texts = await pageTexts(file.bytes);
    expect(texts.length).toBe(2);
    expect(texts[0]).toContain('alpha');
    expect(texts[1]).toContain('beta');
  });

  it('BUG: Cyrillic cells must convert; today: «WinAnsi cannot encode "Н"»', async () => {
    const { session: s } = await openTool(browser, 'excel-to-pdf');
    await s.upload([await xlsx('uk.xlsx', (wb) => {
      const sh = wb.addWorksheet('S');
      sh.addRow(['Назва', 'Кількість']);
      sh.addRow(['Яблуко', 3]);
    })]);
    await s.run();
    const result = await s.waitForResult();
    await s.close();
    expect(outcome(result)).toBe('complete');
  });

  it('BUG: realistic invoice sheet — zeros, dates, currency and long names must be printed correctly', async () => {
    const { session: s } = await openTool(browser, 'excel-to-pdf');
    await s.upload([await xlsx('invoice.xlsx', (wb) => {
      const sh = wb.addWorksheet('Invoice');
      sh.addRow(['Customer', 'Date', 'Amount', 'Discount', 'Open items', 'Paid']);
      const r = sh.addRow(['International Business Machines', new Date(Date.UTC(2024, 0, 15)), 1234.5, 0.15, 0, false]);
      r.getCell(2).numFmt = 'yyyy-mm-dd';
      r.getCell(3).numFmt = '"$"#,##0.00';
      r.getCell(4).numFmt = '0%';
    })]);
    await s.run();
    expect(outcome(await s.waitForResult())).toBe('complete');
    const [file] = await s.download();
    await s.close();
    const items = (await pageItems(file.bytes))[0].map((i) => i.str);
    const text = items.join(' | ');
    const problems: string[] = [];
    // a correct fix may WRAP the long name inside its cell (several text runs) — compare on the space-joined text
    const flat = items.join(' ').replace(/\s+/g, ' ');
    if (!flat.includes('International Business Machines') || flat.includes('...')) problems.push('long text truncated');
    if (text.includes('45306') || !text.includes('2024-01-15')) problems.push('date printed as serial number');
    if (!text.includes('$1,234.50')) problems.push('currency format lost');
    if (!text.includes('15%')) problems.push('percent format lost');
    if (!items.includes('0')) problems.push('numeric 0 dropped');
    if (!items.some((i) => /^false$/i.test(i))) problems.push('boolean FALSE dropped');
    expect(problems, `PDF text: ${text}`).toEqual([]);
  });

  it('BUG: 300-row sheet must paginate with a readable font instead of a single page of ~1.5pt text', async () => {
    const { session: s } = await openTool(browser, 'excel-to-pdf');
    await s.upload([await xlsx('long.xlsx', (wb) => {
      const sh = wb.addWorksheet('Long');
      sh.addRow(['No', 'Label']);
      for (let i = 1; i <= 300; i++) sh.addRow([i, `row-${i}-end`]);
    })]);
    await s.run();
    expect(outcome(await s.waitForResult())).toBe('complete');
    const [file] = await s.download();
    await s.close();
    const items = await pageItems(file.bytes);
    const minSize = Math.min(...items.flat().map((i) => i.size));
    expect(minSize, `pages=${items.length}, smallest font=${minSize.toFixed(2)}pt`).toBeGreaterThanOrEqual(6);
  });

  it('BUG: step 2 promises sheet selection, but there is no control to choose sheets', async () => {
    const { session: s } = await openTool(browser, 'excel-to-pdf');
    const steps = (await s.page.locator('ol').first().innerText()).replace(/\s+/g, ' ');
    await s.upload([await xlsx('two.xlsx', (wb) => {
      wb.addWorksheet('Income').addRow(['a']);
      wb.addWorksheet('Costs').addRow(['b']);
    })]);
    await s.actionButton().waitFor({ state: 'visible' });
    await s.page.waitForTimeout(500);
    const controls = await s.page.locator('input[type="checkbox"], select').count();
    const mentionsSheetName = /Income|Costs/.test(await s.page.locator('body').innerText());
    await s.close();
    const promises = /sheets? to include|select sheets|choose sheets/i.test(steps);
    expect(promises && controls === 0 && !mentionsSheetName, `steps: "${steps}" / sheet controls: ${controls}`).toBe(false);
  });

  it('BUG: zero-byte .xlsx is "converted" into a blank PDF and reported as Done! instead of an error', async () => {
    const { session: s } = await openTool(browser, 'excel-to-pdf');
    await s.upload([{ name: 'empty.xlsx', mimeType: XLSX_MIME, bytes: new Uint8Array(0) }]);
    await s.run();
    const result = await s.waitForResult();
    await s.close();
    expect(result.status).toBe('error');
  });
});
