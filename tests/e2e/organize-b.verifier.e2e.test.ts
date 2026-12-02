/**
 * Adversarial verifier (group organize-b): independent browser checks of the auditor's claims.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser, Page } from 'playwright-core';
import { PDFString } from 'pdf-lib';
import { launchBrowser, ToolSession } from '../helpers/browser';
import { makePdf, makePdfDoc, loadPdf } from '../helpers/fixtures';

let browser: Browser;
beforeAll(async () => { browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); });

const pdfUpload = (name: string, bytes: Uint8Array) => ({ name, mimeType: 'application/pdf', bytes });
const pageButton = (page: Page, n: number) => page.locator(`div.grid button:text-is("${n}")`);

async function encryptedLooking(): Promise<Uint8Array> {
  const doc = await makePdfDoc({ pages: 2 });
  const enc = doc.context.obj({ Filter: 'Standard', V: 1, R: 2, P: -44, O: PDFString.of('x'.repeat(32)), U: PDFString.of('y'.repeat(32)) });
  doc.context.trailerInfo.Encrypt = doc.context.register(enc);
  return doc.save({ useObjectStreams: false });
}

/** Thumbnails the site's own Rotate tool (pdf.js in the browser) manages to render for `bytes`. */
async function rotateToolThumbs(bytes: Uint8Array, expectedCards: number) {
  const r = await ToolSession.open(browser, 'rotate');
  await r.upload([pdfUpload('dup.pdf', bytes)]);
  const cards = r.page.locator('div.grid > div').filter({ has: r.page.locator('span:text-matches("^Page \\\\d+$")') });
  await expect.poll(async () => cards.count(), { timeout: 20_000 }).toBe(expectedCards);
  await expect.poll(async () => r.page.locator('div.grid > div div.animate-spin').count(), { timeout: 60_000 }).toBe(0);
  await r.page.waitForTimeout(1500);
  const rendered = await cards.locator('button.group img').count();
  const errors = r.consoleErrors.filter((e) => /circular|Invalid page/i.test(e));
  await r.close();
  return { rendered, errors: errors.length };
}

async function duplicate(pages: number, select: number[] | 'all') {
  const s = await ToolSession.open(browser, 'duplicate-pages');
  await s.upload([pdfUpload('in.pdf', await makePdf({ pages }))]);
  await pageButton(s.page, pages).waitFor({ timeout: 15_000 });
  if (select === 'all') await s.page.locator('button:text-is("Select All"), button:text-is("Select all")').first().click();
  else for (const n of select) await pageButton(s.page, n).click();
  await s.run();
  expect(await s.waitForResult()).toEqual({ status: 'complete' });
  const files = await s.download();
  await s.close();
  return files[0].bytes;
}

describe('verifier: duplicate-pages output in the browser pdf.js', () => {
  it('BUG: "Select all" on a 3-page PDF -> the site\'s own pdf.js previews must show all 6 pages of the result (currently 1 of 6)', async () => {
    const out = await duplicate(3, 'all');
    expect((await loadPdf(out)).getPageCount()).toBe(6);
    const res = await rotateToolThumbs(out, 6);
    console.log('SELECT-ALL thumbs', JSON.stringify(res));
    expect(res.rendered).toBe(6);
  });

  it('single-page source is NOT affected (corrects the auditor\'s "always the case for a 1-page form")', async () => {
    const out = await duplicate(1, [1]);
    expect((await loadPdf(out)).getPageCount()).toBe(2);
    const res = await rotateToolThumbs(out, 2);
    expect(res.rendered).toBe(2);
  });

  it('duplicate NOT touching the last page -> pdf.js copes', async () => {
    const out = await duplicate(3, [1]);
    const res = await rotateToolThumbs(out, 4);
    expect(res.rendered).toBe(4);
  });
});

describe('verifier: encrypted PDF in reorder / rotate', () => {
  for (const tool of ['reorder', 'rotate'] as const) {
    it(`BUG: ${tool}: a password-protected PDF must produce a visible, human-readable error (currently: no panel, no error, disabled button)`, async () => {
      const s = await ToolSession.open(browser, tool);
      await s.upload([pdfUpload('protected.pdf', await encryptedLooking())]);
      await s.page.locator('p:text-is("protected.pdf")').waitFor({ timeout: 10_000 });
      await s.page.waitForTimeout(1500);
      const state = {
        disabled: await s.actionButton().isDisabled(),
        error: await s.errorText(),
        panel: await s.page.locator('div[draggable="true"], div.grid > div').count(),
      };
      console.log(`ENCRYPTED ${tool}`, JSON.stringify(state));
      expect(state.error ?? '', 'no error is shown at all').toMatch(/password|protected|encrypted/i);
      expect(state.error ?? '').not.toMatch(/PDFDocument\.load|ignoreEncryption/);
      await s.close();
    });
  }
});
