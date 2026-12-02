import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser } from 'playwright-core';
import { launchBrowser, ToolSession } from '../helpers/browser';
import { makePdf, loadPdf } from '../helpers/fixtures';

let browser: Browser;
beforeAll(async () => { browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); });

describe('merge tool page', () => {
  it('merges two uploaded PDFs and downloads the result', async () => {
    const s = await ToolSession.open(browser, 'merge');
    await s.upload([
      { name: 'a.pdf', mimeType: 'application/pdf', bytes: await makePdf({ pages: 2 }) },
      { name: 'b.pdf', mimeType: 'application/pdf', bytes: await makePdf({ pages: 3 }) },
    ]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(files).toHaveLength(1);
    expect((await loadPdf(files[0].bytes)).getPageCount()).toBe(5);
    expect(s.pageErrors).toEqual([]);
    await s.close();
  });
});
