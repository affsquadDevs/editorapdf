import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import sharp from 'sharp';
import crypto from 'node:crypto';
import type { Browser, Page } from 'playwright-core';
import { PDFDocument, PDFName, PDFDict, PDFArray, PDFRef } from 'pdf-lib';
import { launchBrowser, ToolSession } from '../helpers/browser';
import { makePdf, makePdfDoc, makeOutlinePdf, makeFormPdf, loadPdf, pageTexts, A4, LETTER } from '../helpers/fixtures';

let browser: Browser;
beforeAll(async () => { browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); });

const pdfUpload = (name: string, bytes: Uint8Array) => ({ name, mimeType: 'application/pdf', bytes });

const rows = (page: Page) => page.locator('div[draggable="true"]');

/** Order shown in the "New page order:" strip (original 1-based page numbers). */
async function uiOrder(page: Page): Promise<number[]> {
  const strip = page.locator('p:has-text("New page order:")').locator('xpath=following-sibling::div[1]').locator('> span');
  const texts = await strip.allTextContents();
  return texts.map((t) => parseInt(t, 10));
}

async function waitForRows(page: Page, count: number) {
  await expect.poll(async () => rows(page).count(), { timeout: 20_000 }).toBe(count);
}

/** Pick "Position N" in the dropdown of the row that currently shows original page `originalPage`. */
async function setPositionViaDropdown(page: Page, originalPage: number, position: number) {
  const order = await uiOrder(page);
  const row = rows(page).nth(order.indexOf(originalPage));
  await row.locator('div.relative > button').first().click();
  await row.locator(`button:text-is("Position ${position}")`).click();
}

/**
 * A dropdown's full-screen click-catcher may (wrongly) still be open after picking a value -
 * see the dedicated BUG test. Close it so the other tests can keep going.
 */
async function dismissDropdownOverlay(page: Page) {
  await page.waitForTimeout(200);
  if (await page.locator('div.fixed.inset-0.z-10').count()) {
    await page.mouse.click(4, 500);
    await page.waitForTimeout(200);
  }
}

function outlineTitles(doc: PDFDocument): string[] {
  const outlines = doc.catalog.lookupMaybe(PDFName.of('Outlines'), PDFDict);
  if (!outlines) return [];
  const titles: string[] = [];
  let item = outlines.lookupMaybe(PDFName.of('First'), PDFDict);
  while (item) {
    const t: any = item.lookup(PDFName.of('Title'));
    titles.push(t?.decodeText ? t.decodeText() : String(t));
    item = item.lookupMaybe(PDFName.of('Next'), PDFDict);
  }
  return titles;
}

describe('reorder tool page', () => {
  it('happy path: move buttons change the order and the download follows the UI', async () => {
    const s = await ToolSession.open(browser, 'reorder');
    await s.upload([pdfUpload('book.pdf', await makePdf({ pages: 4, sizes: [A4, LETTER, A4, [300, 500]], rotations: [0, 90, 0, 0] }))]);
    await waitForRows(s.page, 4);
    expect(await uiOrder(s.page)).toEqual([1, 2, 3, 4]);

    // page 4 up twice -> 1,4,2,3 ; page 1 down once -> 4,1,2,3
    await rows(s.page).nth(3).locator('button[title="Move up"]').click();
    await rows(s.page).nth(2).locator('button[title="Move up"]').click();
    expect(await uiOrder(s.page)).toEqual([1, 4, 2, 3]);
    await rows(s.page).nth(0).locator('button[title="Move down"]').click();
    expect(await uiOrder(s.page)).toEqual([4, 1, 2, 3]);

    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(files).toHaveLength(1);
    expect(files[0].filename).toBe('book_reordered.pdf');
    expect(await pageTexts(files[0].bytes)).toEqual(['Page 4', 'Page 1', 'Page 2', 'Page 3']);
    const pages = (await loadPdf(files[0].bytes)).getPages();
    // size + rotation travel with the page
    expect([pages[0].getWidth(), pages[0].getHeight()]).toEqual([300, 500]);
    expect([pages[2].getWidth(), pages[2].getHeight()]).toEqual(LETTER);
    expect(pages.map((p) => p.getRotation().angle)).toEqual([0, 0, 90, 0]);
    expect(s.pageErrors).toEqual([]);
    await s.close();
  });

  it('position dropdown moves a page to the chosen slot and the download follows', async () => {
    const s = await ToolSession.open(browser, 'reorder');
    await s.upload([pdfUpload('in.pdf', await makePdf({ pages: 4 }))]);
    await waitForRows(s.page, 4);
    await setPositionViaDropdown(s.page, 4, 1);
    expect(await uiOrder(s.page)).toEqual([4, 1, 2, 3]);
    await dismissDropdownOverlay(s.page);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(await pageTexts(files[0].bytes)).toEqual(['Page 4', 'Page 1', 'Page 2', 'Page 3']);
    await s.close();
  });

  it('"Reset order" restores 1..N', async () => {
    const s = await ToolSession.open(browser, 'reorder');
    await s.upload([pdfUpload('in.pdf', await makePdf({ pages: 3 }))]);
    await waitForRows(s.page, 3);
    await rows(s.page).nth(2).locator('button[title="Move up"]').click();
    expect(await uiOrder(s.page)).toEqual([1, 3, 2]);
    await s.page.locator('button:has-text("Reset order")').click();
    expect(await uiOrder(s.page)).toEqual([1, 2, 3]);
    await s.close();
  });

  it('drag & drop of a row reorders the pages', async () => {
    const s = await ToolSession.open(browser, 'reorder');
    await s.upload([pdfUpload('in.pdf', await makePdf({ pages: 3 }))]);
    await waitForRows(s.page, 3);
    await rows(s.page).nth(2).dragTo(rows(s.page).nth(0));
    expect(await uiOrder(s.page)).toEqual([3, 1, 2]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(await pageTexts(files[0].bytes)).toEqual(['Page 3', 'Page 1', 'Page 2']);
    await s.close();
  });

  it('single-page PDF can be saved unchanged', async () => {
    const s = await ToolSession.open(browser, 'reorder');
    await s.upload([pdfUpload('one.pdf', await makePdf({ pages: 1 }))]);
    await waitForRows(s.page, 1);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(await pageTexts(files[0].bytes)).toEqual(['Page 1']);
    await s.close();
  });

  it('Start Over clears the previous order before the next file', async () => {
    const s = await ToolSession.open(browser, 'reorder');
    await s.upload([pdfUpload('a.pdf', await makePdf({ pages: 3, label: (n) => `A${n}` }))]);
    await waitForRows(s.page, 3);
    await rows(s.page).nth(2).locator('button[title="Move up"]').click();
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    await s.page.locator('button:has-text("Start Over")').click();
    await s.upload([pdfUpload('b.pdf', await makePdf({ pages: 3, label: (n) => `B${n}` }))]);
    await waitForRows(s.page, 3);
    expect(await uiOrder(s.page)).toEqual([1, 2, 3]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(files[0].filename).toBe('b_reordered.pdf');
    expect(await pageTexts(files[0].bytes)).toEqual(['B1', 'B2', 'B3']);
    await s.close();
  });

  // ---------------------------------------------------------------- bugs

  it('BUG: after using the position dropdown, "Move down" must move the page in THAT row (it moves a different page)', async () => {
    const s = await ToolSession.open(browser, 'reorder');
    await s.upload([pdfUpload('in.pdf', await makePdf({ pages: 3 }))]);
    await waitForRows(s.page, 3);
    await setPositionViaDropdown(s.page, 3, 1);
    expect(await uiOrder(s.page)).toEqual([3, 1, 2]);
    await dismissDropdownOverlay(s.page);
    // Move the first row (page 3) one slot down -> expected 1,3,2
    await rows(s.page).nth(0).locator('button[title="Move down"]').click();
    expect(await uiOrder(s.page)).toEqual([1, 3, 2]);
    await s.close();
  });

  it('BUG: after using the position dropdown, drag & drop must move the dragged row (it moves a different page)', async () => {
    const s = await ToolSession.open(browser, 'reorder');
    await s.upload([pdfUpload('in.pdf', await makePdf({ pages: 3 }))]);
    await waitForRows(s.page, 3);
    await setPositionViaDropdown(s.page, 3, 1);
    expect(await uiOrder(s.page)).toEqual([3, 1, 2]);
    await dismissDropdownOverlay(s.page);
    // drag the last row (page 2) to the top -> expected 2,3,1
    await rows(s.page).nth(2).dragTo(rows(s.page).nth(0));
    expect(await uiOrder(s.page)).toEqual([2, 3, 1]);
    await s.close();
  });

  it('BUG: picking a position must close the dropdown (another dropdown + full-screen click-catcher stays open)', async () => {
    const s = await ToolSession.open(browser, 'reorder');
    await s.upload([pdfUpload('in.pdf', await makePdf({ pages: 3 }))]);
    await waitForRows(s.page, 3);
    await setPositionViaDropdown(s.page, 3, 1);
    await s.page.waitForTimeout(300);
    expect(await s.page.locator('button:text-is("Position 2")').count()).toBe(0);
    expect(await s.page.locator('div.fixed.inset-0.z-10').count()).toBe(0);
    await s.close();
  });

  it('BUG: replacing the file with another PDF of the same page count must reset the order (UI shows old order, output ignores it)', async () => {
    const s = await ToolSession.open(browser, 'reorder');
    await s.upload([pdfUpload('a.pdf', await makePdf({ pages: 3, label: (n) => `A${n}` }))]);
    await waitForRows(s.page, 3);
    await rows(s.page).nth(2).locator('button[title="Move up"]').click();
    await rows(s.page).nth(1).locator('button[title="Move up"]').click();
    expect(await uiOrder(s.page)).toEqual([3, 1, 2]);

    // user drops a different file on the (still visible) upload zone
    await s.upload([pdfUpload('b.pdf', await makePdf({ pages: 3, label: (n) => `B${n}` }))]);
    await s.page.locator('p:text-is("b.pdf")').waitFor({ timeout: 10_000 });
    await s.page.waitForTimeout(1000);
    const shown = await uiOrder(s.page);

    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    const got = await pageTexts(files[0].bytes);
    // What the user sees in "New page order" must be what they get.
    expect(got).toEqual(shown.map((n) => `B${n}`));
    await s.close();
  });

  it('BUG: after replacing the file, the full-size page preview must show the NEW document (cached image of the old one is shown)', async () => {
    const s = await ToolSession.open(browser, 'reorder');
    await s.upload([pdfUpload('a.pdf', await makePdf({ pages: 2, label: (n) => `AAAA ${n}` }))]);
    await waitForRows(s.page, 2);
    await rows(s.page).nth(0).locator('button.group img').waitFor({ timeout: 30_000 });
    await rows(s.page).nth(0).locator('button.group').click();
    const full = s.page.locator('div.fixed.inset-0.z-50 img');
    await full.waitFor({ timeout: 30_000 });
    const oldFull = await full.getAttribute('src');
    await s.page.keyboard.press('Escape');

    // a different document, even with a different page count
    await s.upload([pdfUpload('b.pdf', await makePdf({ pages: 3, label: (n) => `BBBBBBBB ${n}`, lines: ['completely different content'] }))]);
    await waitForRows(s.page, 3);
    await rows(s.page).nth(0).locator('button.group img').waitFor({ timeout: 30_000 });
    await s.page.waitForTimeout(1000);
    await rows(s.page).nth(0).locator('button.group').click();
    await full.waitFor({ timeout: 30_000 });
    const newFull = await full.getAttribute('src');
    expect(newFull === oldFull, 'preview of page 1 is still the image of the previous document').toBe(false);
    await s.close();
  });

  it('BUG: bookmarks, internal links, metadata and form fields must survive a reorder', async () => {
    const s = await ToolSession.open(browser, 'reorder');
    const src = await makeOutlinePdf(
      [
        { title: 'Chapter 1', pageIndex: 0 },
        { title: 'Chapter 3', pageIndex: 2 },
      ],
      { pages: 3, title: 'Quarterly Report', author: 'Jane Doe' },
    );
    // add an internal "go to page 3" link on page 1 (like a table of contents entry)
    const withLink = await PDFDocument.load(src);
    const srcPages = withLink.getPages();
    const link = withLink.context.obj({
      Type: 'Annot', Subtype: 'Link', Rect: [50, 700, 250, 720], Border: [0, 0, 0],
      Dest: [srcPages[2].ref, PDFName.of('Fit')],
    });
    srcPages[0].node.set(PDFName.of('Annots'), withLink.context.obj([withLink.context.register(link)]));

    await s.upload([pdfUpload('in.pdf', await withLink.save())]);
    await waitForRows(s.page, 3);
    await rows(s.page).nth(2).locator('button[title="Move up"]').click(); // 1,3,2
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const out = await loadPdf((await s.download())[0].bytes);
    await s.close();
    const outPages = out.getPages();
    const dest = outPages[0].node.Annots()!.lookup(0, PDFDict).lookup(PDFName.of('Dest'), PDFArray);
    const linkTargetIndex = outPages.findIndex((p) => p.ref === (dest.get(0) as PDFRef));

    const f = await ToolSession.open(browser, 'reorder');
    await f.upload([pdfUpload('form.pdf', await makeFormPdf())]);
    await waitForRows(f.page, 2);
    await rows(f.page).nth(1).locator('button[title="Move up"]').click();
    await f.run();
    expect(await f.waitForResult()).toEqual({ status: 'complete' });
    const formOut = await loadPdf((await f.download())[0].bytes);
    await f.close();

    expect.soft(outlineTitles(out)).toEqual(['Chapter 1', 'Chapter 3']);
    expect.soft(linkTargetIndex, 'internal link must point at old page 3, now at index 1').toBe(1);
    expect.soft(out.getTitle()).toBe('Quarterly Report');
    expect.soft(formOut.getForm().getFields().map((x) => x.getName()).sort()).toEqual([
      'applicant.agree',
      'applicant.country',
      'applicant.name',
    ]);
  });

  it('BUG: output size must stay close to the input when pages share resources (every page gets its own copy of shared images/fonts)', async () => {
    const noise = crypto.randomBytes(400 * 400 * 3);
    const jpg = await sharp(noise, { raw: { width: 400, height: 400, channels: 3 } }).jpeg({ quality: 90 }).toBuffer();
    const doc = await makePdfDoc({ pages: 10 });
    const img = await doc.embedJpg(jpg);
    for (const p of doc.getPages()) p.drawImage(img, { x: 50, y: 300, width: 200, height: 200 });
    const src = await doc.save();

    const s = await ToolSession.open(browser, 'reorder');
    await s.upload([pdfUpload('letterhead.pdf', src)]);
    await waitForRows(s.page, 10);
    await rows(s.page).nth(1).locator('button[title="Move up"]').click();
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    await s.close();
    expect((await loadPdf(files[0].bytes)).getPageCount()).toBe(10);
    // generous allowance: 1.5x. Currently ~10x.
    expect(files[0].bytes.length).toBeLessThan(src.length * 1.5);
  });

  it('BUG: a corrupt / unreadable PDF must produce a visible error (currently: nothing happens, button stays disabled)', async () => {
    const s = await ToolSession.open(browser, 'reorder');
    await s.upload([pdfUpload('broken.pdf', new TextEncoder().encode('%PDF-1.4\nthis is not really a pdf'))]);
    await s.page.locator('p:text-is("broken.pdf")').waitFor({ timeout: 10_000 });
    await s.page.waitForTimeout(1500);
    const disabled = await s.actionButton().isDisabled();
    const error = await s.errorText();
    // Either the user can press the button and get an error, or an error is already shown.
    expect({ disabled, hasError: !!error }).not.toEqual({ disabled: true, hasError: false });
    await s.close();
  });
});
