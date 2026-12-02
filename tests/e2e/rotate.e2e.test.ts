import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser, Page, Locator } from 'playwright-core';
import { launchBrowser, ToolSession } from '../helpers/browser';
import { makePdf, loadPdf, pageTexts, A4, LETTER } from '../helpers/fixtures';

let browser: Browser;
beforeAll(async () => { browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); });

const pdfUpload = (name: string, bytes: Uint8Array) => ({ name, mimeType: 'application/pdf', bytes });

const OPTION_LABEL: Record<number, string> = {
  0: '0° (No rotation)',
  90: '90° clockwise',
  180: '180°',
  270: '90° counter-clockwise',
};

/** The card of page N in the rotate grid. */
function card(page: Page, pageNumber: number): Locator {
  return page
    .locator('div.grid > div')
    .filter({ has: page.locator(`span:text-is("Page ${pageNumber}")`) })
    .first();
}

async function waitForCards(page: Page, count: number) {
  await expect
    .poll(async () => page.locator('div.grid > div').filter({ has: page.locator('span:text-matches("^Page \\\\d+$")') }).count(), {
      timeout: 20_000,
    })
    .toBe(count);
}

/** The dropdown's click-catcher may (wrongly) stay open after a pick - see the BUG test. */
async function dismissDropdownOverlay(page: Page) {
  await page.waitForTimeout(150);
  if (await page.locator('div.fixed.inset-0.z-10').count()) {
    await page.mouse.click(4, 500);
    await page.waitForTimeout(150);
  }
}

async function setRotation(page: Page, pageNumber: number, angle: 0 | 90 | 180 | 270) {
  const c = card(page, pageNumber);
  await c.locator('div.relative > button').click();
  await c.locator(`button:text-is("${OPTION_LABEL[angle]}")`).click();
  await dismissDropdownOverlay(page);
}

const rotationsOf = async (bytes: Uint8Array) => (await loadPdf(bytes)).getPages().map((p) => p.getRotation().angle);

describe('rotate tool page', () => {
  it('happy path: per-page rotation from the dropdown ends up in the downloaded PDF', async () => {
    const s = await ToolSession.open(browser, 'rotate');
    await s.upload([pdfUpload('scan.pdf', await makePdf({ pages: 3, sizes: [A4, LETTER, A4] }))]);
    await waitForCards(s.page, 3);
    expect(await s.actionButton().isDisabled()).toBe(true); // nothing to do yet

    await setRotation(s.page, 2, 90);
    await setRotation(s.page, 3, 180);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(files).toHaveLength(1);
    expect(files[0].filename).toBe('scan_rotated.pdf');
    expect(await rotationsOf(files[0].bytes)).toEqual([0, 90, 180]);
    expect(await pageTexts(files[0].bytes)).toEqual(['Page 1', 'Page 2', 'Page 3']);
    const p2 = (await loadPdf(files[0].bytes)).getPage(1);
    expect([p2.getWidth(), p2.getHeight()]).toEqual(LETTER);
    expect(s.pageErrors).toEqual([]);
    await s.close();
  });

  it('"Select all" + "apply to all selected" rotates every page, on top of an existing /Rotate', async () => {
    const s = await ToolSession.open(browser, 'rotate');
    await s.upload([pdfUpload('in.pdf', await makePdf({ pages: 3, rotations: [90, 0, 270] }))]);
    await waitForCards(s.page, 3);
    await s.page.locator('button:text-is("Select all")').click();
    const bulk = s.page.locator('div').filter({ has: s.page.locator('> p:has-text("Apply rotation to all selected pages")') }).last();
    await bulk.locator(`button:text-is("${OPTION_LABEL[270]}")`).click();
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    // +270 each: 90->0, 0->270, 270->180
    expect(await rotationsOf(files[0].bytes)).toEqual([0, 270, 180]);
    await s.close();
  });

  it('only checked pages get the bulk rotation; setting a page back to 0° removes it', async () => {
    const s = await ToolSession.open(browser, 'rotate');
    await s.upload([pdfUpload('in.pdf', await makePdf({ pages: 3 }))]);
    await waitForCards(s.page, 3);
    // tick page 1 and 3
    await card(s.page, 1).locator('button.w-5.h-5').click();
    await card(s.page, 3).locator('button.w-5.h-5').click();
    const bulk = s.page.locator('div').filter({ has: s.page.locator('> p:has-text("Apply rotation to all selected pages")') }).last();
    await bulk.locator(`button:text-is("${OPTION_LABEL[180]}")`).click();
    await setRotation(s.page, 3, 0);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(await rotationsOf(files[0].bytes)).toEqual([180, 0, 0]);
    await s.close();
  });

  it('Start Over forgets the previous rotations', async () => {
    const s = await ToolSession.open(browser, 'rotate');
    await s.upload([pdfUpload('a.pdf', await makePdf({ pages: 2 }))]);
    await waitForCards(s.page, 2);
    await setRotation(s.page, 1, 90);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    await s.page.locator('button:has-text("Start Over")').click();

    await s.upload([pdfUpload('b.pdf', await makePdf({ pages: 2 }))]);
    await waitForCards(s.page, 2);
    expect(await s.actionButton().isDisabled()).toBe(true); // no stale rotation
    await setRotation(s.page, 2, 180);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(files[0].filename).toBe('b_rotated.pdf');
    expect(await rotationsOf(files[0].bytes)).toEqual([0, 180]);
    await s.close();
  });

  // ---------------------------------------------------------------- bugs

  it('BUG: picking an angle must close the dropdown (it stays open together with a full-screen click-catcher)', async () => {
    const s = await ToolSession.open(browser, 'rotate');
    await s.upload([pdfUpload('in.pdf', await makePdf({ pages: 2 }))]);
    await waitForCards(s.page, 2);
    const c = card(s.page, 1);
    await c.locator('div.relative > button').click();
    await c.locator(`button:text-is("${OPTION_LABEL[90]}")`).click();
    await s.page.waitForTimeout(300);
    expect(await s.page.locator(`button:text-is("${OPTION_LABEL[180]}")`).count()).toBe(0);
    expect(await s.page.locator('div.fixed.inset-0.z-10').count()).toBe(0);
    await s.close();
  });

  it('BUG: replacing the file must not carry the old rotations over to the new document', async () => {
    const s = await ToolSession.open(browser, 'rotate');
    await s.upload([pdfUpload('a.pdf', await makePdf({ pages: 2, label: (n) => `A${n}` }))]);
    await waitForCards(s.page, 2);
    await setRotation(s.page, 1, 90);

    // user picks another file in the (still visible) upload zone
    await s.upload([pdfUpload('b.pdf', await makePdf({ pages: 2, label: (n) => `B${n}` }))]);
    await s.page.locator('p:text-is("b.pdf")').waitFor({ timeout: 10_000 });
    await s.page.waitForTimeout(1000);
    // A fresh document must start with no rotation selected.
    expect.soft((await card(s.page, 1).locator('div.relative > button').textContent())?.trim()).toBe('0°');
    expect.soft(await s.actionButton().isDisabled()).toBe(true);
    await s.close();
  });

  it('BUG: after replacing the file, thumbnails / full-size preview must show the NEW document (stale cached images of the old one are shown)', async () => {
    const s = await ToolSession.open(browser, 'rotate');
    await s.upload([pdfUpload('a.pdf', await makePdf({ pages: 2, label: (n) => `AAAA ${n}` }))]);
    await waitForCards(s.page, 2);
    await setRotation(s.page, 1, 90);
    const thumb = card(s.page, 1).locator('img');
    await thumb.waitFor({ timeout: 30_000 });
    // wait until the rotated (landscape) thumbnail is in place
    await expect
      .poll(async () => thumb.evaluate((el: HTMLImageElement) => el.naturalWidth > el.naturalHeight), { timeout: 30_000 })
      .toBe(true);
    const oldThumb = await thumb.getAttribute('src');

    // full-size preview of page 2 (rotation 0) of document A
    await card(s.page, 2).locator('button.group').click();
    const full = s.page.locator('img[alt*="full size"]');
    await full.waitFor({ timeout: 30_000 });
    const oldFull = await full.getAttribute('src');
    await s.page.keyboard.press('Escape');

    await s.upload([pdfUpload('b.pdf', await makePdf({ pages: 2, label: (n) => `BBBBBBBB ${n}`, lines: ['completely different content'] }))]);
    await s.page.locator('p:text-is("b.pdf")').waitFor({ timeout: 10_000 });
    await s.page.waitForTimeout(2500);

    const newThumb = await card(s.page, 1).locator('img').getAttribute('src');
    await card(s.page, 2).locator('button.group').click();
    await full.waitFor({ timeout: 30_000 });
    const newFull = await full.getAttribute('src');

    expect.soft(newThumb === oldThumb, 'page-1 thumbnail is still the image of the previous document').toBe(false);
    expect.soft(newFull === oldFull, 'full-size preview is still the image of the previous document').toBe(false);
    await s.close();
  });

  it('BUG: a corrupt / unreadable PDF must produce a visible error (currently: nothing happens, button stays disabled)', async () => {
    const s = await ToolSession.open(browser, 'rotate');
    await s.upload([pdfUpload('broken.pdf', new TextEncoder().encode('%PDF-1.4\nthis is not really a pdf'))]);
    await s.page.locator('p:text-is("broken.pdf")').waitFor({ timeout: 10_000 });
    await s.page.waitForTimeout(1500);
    const disabled = await s.actionButton().isDisabled();
    const error = await s.errorText();
    expect({ disabled, hasError: !!error }).not.toEqual({ disabled: true, hasError: false });
    await s.close();
  });
});
