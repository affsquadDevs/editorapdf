import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser } from 'playwright-core';
import { launchBrowser } from '../helpers/browser';
import { makePdf, makePng, loadPdf, pageTexts, A4, LETTER } from '../helpers/fixtures';
import { makeEncryptedPdf, makeInternalLinkPdf, forensic, hexOf, CORRUPT_PDF } from '../unit/organize-a.helpers';
import { openSession, appErrors, pdfUpload, waitForPageGrid, clickPages, selectedPages, isRunEnabled, startOver } from './organize-a.helpers';

let browser: Browser;
beforeAll(async () => { browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); });

async function openWith(bytes: Uint8Array, pages: number, name = 'contract.pdf') {
  const s = await openSession(browser, 'delete-pages');
  await s.upload([pdfUpload(name, bytes)]);
  await waitForPageGrid(s.page, pages);
  return s;
}

describe('delete-pages tool page', () => {
  it('deletes the clicked pages and downloads <name>_updated.pdf', async () => {
    const s = await openWith(await makePdf({ pages: 5, label: (n) => `P${n}` }), 5);
    await clickPages(s.page, [2, 4]);
    expect(await selectedPages(s.page)).toEqual([2, 4]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(files.map((f) => f.filename)).toEqual(['contract_updated.pdf']);
    expect(await pageTexts(files[0].bytes)).toEqual(['P1', 'P3', 'P5']);
    expect(appErrors(s)).toEqual([]);
    await s.close();
  });

  it('keeps sizes and rotation of the remaining pages', async () => {
    const src = await makePdf({ pages: 3, sizes: [A4, LETTER, [300, 400]], rotations: [0, 90, 270] });
    const s = await openWith(src, 3);
    await clickPages(s.page, [1]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const [file] = await s.download();
    const doc = await loadPdf(file.bytes);
    expect(doc.getPages().map((p) => p.getRotation().angle)).toEqual([90, 270]);
    expect(doc.getPages().map((p) => [Math.round(p.getWidth()), Math.round(p.getHeight())])).toEqual([[612, 792], [300, 400]]);
    await s.close();
  });

  it('toggling a page off again disables the button; Select All + run reports "cannot delete all"; recovering afterwards works', async () => {
    const s = await openWith(await makePdf({ pages: 3, label: (n) => `P${n}` }), 3);
    expect(await isRunEnabled(s)).toBe(false);
    await clickPages(s.page, [2]);
    expect(await isRunEnabled(s)).toBe(true);
    await clickPages(s.page, [2]);
    expect(await isRunEnabled(s)).toBe(false);

    await s.page.getByRole('button', { name: /^select all$/i }).click();
    expect(await selectedPages(s.page)).toEqual([1, 2, 3]);
    await s.run();
    const res = await s.waitForResult();
    expect(res.status).toBe('error');
    expect((res as { message: string }).message).toMatch(/cannot delete all 3 pages/i);

    // un-select page 1 and try again: the earlier error must not stick
    await clickPages(s.page, [1]);
    await s.run();
    await s.page.locator('div[class*="border-success-500"] h3').first().waitFor({ state: 'visible', timeout: 30_000 });
    const [file] = await s.download();
    expect(await pageTexts(file.bytes)).toEqual(['P1']);
    await s.close();
  });

  it('Start Over forgets the previous selection and result', async () => {
    const s = await openWith(await makePdf({ pages: 4, label: (n) => `A${n}` }), 4, 'first.pdf');
    await clickPages(s.page, [4]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    await startOver(s.page);
    await s.upload([pdfUpload('second.pdf', await makePdf({ pages: 4, label: (n) => `B${n}` }))]);
    await waitForPageGrid(s.page, 4);
    expect(await selectedPages(s.page)).toEqual([]);
    await clickPages(s.page, [1]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const [file] = await s.download();
    expect(file.filename).toBe('second_updated.pdf');
    expect(await pageTexts(file.bytes)).toEqual(['B2', 'B3', 'B4']);
    await s.close();
  });

  it('removing the file clears the selection', async () => {
    const s = await openWith(await makePdf({ pages: 4 }), 4);
    await clickPages(s.page, [3]);
    await s.page.locator('button[title="Remove file"]').click({ force: true });
    await s.upload([pdfUpload('again.pdf', await makePdf({ pages: 4 }))]);
    await waitForPageGrid(s.page, 4);
    expect(await selectedPages(s.page)).toEqual([]);
    await s.close();
  });

  it('replacing the uploaded file starts the new document with an empty selection (pages 8-10 of the old file do not become "page 3")', async () => {
    const s = await openWith(await makePdf({ pages: 10 }), 10, 'long.pdf');
    await clickPages(s.page, [8, 9, 10]);
    await s.upload([pdfUpload('short.pdf', await makePdf({ pages: 3 }))]);
    await waitForPageGrid(s.page, 3);
    await s.page.waitForTimeout(500);
    expect(await selectedPages(s.page)).toEqual([]);
    expect(await isRunEnabled(s)).toBe(false);
    await s.close();
  });

  it('privacy: the page deleted through the UI is not recoverable from the downloaded file although another page links to it', async () => {
    const s = await openWith(await makeInternalLinkPdf('dest'), 3, 'linked.pdf');
    await clickPages(s.page, [3]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const [file] = await s.download();
    expect(await pageTexts(file.bytes)).toEqual(['Contents', 'Public2']);
    const f = await forensic(file.bytes);
    expect(f.streamText).not.toContain(hexOf('SECRETPAGE'));
    expect(f.pageObjects).toBe(2);
    await s.close();
  });

  it('a password-protected PDF shows a friendly error right after upload', async () => {
    const s = await openSession(browser, 'delete-pages');
    await s.upload([pdfUpload('locked.pdf', await makeEncryptedPdf())]);
    await s.page.waitForTimeout(1500);
    // observed today: the only hint on screen is "Upload a PDF file to select pages" - although a file IS uploaded
    expect((await s.errorText()) ?? '').toMatch(/password|protected|encrypted/i);
    await s.close();
  });

  it('a corrupt / zero-byte file shows an error right after upload', async () => {
    const s = await openSession(browser, 'delete-pages');
    await s.upload([pdfUpload('broken.pdf', CORRUPT_PDF)]);
    await s.page.waitForTimeout(1500);
    expect(await s.errorText()).not.toBeNull();
    await s.upload([pdfUpload('empty.pdf', new Uint8Array(0))]);
    await s.page.waitForTimeout(1500);
    expect(await s.errorText()).not.toBeNull();
    await s.close();
  });

  it('a non-PDF file (e.g. an image dropped on the zone) shows an error', async () => {
    const s = await openSession(browser, 'delete-pages');
    await s.upload([{ name: 'photo.png', mimeType: 'image/png', bytes: await makePng() }]);
    await s.page.waitForTimeout(1500);
    expect(await s.page.locator('div.group p.truncate').allTextContents()).toEqual(['photo.png']); // accepted into the list
    expect(await s.errorText()).not.toBeNull();
    await s.close();
  });

  it('after a valid file, uploading a broken one hides the page grid of the OLD file', async () => {
    const s = await openWith(await makePdf({ pages: 7 }), 7, 'good.pdf');
    await s.upload([pdfUpload('broken.pdf', CORRUPT_PDF)]);
    await s.page.waitForTimeout(1500);
    // the file list now shows broken.pdf - a 7-page grid for it is a lie
    expect(await s.page.locator('div.group p.truncate').allTextContents()).toEqual(['broken.pdf']);
    expect(await s.page.locator('div.grid.grid-cols-5 > button').count()).toBe(0);
    await s.close();
  });
});
