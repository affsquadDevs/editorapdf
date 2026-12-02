import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser } from 'playwright-core';
import JSZip from 'jszip';
import { launchBrowser, ToolSession } from '../helpers/browser';
import { makeTablePdf } from '../helpers/fixtures';
import {
  BASIC_ROWS,
  tablePdf,
  textlessPdf,
  passwordProtectedPdf,
  cyrillicTablePdf,
  parseCsv,
  trimRows,
  unordered,
} from '../unit/convert-c.fixtures';

const TOOL = 'pdf-to-csv';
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

const decode = (b: Uint8Array) => new TextDecoder().decode(b);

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

/** Runtime exceptions only (the page logs CSP report-only noise from the ad scripts as console errors). */
const realConsoleErrors = (s: ToolSession) =>
  s.consoleErrors.filter((e) => !/Content Security Policy|Failed to load resource|adsbygoogle|googlesyndication|doubleclick/i.test(e));

async function convertAndDownload(s: ToolSession, name: string, bytes: Uint8Array, mimeType = PDF) {
  await s.upload([{ name, mimeType, bytes }]);
  const result = await runAndWait(s);
  expect(result).toEqual({ status: 'complete' });
  return s.download();
}

describe('pdf-to-csv tool page', () => {
  it('happy path: upload -> Extract to CSV -> downloads <name>.csv with every value in its column', async () => {
    await scenario(async (s) => {
      const files = await convertAndDownload(s, 'Price List.pdf', await makeTablePdf());
      expect(files.map((f) => f.filename)).toEqual(['Price List.csv']);
      expect(unordered(trimRows(parseCsv(decode(files[0].bytes))))).toEqual(unordered(BASIC_ROWS));
      expect(s.pageErrors).toEqual([]);
      expect(realConsoleErrors(s)).toEqual([]);
    });
  });

  it('the downloaded CSV lists the rows top-to-bottom (header line first)', async () => {
    await scenario(async (s) => {
      const files = await convertAndDownload(s, 'table.pdf', await makeTablePdf());
      expect(trimRows(parseCsv(decode(files[0].bytes)))).toEqual(BASIC_ROWS);
    });
  });

  it('multi-page PDF: one combined CSV containing the rows of all pages', async () => {
    const second = [['Code', 'City', 'Zip'], ['K1', 'Kyiv', '01001']];
    await scenario(async (s) => {
      const files = await convertAndDownload(s, 'two.pdf', await tablePdf([BASIC_ROWS, second]));
      expect(files.map((f) => f.filename)).toEqual(['two.csv']);
      const rows = unordered(trimRows(parseCsv(decode(files[0].bytes))));
      for (const row of [...BASIC_ROWS, ...second]) expect(rows).toContain(JSON.stringify(row));
    });
  });

  it('Cyrillic text survives the browser download as UTF-8', async () => {
    const { bytes, rows } = await cyrillicTablePdf();
    await scenario(async (s) => {
      const files = await convertAndDownload(s, 'кирилиця.pdf', bytes);
      expect(files[0].filename).toBe('кирилиця.csv');
      expect(unordered(trimRows(parseCsv(decode(files[0].bytes))))).toEqual(unordered(rows));
    });
  });

  it('a scanned/text-less PDF shows an error instead of "Done! ... (2 files)" + a ZIP with an apology', async () => {
    await scenario(async (s) => {
      await s.upload([{ name: 'scan.pdf', mimeType: PDF, bytes: await textlessPdf() }]);
      const result = await runAndWait(s);
      if (result.status === 'complete') {
        // Evidence of the current behaviour, then fail.
        const card = await s.page.locator('div[class*="border-success-500"]').innerText();
        const files = await s.download();
        const inner = files[0].filename.endsWith('.zip') ? Object.keys((await JSZip.loadAsync(files[0].bytes)).files) : [];
        expect({ status: result.status, card: card.replace(/\s+/g, ' '), downloaded: files.map((f) => f.filename), inner })
          .toEqual({ status: 'error' });
      }
      expect(result.status).toBe('error');
    });
  });

  it('corrupt, zero-byte, non-PDF and password-protected uploads end in a visible error (no spinner, no "Done!")', async () => {
    const cases: Array<{ name: string; bytes: Uint8Array; mimeType: string; expect: RegExp }> = [
      { name: 'corrupt.pdf', bytes: new TextEncoder().encode('%PDF-1.7\ngarbage'), mimeType: PDF, expect: /.+/ },
      { name: 'empty.pdf', bytes: new Uint8Array(0), mimeType: PDF, expect: /.+/ },
      { name: 'notes.txt', bytes: new TextEncoder().encode('just,some,text'), mimeType: 'text/plain', expect: /.+/ },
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
    const second = [['Code', 'City', 'Zip'], ['K1', 'Kyiv', '01001'], ['L2', 'Lviv', '79000']];
    await scenario(async (s) => {
      await convertAndDownload(s, 'first.pdf', await makeTablePdf());
      await s.page.getByRole('button', { name: 'Start Over' }).click();
      const files = await convertAndDownload(s, 'second.pdf', await tablePdf([second]));
      expect(files.map((f) => f.filename)).toEqual(['second.csv']);
      expect(unordered(trimRows(parseCsv(decode(files[0].bytes))))).toEqual(unordered(second));
    });
  });

  it('after a failed run, a good file still converts (error state does not stick)', async () => {
    await scenario(async (s) => {
      await s.upload([{ name: 'corrupt.pdf', mimeType: PDF, bytes: new TextEncoder().encode('%PDF-1.7\ngarbage') }]);
      expect((await runAndWait(s, 60_000)).status).toBe('error');
      const files = await convertAndDownload(s, 'good.pdf', await makeTablePdf());
      expect(files.map((f) => f.filename)).toEqual(['good.csv']);
    });
  });

  it('the options the page promises (FAQ: custom delimiter, separate file per page; step 2: "Select tables to extract") exist as controls', async () => {
    await scenario(async (s) => {
      await s.upload([{ name: 'two.pdf', mimeType: PDF, bytes: await tablePdf([BASIC_ROWS, BASIC_ROWS]) }]);
      await s.actionButton().waitFor({ state: 'visible' });
      await s.page.waitForTimeout(1500);
      // Any settings control inside the tool card (the file input and plain buttons do not count).
      const toolCard = s.page
        .locator(`#tool-file-input-${TOOL}`)
        .locator('xpath=ancestor::div[contains(@class,"max-w-3xl")][1]');
      expect(await toolCard.count()).toBe(1);
      const controls = await toolCard
        .locator('select, textarea, input:not([type="file"]), [role="switch"], [role="checkbox"], [role="radio"]')
        .count();
      const promised = await s.page.getByText(/custom delimiter/i).count();
      expect(promised).toBeGreaterThan(0); // the FAQ on this very page makes the promise
      expect(controls).toBeGreaterThan(0);
    });
  });

  it('options: semicolon delimiter -> ";"-separated output; "2" in the page field -> only page 2', async () => {
    const second = [['Code', 'City', 'Zip'], ['K1', 'Kyiv', '01001']];
    await scenario(async (s) => {
      await s.upload([{ name: 'two.pdf', mimeType: PDF, bytes: await tablePdf([BASIC_ROWS, second]) }]);
      await s.page.locator('#table-convert-page-range').waitFor({ state: 'visible', timeout: 30_000 });
      await s.page.locator('#pdf-to-csv-delimiter').selectOption(';');
      await s.page.locator('#table-convert-page-range').fill('2');
      const result = await runAndWait(s);
      expect(result).toEqual({ status: 'complete' });
      const files = await s.download();
      expect(files.map((f) => f.filename)).toEqual(['two.csv']);
      const text = decode(files[0].bytes);
      expect(text).toContain('Code;City;Zip');
      expect(unordered(trimRows(parseCsv(text, ';')))).toEqual(unordered(second));
    });
  });

  it('options: "one CSV per page" downloads a ZIP holding <name>_page_N.csv for every page', async () => {
    const second = [['Code', 'City', 'Zip'], ['K1', 'Kyiv', '01001']];
    await scenario(async (s) => {
      await s.upload([{ name: 'two.pdf', mimeType: PDF, bytes: await tablePdf([BASIC_ROWS, second]) }]);
      await s.page.locator('#pdf-to-csv-separate-files').waitFor({ state: 'visible', timeout: 30_000 });
      await s.page.locator('#pdf-to-csv-separate-files').check();
      const result = await runAndWait(s);
      expect(result).toEqual({ status: 'complete' });
      const files = await s.download();
      expect(files.map((f) => f.filename)).toEqual(['two.zip']);
      const zip = await JSZip.loadAsync(files[0].bytes);
      expect(Object.keys(zip.files).sort()).toEqual(['two_page_1.csv', 'two_page_2.csv']);
      const page2 = await zip.file('two_page_2.csv')!.async('string');
      expect(unordered(trimRows(parseCsv(page2)))).toEqual(unordered(second));
    });
  });

  it('an out-of-range page selection ("7-9" on 2 pages) shows a visible page-range error', async () => {
    await scenario(async (s) => {
      await s.upload([{ name: 'two.pdf', mimeType: PDF, bytes: await tablePdf([BASIC_ROWS, BASIC_ROWS]) }]);
      await s.page.locator('#table-convert-page-range').waitFor({ state: 'visible', timeout: 30_000 });
      await s.page.locator('#table-convert-page-range').fill('7-9');
      const result = await runAndWait(s);
      expect(result.status).toBe('error');
      if (result.status === 'error') expect(result.message).toMatch(/page/i);
    });
  });
});
