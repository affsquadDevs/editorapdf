import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser, Page } from 'playwright-core';
import { PDFArray, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import { launchBrowser, ToolSession } from '../helpers/browser';
import { makePdf, loadPdf, A4, LETTER } from '../helpers/fixtures';

let browser: Browser;
beforeAll(async () => { browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); });

const pdfUpload = (name: string, bytes: Uint8Array) => ({ name, mimeType: 'application/pdf', bytes });

const pageButton = (page: Page, n: number) => page.locator(`div.grid button:text-is("${n}")`);
const copiesInput = (page: Page) => page.locator('input[type="number"]');

async function waitForGrid(page: Page, total: number) {
  await pageButton(page, total).waitFor({ timeout: 15_000 });
}

/**
 * Page labels read from the content streams with pdf-lib (the pdf.js based helper cannot be used:
 * pdf.js rejects the current output of this tool - see the BUG tests).
 */
async function pageLabels(bytes: Uint8Array): Promise<string[]> {
  const doc = await loadPdf(bytes);
  return doc.getPages().map((page) => {
    const contents = page.node.Contents();
    const streams = contents instanceof PDFArray ? contents.asArray().map((r) => doc.context.lookup(r)) : [contents];
    let raw = '';
    for (const st of streams) {
      if (st instanceof PDFRawStream) raw += Buffer.from(decodePDFRawStream(st).decode()).toString('latin1');
    }
    return [...raw.matchAll(/<([0-9A-Fa-f]+)>\s*Tj/g)].map((m) => Buffer.from(m[1], 'hex').toString('latin1')).join(' ');
  });
}

describe('duplicate-pages tool page', () => {
  it('happy path: selected pages get N copies right after the original', async () => {
    const s = await ToolSession.open(browser, 'duplicate-pages');
    await s.upload([pdfUpload('form.pdf', await makePdf({ pages: 4, sizes: [A4, LETTER, A4, A4], rotations: [0, 90, 0, 0] }))]);
    await waitForGrid(s.page, 4);
    await pageButton(s.page, 2).click();
    await pageButton(s.page, 3).click();
    await s.page.locator('button:text-is("+")').click(); // 2 copies
    expect(await copiesInput(s.page).inputValue()).toBe('2');
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(files).toHaveLength(1);
    expect(files[0].filename).toBe('form_updated.pdf');
    expect(await pageLabels(files[0].bytes)).toEqual([
      'Page 1', 'Page 2', 'Page 2', 'Page 2', 'Page 3', 'Page 3', 'Page 3', 'Page 4',
    ]);
    const pages = (await loadPdf(files[0].bytes)).getPages();
    expect([pages[2].getWidth(), pages[2].getHeight()]).toEqual(LETTER);
    expect(pages[2].getRotation().angle).toBe(90);
    expect(s.pageErrors).toEqual([]);
    await s.close();
  });

  it('"Select all" duplicates every page once', async () => {
    const s = await ToolSession.open(browser, 'duplicate-pages');
    await s.upload([pdfUpload('in.pdf', await makePdf({ pages: 3 }))]);
    await waitForGrid(s.page, 3);
    await s.page.locator('button:text-is("Select all")').click();
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(await pageLabels(files[0].bytes)).toEqual(['Page 1', 'Page 1', 'Page 2', 'Page 2', 'Page 3', 'Page 3']);
    await s.close();
  });

  it('running without a selection shows a clear error', async () => {
    const s = await ToolSession.open(browser, 'duplicate-pages');
    await s.upload([pdfUpload('in.pdf', await makePdf({ pages: 2 }))]);
    await waitForGrid(s.page, 2);
    await s.run();
    const res = await s.waitForResult(15_000);
    expect(res).toEqual({ status: 'error', message: 'Please specify which pages to duplicate' });
    await s.close();
  });

  it('Start Over clears selection and copies for the next file', async () => {
    const s = await ToolSession.open(browser, 'duplicate-pages');
    await s.upload([pdfUpload('a.pdf', await makePdf({ pages: 2 }))]);
    await waitForGrid(s.page, 2);
    await pageButton(s.page, 1).click();
    await copiesInput(s.page).fill('4');
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    await s.page.locator('button:has-text("Start Over")').click();

    await s.upload([pdfUpload('b.pdf', await makePdf({ pages: 2, label: (n) => `B${n}` }))]);
    await waitForGrid(s.page, 2);
    expect(await copiesInput(s.page).inputValue()).toBe('1');
    await pageButton(s.page, 2).click();
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(files[0].filename).toBe('b_updated.pdf');
    expect(await pageLabels(files[0].bytes)).toEqual(['B1', 'B2', 'B2']);
    await s.close();
  });

  // ---------------------------------------------------------------- bugs

  it('BUG: the downloaded PDF must contain independent page objects (same object is referenced several times)', async () => {
    const s = await ToolSession.open(browser, 'duplicate-pages');
    await s.upload([pdfUpload('in.pdf', await makePdf({ pages: 2 }))]);
    await waitForGrid(s.page, 2);
    await pageButton(s.page, 2).click();
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    const refs = (await loadPdf(files[0].bytes)).getPages().map((p) => p.ref.toString());
    expect(refs).toHaveLength(3);
    expect(new Set(refs).size).toBe(3);
    await s.close();
  });

  it('BUG: the result must open completely in pdf.js - feeding it to this site\'s own Rotate tool must render a thumbnail for every page', async () => {
    const s = await ToolSession.open(browser, 'duplicate-pages');
    await s.upload([pdfUpload('in.pdf', await makePdf({ pages: 4 }))]);
    await waitForGrid(s.page, 4);
    await pageButton(s.page, 2).click();
    await pageButton(s.page, 4).click(); // duplicating the LAST page is what trips pdf.js
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    await s.close();
    expect((await loadPdf(files[0].bytes)).getPageCount()).toBe(6);

    const renderedThumbs = async (bytes: Uint8Array) => {
      const r = await ToolSession.open(browser, 'rotate');
      await r.upload([pdfUpload('dup.pdf', bytes)]);
      const cards = r.page.locator('div.grid > div').filter({ has: r.page.locator('span:text-matches("^Page \\\\d+$")') });
      await expect.poll(async () => cards.count(), { timeout: 20_000 }).toBe(6);
      // give pdf.js time to render
      await expect
        .poll(async () => r.page.locator('div.grid > div div.animate-spin').count(), { timeout: 60_000 })
        .toBe(0);
      await r.page.waitForTimeout(1500);
      const rendered = await cards.locator('button.group img').count();
      await r.close();
      return rendered;
    };
    // control: an ordinary 6-page PDF gets 6 thumbnails
    expect(await renderedThumbs(await makePdf({ pages: 6 }))).toBe(6);
    // the tool's output
    expect(await renderedThumbs(files[0].bytes)).toBe(6);
  });

  it('BUG: clearing the copies field and typing 3 must give 3 copies (field snaps back to "1", user ends up with 10)', async () => {
    const s = await ToolSession.open(browser, 'duplicate-pages');
    await s.upload([pdfUpload('in.pdf', await makePdf({ pages: 2 }))]);
    await waitForGrid(s.page, 2);
    await pageButton(s.page, 1).click();
    const input = copiesInput(s.page);
    await input.click();
    await s.page.keyboard.press('End');
    await s.page.keyboard.press('Backspace');
    await s.page.keyboard.type('3');
    expect.soft(await input.inputValue()).toBe('3');
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    expect((await loadPdf(files[0].bytes)).getPageCount()).toBe(2 + 3);
    await s.close();
  });

  it('BUG: replacing the file must clear the page selection made for the previous document', async () => {
    const s = await ToolSession.open(browser, 'duplicate-pages');
    await s.upload([pdfUpload('a.pdf', await makePdf({ pages: 5 }))]);
    await waitForGrid(s.page, 5);
    await pageButton(s.page, 5).click();

    await s.upload([pdfUpload('b.pdf', await makePdf({ pages: 2 }))]);
    await s.page.locator('p:text-is("b.pdf")').waitFor({ timeout: 10_000 });
    await expect.poll(async () => pageButton(s.page, 5).count(), { timeout: 10_000 }).toBe(0);
    await s.page.waitForTimeout(500);
    // nothing was chosen for b.pdf, so nothing may be selected
    expect(await s.page.locator('div.grid button.border-primary-500').count()).toBe(0);
    await s.close();
  });
});
