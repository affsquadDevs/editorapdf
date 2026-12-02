/**
 * Adversarial-verifier browser checks for group enhance-b (add-watermark, page-numbers):
 * defects the auditor did not list. Expected to FAIL until fixed.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser } from 'playwright-core';
import { makePdf } from '../helpers/fixtures';
import { launchQuietBrowser, openTool, pdfUpload } from './enhance-b.e2e-helpers';

let browser: Browser;
beforeAll(async () => { browser = await launchQuietBrowser(); });
afterAll(async () => { await browser?.close(); });

describe('enhance-b verifier - missed defects', () => {
  it('VERIFY page-numbers "Start from": the field can be cleared and retyped (Backspace, then "5" must give 5, not 15)', async () => {
    const s = await openTool(browser, 'page-numbers');
    await s.upload([pdfUpload(await makePdf({ pages: 2 }))]);
    const input = s.page.locator('input[type="number"][min="1"]').first();
    await input.waitFor({ state: 'visible', timeout: 15_000 });
    await input.click();
    await s.page.keyboard.press('End');
    await s.page.keyboard.press('Backspace');
    await s.page.keyboard.type('5');
    const value = await input.inputValue();
    console.log('[enhance-b verifier] start-from after Backspace + "5":', value);
    expect(value).toBe('5');
    await s.close();
  });

  it('VERIFY i18n: on /uk the page-numbers position buttons must not be hard-coded English', async () => {
    const s = await openTool(browser, 'page-numbers', 'uk');
    await s.upload([pdfUpload(await makePdf({ pages: 2 }))]);
    await s.page.locator('input[type="number"][min="1"]').first().waitFor({ state: 'visible', timeout: 15_000 });
    const english = await s.page.locator('button', { hasText: /^(Top|Bottom) (Left|Center|Right)$/ }).count();
    console.log('[enhance-b verifier] English position buttons on /uk:', english);
    expect(english).toBe(0);
    await s.close();
  });

  it('VERIFY i18n: on /uk the add-watermark settings card must not be hard-coded English', async () => {
    const s = await openTool(browser, 'add-watermark', 'uk');
    await s.upload([pdfUpload(await makePdf({ pages: 1 }))]);
    const empty = s.page.getByText('No watermarks added. Click "Add Watermark" to create one.');
    await s.page.waitForTimeout(1500);
    const englishEmptyState = await empty.count();
    console.log('[enhance-b verifier] English empty-state text on /uk add-watermark:', englishEmptyState);
    expect(englishEmptyState).toBe(0);
    await s.close();
  });
});
