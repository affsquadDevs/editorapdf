import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser } from 'playwright-core';
import { PDFDocument, PDFName, PDFDict } from 'pdf-lib';
import { launchBrowser, ToolSession } from '../helpers/browser';
import { makePdf, makeOutlinePdf, loadPdf, pageTexts, A4, LETTER } from '../helpers/fixtures';

let browser: Browser;
beforeAll(async () => { browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); });

const pdfUpload = (name: string, bytes: Uint8Array) => ({ name, mimeType: 'application/pdf', bytes });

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

describe('reverse-order tool page', () => {
  it('happy path: pages come back in reverse, with their own size and rotation', async () => {
    const s = await ToolSession.open(browser, 'reverse-order');
    await s.upload([
      pdfUpload('scan.pdf', await makePdf({ pages: 4, sizes: [A4, LETTER, A4, [300, 500]], rotations: [0, 90, 0, 270] })),
    ]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(files).toHaveLength(1);
    expect(files[0].filename).toBe('scan_reversed.pdf');
    expect(await pageTexts(files[0].bytes)).toEqual(['Page 4', 'Page 3', 'Page 2', 'Page 1']);
    const pages = (await loadPdf(files[0].bytes)).getPages();
    expect(pages.map((p) => [p.getWidth(), p.getHeight()])).toEqual([[300, 500], A4, LETTER, A4]);
    expect(pages.map((p) => p.getRotation().angle)).toEqual([270, 0, 90, 0]);
    expect(s.pageErrors).toEqual([]);
    await s.close();
  });

  it('single-page PDF still succeeds', async () => {
    const s = await ToolSession.open(browser, 'reverse-order');
    await s.upload([pdfUpload('one.pdf', await makePdf({ pages: 1 }))]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(await pageTexts(files[0].bytes)).toEqual(['Page 1']);
    await s.close();
  });

  it('Start Over, then a second file: result belongs to the second file', async () => {
    const s = await ToolSession.open(browser, 'reverse-order');
    await s.upload([pdfUpload('a.pdf', await makePdf({ pages: 2, label: (n) => `A${n}` }))]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    await s.page.locator('button:has-text("Start Over")').click();
    await s.upload([pdfUpload('b.pdf', await makePdf({ pages: 3, label: (n) => `B${n}` }))]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(files[0].filename).toBe('b_reversed.pdf');
    expect(await pageTexts(files[0].bytes)).toEqual(['B3', 'B2', 'B1']);
    await s.close();
  });

  it('corrupt / zero-byte PDF: visible error, no fake success', async () => {
    const s = await ToolSession.open(browser, 'reverse-order');
    await s.upload([pdfUpload('broken.pdf', new TextEncoder().encode('%PDF-1.4\nthis is not really a pdf'))]);
    await s.run();
    expect((await s.waitForResult(30_000)).status).toBe('error');
    await s.close();

    const z = await ToolSession.open(browser, 'reverse-order');
    await z.upload([pdfUpload('empty.pdf', new Uint8Array(0))]);
    await z.run();
    expect((await z.waitForResult(30_000)).status).toBe('error');
    await z.close();
  });

  it('non-Latin file name + upper-case extension + non-English locale', async () => {
    const s = await ToolSession.open(browser, 'reverse-order', 'uk');
    await s.upload([pdfUpload('Звіт 2024.PDF', await makePdf({ pages: 2 }))]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(files[0].filename).toBe('Звіт 2024_reversed.pdf');
    expect(await pageTexts(files[0].bytes)).toEqual(['Page 2', 'Page 1']);
    expect(s.pageErrors).toEqual([]);
    await s.close();
  });

  // ---------------------------------------------------------------- bugs

  it('BUG: bookmarks and document metadata must survive the flip', async () => {
    const s = await ToolSession.open(browser, 'reverse-order');
    const src = await makeOutlinePdf(
      [
        { title: 'Chapter 1', pageIndex: 0 },
        { title: 'Chapter 3', pageIndex: 2 },
      ],
      { pages: 3, title: 'Quarterly Report', author: 'Jane Doe' },
    );
    await s.upload([pdfUpload('book.pdf', src)]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const out = await loadPdf((await s.download())[0].bytes);
    await s.close();
    expect.soft(outlineTitles(out)).toEqual(['Chapter 1', 'Chapter 3']);
    expect.soft(out.getTitle()).toBe('Quarterly Report');
    expect.soft(out.getAuthor()).toBe('Jane Doe');
  });

  it('BUG: step 2 promises "Preview the new page order" - some preview of the pages / new order must be shown after upload', async () => {
    const s = await ToolSession.open(browser, 'reverse-order');
    await s.upload([pdfUpload('in.pdf', await makePdf({ pages: 3 }))]);
    await s.actionButton().waitFor({ state: 'visible', timeout: 15_000 });
    await s.page.waitForTimeout(3000);
    const thumbs = await s.page.locator('img[src^="data:image"]').count();
    const orderStrip = await s.page.locator('text=/3\\s*(→|->|,)\\s*2\\s*(→|->|,)\\s*1/').count();
    expect(thumbs + orderStrip).toBeGreaterThan(0);
    await s.close();
  });
});
