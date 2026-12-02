import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser, Page } from 'playwright-core';
import { PDFString } from 'pdf-lib';
import { launchBrowser, ToolSession } from '../helpers/browser';
import { makePdf, makePdfDoc, loadPdf, pageTexts, LETTER } from '../helpers/fixtures';

let browser: Browser;
beforeAll(async () => { browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); });

const pdfUpload = (name: string, bytes: Uint8Array) => ({ name, mimeType: 'application/pdf', bytes });

const positionButton = (page: Page, label: 'Beginning' | 'End' | 'After Page...') =>
  page.locator(`button:text-is("${label}")`);

/** "Number of blank pages" input (the last number input of the settings card). */
const countInput = (page: Page) => page.locator('input[type="number"]').last();
/** "After which page?" input (only rendered for the "After Page..." position). */
const afterInput = (page: Page) => page.locator('input[type="number"]').first();

async function waitForSettings(page: Page) {
  await positionButton(page, 'End').waitFor({ timeout: 15_000 });
}

/** PDF whose trailer carries an /Encrypt dictionary - pdf-lib refuses it exactly like a real protected PDF. */
async function makeEncryptedLookingPdf(): Promise<Uint8Array> {
  const doc = await makePdfDoc({ pages: 2 });
  const enc = doc.context.obj({
    Filter: 'Standard', V: 1, R: 2, P: -44,
    O: PDFString.of('x'.repeat(32)), U: PDFString.of('y'.repeat(32)),
  });
  doc.context.trailerInfo.Encrypt = doc.context.register(enc);
  return doc.save({ useObjectStreams: false });
}

describe('insert-blank tool page', () => {
  it('happy path (defaults): one blank page is appended at the end', async () => {
    const s = await ToolSession.open(browser, 'insert-blank');
    await s.upload([pdfUpload('notes.pdf', await makePdf({ pages: 3, size: LETTER }))]);
    await waitForSettings(s.page);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(files).toHaveLength(1);
    expect(files[0].filename).toBe('notes_updated.pdf');
    expect(await pageTexts(files[0].bytes)).toEqual(['Page 1', 'Page 2', 'Page 3', '']);
    const blank = (await loadPdf(files[0].bytes)).getPage(3);
    expect([blank.getWidth(), blank.getHeight()]).toEqual(LETTER);
    expect(s.pageErrors).toEqual([]);
    await s.close();
  });

  it('"Beginning" + count set with the + button', async () => {
    const s = await ToolSession.open(browser, 'insert-blank');
    await s.upload([pdfUpload('in.pdf', await makePdf({ pages: 2 }))]);
    await waitForSettings(s.page);
    await positionButton(s.page, 'Beginning').click();
    await s.page.locator('button:text-is("+")').click();
    await s.page.locator('button:text-is("+")').click();
    expect(await countInput(s.page).inputValue()).toBe('3');
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(await pageTexts(files[0].bytes)).toEqual(['', '', '', 'Page 1', 'Page 2']);
    await s.close();
  });

  it('"After Page..." defaults to the last page and honours a typed page number', async () => {
    const s = await ToolSession.open(browser, 'insert-blank');
    await s.upload([pdfUpload('in.pdf', await makePdf({ pages: 4 }))]);
    await waitForSettings(s.page);
    await positionButton(s.page, 'After Page...').click();
    expect(await afterInput(s.page).inputValue()).toBe('4');
    await afterInput(s.page).fill('2');
    await countInput(s.page).fill('2');
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(await pageTexts(files[0].bytes)).toEqual(['Page 1', 'Page 2', '', '', 'Page 3', 'Page 4']);
    await s.close();
  });

  it('out-of-range values are clamped (page 99 of 3 -> 3, count 500 -> 100)', async () => {
    const s = await ToolSession.open(browser, 'insert-blank');
    await s.upload([pdfUpload('in.pdf', await makePdf({ pages: 3 }))]);
    await waitForSettings(s.page);
    await positionButton(s.page, 'After Page...').click();
    await afterInput(s.page).fill('99');
    expect(await afterInput(s.page).inputValue()).toBe('3');
    await countInput(s.page).fill('500');
    expect(await countInput(s.page).inputValue()).toBe('100');
    await s.close();
  });

  it('Start Over resets position / count for the next file', async () => {
    const s = await ToolSession.open(browser, 'insert-blank');
    await s.upload([pdfUpload('a.pdf', await makePdf({ pages: 2 }))]);
    await waitForSettings(s.page);
    await positionButton(s.page, 'Beginning').click();
    await countInput(s.page).fill('4');
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    await s.page.locator('button:has-text("Start Over")').click();

    await s.upload([pdfUpload('b.pdf', await makePdf({ pages: 2, label: (n) => `B${n}` }))]);
    await waitForSettings(s.page);
    expect(await countInput(s.page).inputValue()).toBe('1');
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(files[0].filename).toBe('b_updated.pdf');
    expect(await pageTexts(files[0].bytes)).toEqual(['B1', 'B2', '']);
    await s.close();
  });

  it('corrupt PDF: a visible error instead of a spinner / fake success', async () => {
    const s = await ToolSession.open(browser, 'insert-blank');
    await s.upload([pdfUpload('broken.pdf', new TextEncoder().encode('%PDF-1.4\nthis is not really a pdf'))]);
    await waitForSettings(s.page);
    await s.run();
    const res = await s.waitForResult(30_000);
    expect(res.status).toBe('error');
    await s.close();
  });

  // ---------------------------------------------------------------- bugs

  it('BUG: clearing the count field and typing 5 must give 5 blank pages (field snaps back to "1", user ends up with 15)', async () => {
    const s = await ToolSession.open(browser, 'insert-blank');
    await s.upload([pdfUpload('in.pdf', await makePdf({ pages: 2 }))]);
    await waitForSettings(s.page);
    const input = countInput(s.page);
    await input.click();
    await s.page.keyboard.press('End');
    await s.page.keyboard.press('Backspace'); // user clears the "1"
    await s.page.keyboard.type('5');
    expect.soft(await input.inputValue()).toBe('5');
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    expect((await loadPdf(files[0].bytes)).getPageCount()).toBe(2 + 5);
    await s.close();
  });

  it('BUG: clearing the "after which page" field and typing 2 must insert after page 2 (it jumps to the last page)', async () => {
    const s = await ToolSession.open(browser, 'insert-blank');
    await s.upload([pdfUpload('in.pdf', await makePdf({ pages: 5 }))]);
    await waitForSettings(s.page);
    await positionButton(s.page, 'After Page...').click();
    const input = afterInput(s.page);
    await input.click();
    await s.page.keyboard.press('End');
    await s.page.keyboard.press('Backspace'); // clears the default "5"
    await s.page.keyboard.type('2');
    expect.soft(await input.inputValue()).toBe('2');
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(await pageTexts(files[0].bytes)).toEqual(['Page 1', 'Page 2', '', 'Page 3', 'Page 4', 'Page 5']);
    await s.close();
  });

  it('BUG: blank page inserted into a landscape (/Rotate 90) document must be landscape too', async () => {
    const s = await ToolSession.open(browser, 'insert-blank');
    await s.upload([pdfUpload('scan.pdf', await makePdf({ pages: 2, rotations: [90, 90] }))]);
    await waitForSettings(s.page);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    const blank = (await loadPdf(files[0].bytes)).getPage(2);
    const rot = blank.getRotation().angle % 180 !== 0;
    const visible = rot ? [blank.getHeight(), blank.getWidth()] : [blank.getWidth(), blank.getHeight()];
    expect(visible[0]).toBeGreaterThan(visible[1]); // landscape like its neighbours
    await s.close();
  });

  it('BUG: password-protected PDF must get a human-readable error (pdf-lib developer message is shown verbatim)', async () => {
    const s = await ToolSession.open(browser, 'insert-blank');
    await s.upload([pdfUpload('protected.pdf', await makeEncryptedLookingPdf())]);
    await waitForSettings(s.page);
    await s.run();
    const res = await s.waitForResult(30_000);
    expect(res.status).toBe('error');
    const message = res.status === 'error' ? res.message : '';
    expect(message).not.toMatch(/PDFDocument\.load|ignoreEncryption/);
    expect(message).toMatch(/password|protected|encrypted/i);
    await s.close();
  });
});
