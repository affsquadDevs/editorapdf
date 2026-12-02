/**
 * Adversarial-verifier checks for group content-b (add-bookmarks, add-hyperlinks, add-attachments).
 * Only things the auditor's report did not list as findings.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser } from 'playwright-core';
import { launchBrowser, ToolSession } from '../helpers/browser';
import { makePdf } from '../helpers/fixtures';

let browser: Browser;
beforeAll(async () => { browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); });

const pdfUpload = (bytes: Uint8Array, name = 'doc.pdf') => [{ name, mimeType: 'application/pdf', bytes }];
const urlInputs = (s: ToolSession) => s.page.locator('input[placeholder="https://example.com"]');
const labelInputs = (s: ToolSession) => s.page.locator('input[placeholder="Visible text in the box"]');

async function ready(s: ToolSession) {
  await urlInputs(s).first().waitFor({ state: 'visible', timeout: 15_000 });
  await s.page.locator('img[alt="PDF preview"]').waitFor({ state: 'visible', timeout: 30_000 });
}

describe('content-b verifier: add-hyperlinks row card swallows keys from its children', () => {
  it('BUG (missed): Space typed into the URL and label inputs is dropped', async () => {
    const s = await ToolSession.open(browser, 'add-hyperlinks');
    await s.upload(pdfUpload(await makePdf({ pages: 1 })));
    await ready(s);
    const label = labelInputs(s).first();
    await label.fill('');
    await label.click();
    await s.page.keyboard.type('Click here now', { delay: 10 });
    const labelValue = await label.inputValue();
    const url = urlInputs(s).first();
    await url.fill('');
    await url.click();
    await s.page.keyboard.type('https://example.com/my report.pdf', { delay: 5 });
    const urlValue = await url.inputValue();
    // eslint-disable-next-line no-console
    console.log('typed values:', JSON.stringify({ labelValue, urlValue }));
    expect(labelValue).toBe('Click here now');
    expect(urlValue).toBe('https://example.com/my report.pdf');
    await s.close();
  });

  it('control: the same keystrokes work in the add-bookmarks title input (so it is the row card, not the harness)', async () => {
    const s = await ToolSession.open(browser, 'add-bookmarks');
    await s.upload(pdfUpload(await makePdf({ pages: 1 })));
    const title = s.page.locator('input[placeholder="Bookmark title"]').first();
    await title.waitFor({ state: 'visible', timeout: 15_000 });
    await title.fill('');
    await title.click();
    await s.page.keyboard.type('Click here now', { delay: 10 });
    expect(await title.inputValue()).toBe('Click here now');
    await s.close();
  });

  it('BUG (missed): "Remove link" cannot be activated with the keyboard (Enter / Space are preventDefault-ed by the card)', async () => {
    const s = await ToolSession.open(browser, 'add-hyperlinks');
    await s.upload(pdfUpload(await makePdf({ pages: 2 })));
    await ready(s);
    await s.page.getByRole('button', { name: 'Add link', exact: true }).click();
    expect(await urlInputs(s).count()).toBe(2);
    const remove = s.page.getByRole('button', { name: 'Remove link', exact: true }).nth(1);
    await remove.focus();
    await s.page.keyboard.press('Enter');
    await s.page.waitForTimeout(300);
    const afterEnter = await urlInputs(s).count();
    let afterSpace = afterEnter;
    if (afterEnter === 2) {
      // still there: try Space as well (only meaningful while the bug exists)
      await remove.focus();
      await s.page.keyboard.press('Space');
      await s.page.waitForTimeout(300);
      afterSpace = await urlInputs(s).count();
    }
    // eslint-disable-next-line no-console
    console.log('rows after Enter / Space on Remove link:', afterEnter, afterSpace);
    expect(afterEnter).toBe(1);
    await s.close();
  });
});
