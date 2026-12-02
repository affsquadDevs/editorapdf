import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser } from 'playwright-core';
import { launchBrowser, type ToolSession, type DownloadedFile } from '../helpers/browser';
import { makePdf, loadPdf, pageTexts } from '../helpers/fixtures';
import { makeHeavyPdf, makeEncryptFlaggedPdf, openTool } from './organize-c.fixtures';

let browser: Browser;
beforeAll(async () => { browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); });

const PDF = 'application/pdf';

// en.json: tools.splitBySize.useCustom = "Custom size", usingCustom = "Using custom" (fallbacks: "Use Custom" / "Using Custom")
const USE_CUSTOM = /^(use custom|custom size)$/i;
const USING_CUSTOM = /^using custom$/i;

async function setCustomSize(s: ToolSession, value: string, unit: 'KB' | 'MB' | 'GB') {
  await s.page.getByRole('button', { name: USE_CUSTOM }).click();
  await s.page.locator('input[type="number"]').fill(value);
  await s.page.locator('select').selectOption(unit);
}

/** The split tools fire one download every 1.5 s. */
async function downloadAll(s: ToolSession, expected: number): Promise<DownloadedFile[]> {
  return s.download(1500 * expected + 1500);
}

async function labelsOf(files: DownloadedFile[]): Promise<string[][]> {
  const out: string[][] = [];
  for (const f of files) out.push(await pageTexts(f.bytes));
  return out;
}

describe('split-by-size tool page', () => {
  it('custom 200 KB limit: every downloaded part is <= 200 KB, pages complete and in order, names *_part_N_of_M.pdf', async () => {
    const s = await openTool(browser, 'split-by-size');
    const src = await makeHeavyPdf(Array(10).fill(60));
    await s.upload([{ name: 'heavy.pdf', mimeType: PDF, bytes: src }]);
    await setCustomSize(s, '200', 'KB');
    await expect.poll(() => s.page.getByText(/Valid size: 200 KB/i).count()).toBe(1);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await downloadAll(s, 4);
    expect(files.map((f) => f.filename)).toEqual([
      'heavy_part_1_of_4.pdf',
      'heavy_part_2_of_4.pdf',
      'heavy_part_3_of_4.pdf',
      'heavy_part_4_of_4.pdf',
    ]);
    for (const f of files) expect(f.bytes.length).toBeLessThanOrEqual(200 * 1024);
    expect((await labelsOf(files)).flat()).toEqual(Array.from({ length: 10 }, (_, i) => `Page ${i + 1}`));
    expect(s.pageErrors).toEqual([]);
    await s.close();
  });

  it('preset (default 10 MB) on a small file: one part with all pages', async () => {
    const s = await openTool(browser, 'split-by-size');
    await s.upload([{ name: 'small.pdf', mimeType: PDF, bytes: await makePdf({ pages: 5 }) }]);
    await expect.poll(() => s.page.getByText(/fits in (one|a single) part/i).count()).toBe(1);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await downloadAll(s, 1);
    expect(files.map((f) => f.filename)).toEqual(['small_part_1_of_1.pdf']);
    expect((await loadPdf(files[0].bytes)).getPageCount()).toBe(5);
    expect(s.pageErrors).toEqual([]);
    await s.close();
  });

  it('custom size in MB with a decimal value (0.25 MB) is honoured', async () => {
    const s = await openTool(browser, 'split-by-size');
    await s.upload([{ name: 'heavy.pdf', mimeType: PDF, bytes: await makeHeavyPdf(Array(8).fill(60)) }]);
    await setCustomSize(s, '0.25', 'MB');
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await downloadAll(s, 2);
    expect(files.length).toBe(2);
    for (const f of files) expect(f.bytes.length).toBeLessThanOrEqual(0.25 * 1024 * 1024);
    expect((await labelsOf(files)).map((l) => l.length)).toEqual([4, 4]);
    await s.close();
  });

  it('switching back from custom to a preset uses the preset', async () => {
    const s = await openTool(browser, 'split-by-size');
    await s.upload([{ name: 'heavy.pdf', mimeType: PDF, bytes: await makeHeavyPdf(Array(6).fill(60)) }]);
    await setCustomSize(s, '100', 'KB');
    await s.page.getByRole('button', { name: '5 MB', exact: true }).click();
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await downloadAll(s, 1);
    expect(files.map((f) => f.filename)).toEqual(['heavy_part_1_of_1.pdf']);
    await s.close();
  });

  it('limit smaller than a single page -> the Done card warns that the parts exceed the limit (download still possible)', async () => {
    const s = await openTool(browser, 'split-by-size');
    await s.upload([{ name: 'heavy.pdf', mimeType: PDF, bytes: await makeHeavyPdf([80, 80, 80]) }]);
    await setCustomSize(s, '10', 'KB');
    // The UI promises: "PDF will be split into multiple files, each not exceeding the selected size."
    await s.run();
    const res = await s.waitForResult();
    // [verifier] the static note under the settings ("... each not exceeding the selected size") contains the word
    // "exceed", so it is stripped before matching - otherwise this test could pass for the wrong reason if the
    // settings panel were ever kept visible next to the Done card.
    const note = 'The PDF will be split into multiple files, each not exceeding the selected size.'.toLowerCase();
    const body = (await s.page.locator('main, body').first().innerText()).toLowerCase().split(note).join(' ');
    const warned =
      res.status === 'error' ||
      /exceed|larger than|bigger than|too small|at least|could not fit|cannot fit|over the limit/.test(body);
    // [verifier] the parts really are over the limit (so a warning is warranted)
    if (res.status === 'complete') {
      const files = await downloadAll(s, 3);
      expect(files.length).toBe(3);
      for (const f of files) expect(f.bytes.length).toBeGreaterThan(10 * 1024);
    }
    expect(warned, `status=${res.status}; page never tells the user that the 10 KB limit could not be met`).toBe(true);
    await s.close();
  });

  it('every part fits (200 KB limit on 10 x 60 KB pages) -> the Done card shows NO oversized warning', async () => {
    const s = await openTool(browser, 'split-by-size');
    await s.upload([{ name: 'heavy.pdf', mimeType: PDF, bytes: await makeHeavyPdf(Array(10).fill(60)) }]);
    await setCustomSize(s, '200', 'KB');
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const note = 'The PDF will be split into multiple files, each not exceeding the selected size.'.toLowerCase();
    const body = (await s.page.locator('main, body').first().innerText()).toLowerCase().split(note).join(' ');
    expect(/exceed|larger than|bigger than|over the limit/.test(body), body).toBe(false);
    await s.close();
  });

  it('[verifier] ordinary decimals ("1.5", "2.05", "10.5") CAN be typed key by key - only values that start with 0 or "." are affected', async () => {
    const s = await openTool(browser, 'split-by-size');
    await s.upload([{ name: 'heavy.pdf', mimeType: PDF, bytes: await makeHeavyPdf([60, 60]) }]);
    await s.page.getByRole('button', { name: USE_CUSTOM }).click();
    const input = s.page.locator('input[type="number"]');
    for (const v of ['1.5', '2.05', '10.5']) {
      await input.click();
      await input.press('ControlOrMeta+a');
      await input.press('Backspace');
      await input.pressSequentially(v, { delay: 60 });
      expect(await input.inputValue(), `typed ${v}`).toBe(v);
      await expect.poll(() => s.page.getByText(`Valid size: ${v} MB`).count()).toBe(1);
    }
    await s.close();
  });

  it('"0.5" can be typed key by key into the custom size box and is reported as a valid size', async () => {
    const s = await openTool(browser, 'split-by-size');
    await s.upload([{ name: 'heavy.pdf', mimeType: PDF, bytes: await makeHeavyPdf([60, 60]) }]);
    await s.page.getByRole('button', { name: USE_CUSTOM }).click();
    const input = s.page.locator('input[type="number"]');
    await input.click();
    await input.press('ControlOrMeta+a');
    await input.press('Backspace');
    await input.pressSequentially('0.5', { delay: 60 });
    expect(await input.inputValue()).toBe('0.5');
    await expect.poll(() => s.page.getByText('Valid size: 0.5 MB').count()).toBe(1);
    await s.close();
  });

  it('typing ".5" MB is accepted as a valid size (no "Invalid size" flag)', async () => {
    const s = await openTool(browser, 'split-by-size');
    await s.upload([{ name: 'heavy.pdf', mimeType: PDF, bytes: await makeHeavyPdf([60, 60]) }]);
    await s.page.getByRole('button', { name: USE_CUSTOM }).click();
    const input = s.page.locator('input[type="number"]');
    await input.click();
    await input.press('ControlOrMeta+a');
    await input.press('Backspace');
    await input.pressSequentially('.5', { delay: 60 });
    await s.page.waitForTimeout(300);
    expect(await input.inputValue()).toBe('.5');
    expect(await s.page.getByText(/Invalid size/i).count()).toBe(0);
    await s.close();
  });

  it('"Start Over" resets the custom size mode, value and unit back to the default 10 MB preset', async () => {
    const s = await openTool(browser, 'split-by-size');
    await s.upload([{ name: 'heavy.pdf', mimeType: PDF, bytes: await makeHeavyPdf(Array(4).fill(60)) }]);
    await setCustomSize(s, '100', 'KB');
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    await s.page.getByRole('button', { name: 'Start Over' }).click();
    await s.upload([{ name: 'second.pdf', mimeType: PDF, bytes: await makeHeavyPdf(Array(4).fill(60)) }]);
    // a fresh start must be back on the default preset (10 MB), not silently on "100 KB custom"
    await expect.poll(() => s.page.getByRole('button', { name: /custom/i }).count()).toBe(1);
    expect(await s.page.getByRole('button', { name: USING_CUSTOM }).count()).toBe(0);
    expect(await s.page.getByRole('button', { name: USE_CUSTOM }).count()).toBe(1);
    expect(await s.page.locator('input[type="number"]').count()).toBe(0);
    expect(await s.page.getByRole('button', { name: '10 MB', exact: true }).getAttribute('class')).toContain('bg-primary-500/20');
    // the custom value/unit were reset too, not only hidden
    await s.page.getByRole('button', { name: USE_CUSTOM }).click();
    expect(await s.page.locator('input[type="number"]').inputValue()).toBe('10');
    expect(await s.page.locator('select').inputValue()).toBe('MB');
    await s.close();
  });

  it('second run after Start Over delivers only the parts of the new file', async () => {
    const s = await openTool(browser, 'split-by-size');
    await s.upload([{ name: 'first.pdf', mimeType: PDF, bytes: await makeHeavyPdf(Array(4).fill(60), 'First ') }]);
    await setCustomSize(s, '150', 'KB');
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    await s.page.getByRole('button', { name: 'Start Over' }).click();
    await s.upload([{ name: 'second.pdf', mimeType: PDF, bytes: await makeHeavyPdf(Array(2).fill(60), 'Second ') }]);
    // make the test independent of the state-leak bug above
    await expect.poll(() => s.page.getByRole('button', { name: /custom/i }).count()).toBe(1);
    if (await s.page.getByRole('button', { name: USE_CUSTOM }).count()) {
      await setCustomSize(s, '150', 'KB');
    }
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await downloadAll(s, 1);
    expect(files.map((f) => f.filename)).toEqual(['second_part_1_of_1.pdf']);
    expect((await labelsOf(files)).flat()).toEqual(['Second 1', 'Second 2']);
    await s.close();
  });

  it('zero-byte and non-PDF uploads end in a visible error, not a spinner', async () => {
    for (const bytes of [new Uint8Array(0), new TextEncoder().encode('definitely not a pdf')]) {
      const s = await openTool(browser, 'split-by-size');
      await s.upload([{ name: 'broken.pdf', mimeType: PDF, bytes }]);
      await s.run();
      const res = await s.waitForResult(30_000);
      expect(res.status).toBe('error');
      expect(await s.actionButton().isEnabled()).toBe(true);
      await s.close();
    }
  });

  it('password-protected PDF -> a user-facing message, not the raw pdf-lib developer hint', async () => {
    const s = await openTool(browser, 'split-by-size');
    await s.upload([{ name: 'locked.pdf', mimeType: PDF, bytes: await makeEncryptFlaggedPdf() }]);
    await s.run();
    const res = await s.waitForResult(30_000);
    expect(res.status).toBe('error');
    const message = res.status === 'error' ? res.message : '';
    expect(message).toMatch(/encrypted|password|protected/i);
    expect(message).not.toMatch(/PDFDocument\.load|ignoreEncryption/);
    await s.close();
  });
});
