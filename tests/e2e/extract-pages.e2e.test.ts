import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser } from 'playwright-core';
import { launchBrowser } from '../helpers/browser';
import { makePdf, makeAnnotatedPdf, loadPdf, pageTexts, A4, LETTER } from '../helpers/fixtures';
import { PDFName, PDFArray } from 'pdf-lib';
import { makeEncryptedPdf, makeInternalLinkPdf, forensic, hexOf } from '../unit/organize-a.helpers';
import { openSession, appErrors, pdfUpload, waitForPageGrid, clickPages, selectedPages, isRunEnabled, startOver } from './organize-a.helpers';

let browser: Browser;
beforeAll(async () => { browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); });

async function openWith(bytes: Uint8Array, pages: number, name = 'handbook.pdf') {
  const s = await openSession(browser, 'extract-pages');
  await s.upload([pdfUpload(name, bytes)]);
  await waitForPageGrid(s.page, pages);
  return s;
}

describe('extract-pages tool page', () => {
  it('extracts the clicked pages into <name>_extracted.pdf', async () => {
    const s = await openWith(await makePdf({ pages: 6, label: (n) => `P${n}` }), 6);
    await clickPages(s.page, [5, 1, 3]); // click order must not matter: result is in document order
    expect(await selectedPages(s.page)).toEqual([1, 3, 5]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(files.map((f) => f.filename)).toEqual(['handbook_extracted.pdf']);
    expect(await pageTexts(files[0].bytes)).toEqual(['P1', 'P3', 'P5']);
    expect(appErrors(s)).toEqual([]);
    await s.close();
  });

  it('handles upper-case extensions and dots in the file name', async () => {
    const s = await openWith(await makePdf({ pages: 2, label: (n) => `P${n}` }), 2, 'Report v1.2.PDF');
    await clickPages(s.page, [2]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const [file] = await s.download();
    expect(file.filename).toBe('Report v1.2_extracted.pdf');
    expect(await pageTexts(file.bytes)).toEqual(['P2']);
    await s.close();
  });

  it('Select All extracts a full copy; Clear disables the button', async () => {
    const s = await openWith(await makePdf({ pages: 4, label: (n) => `P${n}` }), 4);
    await s.page.getByRole('button', { name: /^select all$/i }).click();
    expect(await selectedPages(s.page)).toEqual([1, 2, 3, 4]);
    await s.page.getByRole('button', { name: /^clear/i }).click();
    expect(await selectedPages(s.page)).toEqual([]);
    expect(await isRunEnabled(s)).toBe(false);
    await s.page.getByRole('button', { name: /^select all$/i }).click();
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const [file] = await s.download();
    expect(await pageTexts(file.bytes)).toEqual(['P1', 'P2', 'P3', 'P4']);
    await s.close();
  });

  it('works on a 150-page document (last page)', async () => {
    const s = await openWith(await makePdf({ pages: 150, label: (n) => `P${n}` }), 150);
    await clickPages(s.page, [150, 77]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const [file] = await s.download();
    expect(await pageTexts(file.bytes)).toEqual(['P77', 'P150']);
    await s.close();
  });

  it('keeps rotation, page size and annotations of the extracted pages', async () => {
    const src = await makePdf({ pages: 3, sizes: [A4, LETTER, [300, 400]], rotations: [0, 90, 270] });
    const s = await openWith(src, 3);
    await clickPages(s.page, [2, 3]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const [file] = await s.download();
    const doc = await loadPdf(file.bytes);
    expect(doc.getPages().map((p) => p.getRotation().angle)).toEqual([90, 270]);
    expect(doc.getPages().map((p) => [Math.round(p.getWidth()), Math.round(p.getHeight())])).toEqual([[612, 792], [300, 400]]);
    await s.close();

    const s2 = await openWith(await makeAnnotatedPdf(), 2, 'annotated.pdf');
    await clickPages(s2.page, [1]);
    await s2.run();
    expect(await s2.waitForResult()).toEqual({ status: 'complete' });
    const [f2] = await s2.download();
    expect((await loadPdf(f2.bytes)).getPage(0).node.lookup(PDFName.of('Annots'), PDFArray).size()).toBe(3);
    await s2.close();
  });

  it('Start Over forgets the previous selection and result', async () => {
    const s = await openWith(await makePdf({ pages: 3, label: (n) => `A${n}` }), 3, 'first.pdf');
    await clickPages(s.page, [3]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    await startOver(s.page);
    await s.upload([pdfUpload('second.pdf', await makePdf({ pages: 3, label: (n) => `B${n}` }))]);
    await waitForPageGrid(s.page, 3);
    expect(await selectedPages(s.page)).toEqual([]);
    await clickPages(s.page, [1]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const [file] = await s.download();
    expect(file.filename).toBe('second_extracted.pdf');
    expect(await pageTexts(file.bytes)).toEqual(['B1']);
    await s.close();
  });

  it('replacing the uploaded file starts the new document with an empty selection', async () => {
    const s = await openWith(await makePdf({ pages: 10 }), 10, 'long.pdf');
    await clickPages(s.page, [8, 9, 10]);
    await s.upload([pdfUpload('short.pdf', await makePdf({ pages: 3 }))]);
    await waitForPageGrid(s.page, 3);
    await s.page.waitForTimeout(500);
    expect(await selectedPages(s.page)).toEqual([]);
    await s.close();
  });

  it('privacy: extracting only the "Contents" page does not ship the content of the page it links to', async () => {
    const s = await openWith(await makeInternalLinkPdf('goto'), 3, 'linked.pdf');
    await clickPages(s.page, [1]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const [file] = await s.download();
    expect(await pageTexts(file.bytes)).toEqual(['Contents']);
    const f = await forensic(file.bytes);
    expect(f.streamText).not.toContain(hexOf('SECRETPAGE'));
    expect(f.pageObjects).toBe(1);
    await s.close();
  });

  it('a password-protected PDF shows a friendly error right after upload', async () => {
    const s = await openSession(browser, 'extract-pages');
    await s.upload([pdfUpload('locked.pdf', await makeEncryptedPdf())]);
    await s.page.waitForTimeout(1500);
    // observed today: the only hint on screen is "Upload a PDF file to select pages" - although a file IS uploaded
    expect((await s.errorText()) ?? '').toMatch(/password|protected|encrypted/i);
    await s.close();
  });
});
