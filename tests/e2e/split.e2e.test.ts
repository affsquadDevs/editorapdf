import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser, FileChooser } from 'playwright-core';
import { BASE_URL, launchBrowser } from '../helpers/browser';
import { makePdf, pageTexts } from '../helpers/fixtures';
import { makeEncryptedPdf, CORRUPT_PDF } from '../unit/organize-a.helpers';
import { openSession, appErrors, pdfUpload, addSplitRange, rangeWarning, isRunEnabled, startOver } from './organize-a.helpers';

let browser: Browser;
beforeAll(async () => { browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); });

async function openWith(pages: number, name = 'report.pdf') {
  const s = await openSession(browser, 'split');
  await s.upload([pdfUpload(name, await makePdf({ pages, label: (n) => `P${n}` }))]);
  await s.page.getByRole('button', { name: /add another range/i }).waitFor({ state: 'visible', timeout: 15_000 });
  return s;
}

describe('split tool page', () => {
  it.each([
    { locale: 'en', back: 'Back to Tools', choose: 'Choose File', width: 1440, height: 900 },
    { locale: 'es', back: 'Volver a herramientas', choose: 'Elegir archivo', width: 390, height: 844 },
  ])('opens the file picker by keyboard in $locale', async ({ locale, back, choose, width, height }) => {
    const origin = new URL(BASE_URL).origin;
    const context = await browser.newContext({ viewport: { width, height }, serviceWorkers: 'block' });
    try {
      await context.route('**/*', (route) => {
        const request = route.request();
        return new URL(request.url()).origin === origin && request.method() === 'GET'
          ? route.continue()
          : route.abort();
      });
      const page = await context.newPage();
      const pickers: FileChooser[] = [];
      page.on('filechooser', (picker) => pickers.push(picker));
      const response = await page.goto(`${BASE_URL}/${locale}/tools/split`, { waitUntil: 'networkidle' });
      expect(response?.ok()).toBe(true);

      await page.getByRole('button', { name: back, exact: true }).focus();
      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => document.activeElement?.id)).toBe('tool-file-input-split');
      expect(await page.getByLabel(choose, { exact: true }).getAttribute('type')).toBe('file');
      const uploadLabel = page.locator('label[for="tool-file-input-split"]');
      expect(await uploadLabel.evaluate((label) => getComputedStyle(label).boxShadow)).not.toBe('none');

      await page.keyboard.press('Enter');
      await expect.poll(() => pickers.length, { timeout: 5000 }).toBe(1);
      await pickers[0].setFiles({
        name: 'keyboard.pdf',
        mimeType: 'application/pdf',
        buffer: Buffer.from(await makePdf({ pages: 2 })),
      });
      await page.getByRole('spinbutton').waitFor({ state: 'visible' });
    } finally {
      await context.close();
    }
  });

  it('splits a 6-page PDF into three files with the documented names and the right pages', async () => {
    const s = await openWith(6);
    await addSplitRange(s.page, 1, 2);
    await addSplitRange(s.page, 3, 5);
    await addSplitRange(s.page, 6, 6);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download(5000);
    expect(files.map((f) => f.filename)).toEqual(['report_pages_1-2.pdf', 'report_pages_3-5.pdf', 'report_page_6.pdf']);
    expect(await pageTexts(files[0].bytes)).toEqual(['P1', 'P2']);
    expect(await pageTexts(files[1].bytes)).toEqual(['P3', 'P4', 'P5']);
    expect(await pageTexts(files[2].bytes)).toEqual(['P6']);
    expect(appErrors(s)).toEqual([]);
    await s.close();
  });

  it('creates a single file for a single partial range', async () => {
    const s = await openWith(5);
    await addSplitRange(s.page, 2, 3);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download(2500);
    expect(files.map((f) => f.filename)).toEqual(['report_pages_2-3.pdf']);
    expect(await pageTexts(files[0].bytes)).toEqual(['P2', 'P3']);
    await s.close();
  });

  it('refuses one range that covers the whole document, with an explanation', async () => {
    const s = await openWith(4);
    await addSplitRange(s.page, 1, 4);
    await s.run();
    const res = await s.waitForResult();
    expect(res.status).toBe('error');
    expect((res as { message: string }).message).toMatch(/all 4 pages/i);
    await s.close();
  });

  it('removing a range card and the From>To auto-adjustment are reflected in the output', async () => {
    const s = await openWith(6);
    await addSplitRange(s.page, 1, 2);
    await addSplitRange(s.page, 4, 4); // picking From=4 must drag To from 1 up to 4
    await addSplitRange(s.page, 5, 6);
    // remove the first card ("File 1")
    await s.page.locator('div.space-y-2 > div.p-4.rounded-lg').first().locator('button[title="Remove range"]').click();
    await s.page.waitForTimeout(300);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download(3500);
    expect(files.map((f) => f.filename)).toEqual(['report_page_4.pdf', 'report_pages_5-6.pdf']);
    expect(await pageTexts(files[0].bytes)).toEqual(['P4']);
    expect(await pageTexts(files[1].bytes)).toEqual(['P5', 'P6']);
    await s.close();
  });

  it('keeps the run button disabled until a range exists', async () => {
    const s = await openWith(4);
    expect(await isRunEnabled(s)).toBe(false);
    await addSplitRange(s.page, 1, 1);
    expect(await isRunEnabled(s)).toBe(true);
    await s.close();
  });

  it('splitting a document into two halves ("1-2" + "3-4") works without an "all pages" warning', async () => {
    const s = await openWith(4);
    await addSplitRange(s.page, 1, 2);
    await addSplitRange(s.page, 3, 4);
    await s.page.waitForTimeout(800); // debounced validator
    const warning = await rangeWarning(s.page);
    // the split itself is legitimate and succeeds ...
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download(3500);
    expect(files.map((f) => f.filename)).toEqual(['report_pages_1-2.pdf', 'report_pages_3-4.pdf']);
    // ... so no "select fewer pages" warning may have been shown for it
    expect(warning).toBeNull();
    await s.close();
  });

  it('the explanation for the "all pages" error does not promise that "the rest will remain"', async () => {
    const s = await openWith(4);
    await addSplitRange(s.page, 1, 4);
    await s.run();
    const res = await s.waitForResult();
    expect(res.status).toBe('error');
    expect((res as { message: string }).message).not.toMatch(/the rest will remain/i);
    await s.close();
  });

  it('Start Over clears ranges and results; the second run only returns the second document', async () => {
    const s = await openWith(4, 'first.pdf');
    await addSplitRange(s.page, 1, 1);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    await startOver(s.page);
    await s.upload([pdfUpload('second.pdf', await makePdf({ pages: 3, label: (n) => `S${n}` }))]);
    await s.page.getByRole('button', { name: /add another range/i }).waitFor({ state: 'visible' });
    expect(await isRunEnabled(s)).toBe(false); // no stale range
    await addSplitRange(s.page, 2, 3);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download(2500);
    expect(files.map((f) => f.filename)).toEqual(['second_pages_2-3.pdf']);
    expect(await pageTexts(files[0].bytes)).toEqual(['S2', 'S3']);
    await s.close();
  });

  it('replacing the uploaded file drops the ranges that were built for the previous file', async () => {
    const s = await openWith(10, 'long.pdf');
    await addSplitRange(s.page, 8, 10);
    await s.upload([pdfUpload('short.pdf', await makePdf({ pages: 3, label: (n) => `S${n}` }))]);
    await s.page.waitForTimeout(1000);
    // A fresh document must start with no ranges (observed: the old "8-10" is clamped into "page 3").
    const staleCards = (await s.page.locator('div.space-y-2 > div.p-4.rounded-lg').allInnerTexts()).map((t) => t.replace(/\s+/g, ' '));
    expect(staleCards).toEqual([]);
    expect(await isRunEnabled(s)).toBe(false);
    await s.close();
  });

  it('a password-protected PDF shows a friendly error right after upload', async () => {
    const s = await openSession(browser, 'split');
    await s.upload([pdfUpload('locked.pdf', await makeEncryptedPdf())]);
    await s.page.waitForTimeout(1500);
    // Observed: no error card, run button disabled forever, selector says "Upload a PDF file to select pages".
    // observed today: the only hint on screen is "Upload a PDF file to select pages" - although a file IS uploaded
    expect((await s.errorText()) ?? '').toMatch(/password|protected|encrypted/i);
    await s.close();
  });

  it('a corrupt file shows an error right after upload', async () => {
    const s = await openSession(browser, 'split');
    await s.upload([pdfUpload('broken.pdf', CORRUPT_PDF)]);
    await s.page.waitForTimeout(1500);
    expect(await s.errorText()).not.toBeNull();
    await s.close();
  });

  it('"Split every N pages" fills the ranges (3 per file on 7 pages -> 1-3, 4-6, 7) and the split downloads all three parts', async () => {
    const s = await openWith(7);
    const perFile = s.page.getByLabel(/pages per file/i);
    await perFile.fill('3');
    await s.page.getByRole('button', { name: /^apply$/i }).click();
    await s.page.waitForFunction(() => document.querySelectorAll('div.space-y-2 > div.p-4.rounded-lg').length === 3);
    await s.page.waitForTimeout(800); // debounced validator
    expect(await rangeWarning(s.page)).toBeNull(); // the ranges cover every page, which is a valid split
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download(5000);
    expect(files.map((f) => f.filename)).toEqual(['report_pages_1-3.pdf', 'report_pages_4-6.pdf', 'report_page_7.pdf']);
    expect(await pageTexts(files[2].bytes)).toEqual(['P7']);
    expect(appErrors(s)).toEqual([]);
    await s.close();
  });
});
