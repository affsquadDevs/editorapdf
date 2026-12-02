import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser } from 'playwright-core';
import ExcelJS from 'exceljs';
import { launchBrowser, ToolSession } from '../helpers/browser';
import { makeTablePdf } from '../helpers/fixtures';
import {
  BASIC_ROWS,
  tablePdf,
  textlessPdf,
  passwordProtectedPdf,
  cyrillicTablePdf,
  trimRows,
  unordered,
} from '../unit/convert-c.fixtures';

const TOOL = 'pdf-to-excel';
const PDF = 'application/pdf';

let browser: Browser;
beforeAll(async () => { browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); });

/** ToolSession.open waits for "networkidle", which is flaky while ads/analytics load: retry. */
async function openTool(attempts = 3): Promise<ToolSession> {
  let last: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await ToolSession.open(browser, TOOL);
    } catch (err) {
      last = err;
    }
  }
  throw last;
}

/**
 * The app loads the pdf.js worker from cdnjs at run time. When that request is slow or fails the
 * tool shows "Setting up fake worker failed". That is environmental, so such a scenario is retried
 * in a fresh page instead of failing the functional assertion.
 */
class WorkerLoadError extends Error {}
const WORKER_ERROR = /fake worker|Cannot load script|pdf\.worker/i;

async function scenario(fn: (s: ToolSession) => Promise<void>, attempts = 4): Promise<void> {
  let last: unknown;
  for (let i = 0; i < attempts; i++) {
    const s = await openTool();
    try {
      await fn(s);
      return;
    } catch (err) {
      last = err;
      if (!(err instanceof WorkerLoadError)) throw err;
    } finally {
      await s.close();
    }
  }
  throw last;
}

async function runAndWait(s: ToolSession, timeout = 120_000) {
  await s.run();
  const result = await s.waitForResult(timeout);
  if (result.status === 'error' && WORKER_ERROR.test(result.message)) throw new WorkerLoadError(result.message);
  return result;
}

const realConsoleErrors = (s: ToolSession) =>
  s.consoleErrors.filter((e) => !/Content Security Policy|Failed to load resource|adsbygoogle|googlesyndication|doubleclick/i.test(e));

async function convertAndDownload(s: ToolSession, name: string, bytes: Uint8Array) {
  await s.upload([{ name, mimeType: PDF, bytes }]);
  const result = await runAndWait(s);
  expect(result).toEqual({ status: 'complete' });
  return s.download();
}

interface Sheet { name: string; values: unknown[][] }

/** Opens the download with exceljs (a second, independent XLSX reader). */
async function readWorkbook(bytes: Uint8Array): Promise<Sheet[]> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(bytes) as any);
  return wb.worksheets.map((ws) => {
    const values: unknown[][] = [];
    ws.eachRow({ includeEmpty: false }, (row) => {
      const cells: unknown[] = [];
      row.eachCell({ includeEmpty: true }, (cell, col) => { cells[col - 1] = cell.value; });
      values.push(Array.from(cells, (c) => c ?? ''));
    });
    return { name: ws.name, values };
  });
}

/** "1.20" as text and 1.2 as number compare equal here; numeric typing has its own test. */
function normCell(value: unknown): string {
  const s = String(value ?? '');
  return /^-?\d+(\.\d+)?$/.test(s) && !/^0\d/.test(s) ? String(Number(s)) : s;
}
const norm = (rows: unknown[][]) => trimRows(rows).map((r) => r.map(normCell));
const same = (rows: unknown[][]) => unordered(norm(rows));

describe('pdf-to-excel tool page', () => {
  it('happy path: upload -> Convert to Excel -> downloads <name>.xlsx, sheet "Page 1", every value in its column', async () => {
    await scenario(async (s) => {
      const files = await convertAndDownload(s, 'Price List.PDF', await makeTablePdf());
      expect(files.map((f) => f.filename)).toEqual(['Price List.xlsx']);
      const sheets = await readWorkbook(files[0].bytes);
      expect(sheets.map((sh) => sh.name)).toEqual(['Page 1']);
      expect(same(sheets[0].values)).toEqual(same(BASIC_ROWS));
      expect(s.pageErrors).toEqual([]);
      expect(realConsoleErrors(s)).toEqual([]);
    });
  });

  it('row 1 of the sheet is the header and rows follow the page top-to-bottom', async () => {
    await scenario(async (s) => {
      const files = await convertAndDownload(s, 'table.pdf', await makeTablePdf());
      const [sheet] = await readWorkbook(files[0].bytes);
      expect(norm(sheet.values)).toEqual(norm(BASIC_ROWS));
    });
  });

  it('quantities and prices are numeric cells (usable in SUM), not text', async () => {
    await scenario(async (s) => {
      const files = await convertAndDownload(s, 'table.pdf', await makeTablePdf());
      const [sheet] = await readWorkbook(files[0].bytes);
      const numericLooking = sheet.values.flat().filter((v) => /^-?\d+(\.\d+)?$/.test(String(v)));
      expect(numericLooking).toHaveLength(6);
      expect(numericLooking.map((v) => typeof v)).toEqual(Array(6).fill('number'));
    });
  });

  it('multi-page PDF: one worksheet per page, named "Page N"', async () => {
    const second = [['Code', 'City', 'Zip'], ['K1', 'Kyiv', 'UA-01001']];
    await scenario(async (s) => {
      const files = await convertAndDownload(s, 'two.pdf', await tablePdf([BASIC_ROWS, second]));
      const sheets = await readWorkbook(files[0].bytes);
      expect(sheets.map((sh) => sh.name)).toEqual(['Page 1', 'Page 2']);
      expect(same(sheets[0].values)).toEqual(same(BASIC_ROWS));
      expect(same(sheets[1].values)).toEqual(same(second));
    });
  });

  it('Cyrillic text survives into the workbook', async () => {
    const { bytes, rows } = await cyrillicTablePdf();
    await scenario(async (s) => {
      const files = await convertAndDownload(s, 'таблиця.pdf', bytes);
      expect(files[0].filename).toBe('таблиця.xlsx');
      const [sheet] = await readWorkbook(files[0].bytes);
      expect(same(sheet.values)).toEqual(same(rows));
    });
  });

  it('a scanned/text-less PDF shows an error instead of "Done!" + a blank workbook', async () => {
    await scenario(async (s) => {
      await s.upload([{ name: 'scan.pdf', mimeType: PDF, bytes: await textlessPdf() }]);
      const result = await runAndWait(s);
      if (result.status === 'complete') {
        const files = await s.download();
        const sheets = await readWorkbook(files[0].bytes);
        expect({ status: result.status, sheets: sheets.map((sh) => `${sh.name}: ${JSON.stringify(sh.values)}`) })
          .toEqual({ status: 'error' });
      }
      expect(result.status).toBe('error');
    });
  });

  it('corrupt, zero-byte, non-PDF and password-protected uploads end in a visible error (no spinner, no "Done!")', async () => {
    const cases: Array<{ name: string; bytes: Uint8Array; mimeType: string; expect: RegExp }> = [
      { name: 'corrupt.pdf', bytes: new TextEncoder().encode('%PDF-1.7\ngarbage'), mimeType: PDF, expect: /.+/ },
      { name: 'empty.pdf', bytes: new Uint8Array(0), mimeType: PDF, expect: /.+/ },
      { name: 'notes.txt', bytes: new TextEncoder().encode('just some text'), mimeType: 'text/plain', expect: /.+/ },
      { name: 'locked.pdf', bytes: await passwordProtectedPdf(), mimeType: PDF, expect: /password/i },
    ];
    for (const c of cases) {
      await scenario(async (s) => {
        await s.upload([{ name: c.name, mimeType: c.mimeType, bytes: c.bytes }]);
        const result = await runAndWait(s, 60_000);
        expect(result.status, c.name).toBe('error');
        if (result.status === 'error') expect(result.message, c.name).toMatch(c.expect);
        expect(s.pageErrors, c.name).toEqual([]);
      });
    }
  });

  it('Start Over: the second conversion returns the second file, under the second name', async () => {
    const second = [['Code', 'City', 'Zip'], ['K1', 'Kyiv', 'UA-01001'], ['L2', 'Lviv', 'UA-79000']];
    await scenario(async (s) => {
      await convertAndDownload(s, 'first.pdf', await makeTablePdf());
      await s.page.getByRole('button', { name: 'Start Over' }).click();
      const files = await convertAndDownload(s, 'second.pdf', await tablePdf([second]));
      expect(files.map((f) => f.filename)).toEqual(['second.xlsx']);
      const sheets = await readWorkbook(files[0].bytes);
      expect(sheets).toHaveLength(1);
      expect(same(sheets[0].values)).toEqual(same(second));
    });
  });

  it('step 2 "Select pages with tables" has a page selection control after upload', async () => {
    await scenario(async (s) => {
      await s.upload([{ name: 'two.pdf', mimeType: PDF, bytes: await tablePdf([BASIC_ROWS, BASIC_ROWS]) }]);
      await s.actionButton().waitFor({ state: 'visible' });
      await s.page.waitForTimeout(1500);
      expect(await s.page.getByText('Select pages with tables').count()).toBeGreaterThan(0);
      const toolCard = s.page
        .locator(`#tool-file-input-${TOOL}`)
        .locator('xpath=ancestor::div[contains(@class,"max-w-3xl")][1]');
      expect(await toolCard.count()).toBe(1);
      const controls = await toolCard
        .locator('select, textarea, input:not([type="file"]), [role="switch"], [role="checkbox"], [role="radio"]')
        .count();
      expect(controls).toBeGreaterThan(0);
    });
  });

  it('page selection: typing "2" converts only page 2 into a single "Page 2" sheet', async () => {
    const second = [['Code', 'City', 'Zip'], ['K1', 'Kyiv', 'UA-01001']];
    await scenario(async (s) => {
      await s.upload([{ name: 'two.pdf', mimeType: PDF, bytes: await tablePdf([BASIC_ROWS, second]) }]);
      await s.page.locator('#table-convert-page-range').waitFor({ state: 'visible', timeout: 30_000 });
      await s.page.locator('#table-convert-page-range').fill('2');
      const result = await runAndWait(s);
      expect(result).toEqual({ status: 'complete' });
      const files = await s.download();
      const sheets = await readWorkbook(files[0].bytes);
      expect(sheets.map((sh) => sh.name)).toEqual(['Page 2']);
      expect(same(sheets[0].values)).toEqual(same(second));
    });
  });

  it('the exported price column keeps two decimals (number format), e.g. 1.20 stays "1.20"', async () => {
    await scenario(async (s) => {
      const files = await convertAndDownload(s, 'table.pdf', await makeTablePdf());
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(Buffer.from(files[0].bytes) as any);
      const cell = wb.worksheets[0].getRow(2).getCell(3);
      expect(cell.value).toBe(1.2);
      expect(cell.numFmt).toBe('0.00');
    });
  });
});
