/**
 * Full-page editor (/en/edit): routing, upload, thumbnails, page operations, export basics.
 * Tests whose name starts with "BUG:" encode the expected behaviour and FAIL on the current code.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser } from 'playwright-core';
import { launchBrowser, BASE_URL } from '../helpers/browser';
import { makePdf, loadPdf, pageTexts, A4, LETTER } from '../helpers/fixtures';
import { makeOwnerEncryptedPdf } from '../unit/edit-helpers';
import { EditorSession } from './edit-session';

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
});
afterAll(async () => {
  await browser?.close();
});

describe('editor - routing', () => {
  it('/edit redirects to /en/edit which serves the editor upload screen (noindex, HTTP 200)', async () => {
    const s = await EditorSession.open(browser, { path: '/edit' });
    expect(new URL(s.page.url()).pathname).toBe('/en/edit');
    await expect(s.page.locator('#file-input').count()).resolves.toBe(1);
    const robots = await s.page.locator('meta[name="robots"]').getAttribute('content');
    expect(robots).toContain('noindex');
    await s.close();
  });

  it('the editor is reachable from the home page header', async () => {
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
    const page = await ctx.newPage();
    await page.goto(`${BASE_URL}/en`, { waitUntil: 'domcontentloaded' });
    const link = page.locator('header a[href="/en/edit"]').first();
    expect(await link.count()).toBeGreaterThan(0);
    await ctx.close();
  });
});

describe('editor - upload', () => {
  it('loads a PDF: thumbnails, page counter, file info; untouched export keeps every page and is named *_edited.pdf', async () => {
    const s = await EditorSession.open(browser);
    await s.load(await makePdf({ pages: 3 }), 'report.pdf');
    await expect(s.thumbnails().count()).resolves.toBe(3);
    await s.page.waitForFunction(() => document.querySelectorAll('.thumbnail-item img').length === 3, null, { timeout: 20_000 });
    expect(await s.page.locator('text=report.pdf').first().isVisible()).toBe(true);

    const r = await s.export();
    expect(r.status).toBe('downloaded');
    if (r.status === 'downloaded') {
      expect(r.filename).toBe('report_edited.pdf');
      expect(await pageTexts(r.bytes)).toEqual(['Page 1', 'Page 2', 'Page 3']);
    }
    expect(s.pageErrors).toEqual([]);
    await s.close();
  });

  it('rejects a non-PDF, a corrupt PDF and a zero-byte PDF with a visible message, then still accepts a good file', async () => {
    const s = await EditorSession.open(browser);
    await s.upload(new TextEncoder().encode('hello'), 'notes.txt', 'text/plain');
    await s.uploadError().waitFor({ state: 'visible', timeout: 10_000 });
    expect(await s.uploadError().textContent()).toMatch(/PDF file/i);

    await s.upload(new TextEncoder().encode('%PDF-1.7 garbage garbage'), 'broken.pdf');
    await s.page.waitForFunction(() => /corrupted|Failed to load/i.test(document.querySelector('p.text-error-300')?.textContent ?? ''), null, { timeout: 20_000 });

    await s.upload(new Uint8Array(0), 'empty.pdf');
    await s.page.waitForFunction(() => /corrupted|Failed to load/i.test(document.querySelector('p.text-error-300')?.textContent ?? ''), null, { timeout: 20_000 });

    await s.load(await makePdf({ pages: 1 }));
    await expect(s.thumbnails().count()).resolves.toBe(1);
    expect(s.pageErrors).toEqual([]);
    await s.close();
  });

  it('rejects a file over the advertised 25MB limit with a clear message', async () => {
    const s = await EditorSession.open(browser);
    const big = new Uint8Array(26 * 1024 * 1024);
    big.set(new TextEncoder().encode('%PDF-1.7\n'));
    await s.upload(big, 'big.pdf');
    await s.uploadError().waitFor({ state: 'visible', timeout: 20_000 });
    expect(await s.uploadError().textContent()).toMatch(/25MB/);
    await s.close();
  });

  it('BUG: a permission-protected PDF (owner password only - opens everywhere without a password) is either exportable or refused at upload; today the user edits it and only then gets "Export failed"', async () => {
    const s = await EditorSession.open(browser);
    await s.upload(makeOwnerEncryptedPdf(), 'statement.pdf');
    const outcome = await Promise.race([
      s.canvas().waitFor({ state: 'visible', timeout: 30_000 }).then(() => 'opened' as const),
      s.uploadError().waitFor({ state: 'visible', timeout: 30_000 }).then(() => 'refused' as const),
    ]);
    if (outcome === 'refused') {
      expect(await s.uploadError().textContent()).toMatch(/protect|encrypt|password/i);
    } else {
      await s.settle();
      await s.addText(0.3, 0.3, 'note');
      const r = await s.export();
      expect(r.status === 'failed' ? `failed: ${r.message} | ${s.consoleErrors.join(' | ').slice(0, 200)}` : r.status).toBe('downloaded');
    }
    await s.close();
  });

  it('BUG: an upper-case ".PDF" extension still gets the _edited suffix (String.replace(".pdf") is case-sensitive)', async () => {
    const s = await EditorSession.open(browser);
    await s.load(await makePdf({ pages: 1 }), 'SCAN.PDF');
    const r = await s.export();
    expect(r.status).toBe('downloaded');
    if (r.status === 'downloaded') expect(r.filename.toLowerCase()).toBe('scan_edited.pdf');
    await s.close();
  });
});

describe('editor - page operations', () => {
  it('rotate + delete are applied to the export', async () => {
    const s = await EditorSession.open(browser);
    await s.load(await makePdf({ pages: 3 }));
    await s.thumbnails().nth(1).click();
    await s.settle();
    await s.rotatePage();
    const c = await s.canvasBox();
    expect(c.width).toBeGreaterThan(c.height); // viewer shows it landscape now
    await s.thumbnails().nth(0).click();
    await s.settle();
    await s.deleteCurrentPage();
    await expect(s.thumbnails().count()).resolves.toBe(2);

    const bytes = await s.exportBytes();
    expect(await pageTexts(bytes)).toEqual(['Page 2', 'Page 3']);
    const doc = await loadPdf(bytes);
    expect(doc.getPages().map((p) => p.getRotation().angle)).toEqual([90, 0]);
    await s.close();
  });

  it('the last remaining page cannot be deleted', async () => {
    const s = await EditorSession.open(browser);
    await s.load(await makePdf({ pages: 1 }));
    expect(await s.page.locator('button[title="Delete page"]').isDisabled()).toBe(true);
    await s.close();
  });

  it('drag & drop in the thumbnail strip reorders the export', async () => {
    const s = await EditorSession.open(browser, { viewport: { width: 1366, height: 2000 } });
    await s.load(await makePdf({ pages: 3 }));
    await s.dragThumbnail(2, 0);
    const bytes = await s.exportBytes();
    expect(await pageTexts(bytes)).toEqual(['Page 3', 'Page 1', 'Page 2']);
    await s.close();
  });

  it('BUG: reordering after a page was deleted moves the page the user dragged (indices of the visible list are applied to the full list)', async () => {
    const s = await EditorSession.open(browser, { viewport: { width: 1366, height: 2000 } });
    await s.load(await makePdf({ pages: 4 }));
    // delete page 1 -> visible: 2,3,4
    await s.deleteCurrentPage();
    await expect(s.thumbnails().count()).resolves.toBe(3);
    // drag the LAST visible thumbnail (Page 4) to the top -> expected 4,2,3
    await s.dragThumbnail(2, 0);
    const bytes = await s.exportBytes();
    expect(await pageTexts(bytes)).toEqual(['Page 4', 'Page 2', 'Page 3']);
    await s.close();
  });

  it('pagination: next / previous / jump, mixed page sizes re-size the overlay layer', async () => {
    const s = await EditorSession.open(browser);
    await s.load(await makePdf({ pages: 3, sizes: [A4, [LETTER[1], LETTER[0]], A4] }));
    await s.page.locator('button[title="Next page"]').click();
    await s.settle();
    const c = await s.canvasBox();
    const l = await s.layerBox();
    expect(Math.round(c.width)).toBe(792);
    expect(Math.abs(l.width - c.width)).toBeLessThan(2);
    expect(Math.abs(l.height - c.height)).toBeLessThan(2);
    await s.page.locator('button[title="Previous page"]').click();
    await s.settle();
    expect(Math.round((await s.canvasBox()).width)).toBe(595);
    await s.close();
  });

  it('BUG: the "← → to navigate" hint shown above the page works (arrow keys are swallowed by a "to be implemented" handler)', async () => {
    const s = await EditorSession.open(browser);
    await s.load(await makePdf({ pages: 3 }));
    expect(await s.page.locator('text=to navigate').isVisible()).toBe(true);
    await s.blur();
    await s.page.keyboard.press('ArrowRight');
    await s.page.waitForTimeout(500);
    const current = await s.page.locator('select').first().evaluate((el) => (el as HTMLSelectElement).selectedOptions[0]?.textContent);
    expect(current?.trim()).toBe('2');
    await s.close();
  });

  it('Close PDF asks for confirmation and leaves the editor', async () => {
    const s = await EditorSession.open(browser);
    await s.load(await makePdf({ pages: 1 }));
    await s.page.locator('button', { hasText: 'Close PDF' }).first().click();
    await s.page.locator('button', { hasText: 'Keep Editing' }).click();
    await expect(s.thumbnails().count()).resolves.toBe(1);
    await s.page.locator('button', { hasText: 'Close PDF' }).first().click();
    await Promise.all([s.page.waitForURL(/\/en\/?$/, { timeout: 20_000 }), s.page.locator('button', { hasText: 'Close Document' }).click()]);
    await s.close();
  });
});
