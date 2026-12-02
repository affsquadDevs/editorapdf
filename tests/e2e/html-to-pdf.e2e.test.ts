/**
 * html-to-pdf — browser tests against the real ToolView (see convert-d.harness.ts for how the page
 * is reached while /en/tools/html-to-pdf is still a 404).
 * "BUG" tests encode expected behaviour and fail today.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser } from 'playwright-core';
import { launchBrowser } from '../helpers/browser';
import { loadPdf, pageTexts } from '../helpers/fixtures';
import { openTool, realErrors, pageItems, outcome } from './convert-d.harness';

let browser: Browser;
beforeAll(async () => { browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); });

const enc = (s: string) => new TextEncoder().encode(s);
const html = (name: string, body: string) => ({ name, mimeType: 'text/html', bytes: enc(body) });

const longHtml = (paragraphs: number) =>
  `<html><body>${Array.from({ length: paragraphs }, (_, i) =>
    `<p>Paragraph ${i + 1} lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore marker${i + 1}end.</p>`,
  ).join('\n')}</body></html>`;

describe('html-to-pdf tool page', () => {
  it('happy path: upload .html -> Convert -> download <name>.pdf containing the text', async () => {
    const { session: s } = await openTool(browser, 'html-to-pdf');
    await s.upload([html('invoice.html', '<html><body><h1>Invoice 42</h1><p>Total due: 100 EUR</p></body></html>')]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(files).toHaveLength(1);
    expect(files[0].filename).toBe('invoice.pdf');
    const doc = await loadPdf(files[0].bytes);
    expect(doc.getPageCount()).toBe(1);
    const text = (await pageTexts(files[0].bytes)).join(' ');
    expect(text).toContain('Invoice 42');
    expect(text).toContain('Total due: 100 EUR');
    expect(realErrors(s)).toEqual([]);
    await s.close();
  });

  it('.htm extension keeps a clean output name and Start Over + second run uses the new file (no stale result)', async () => {
    const { session: s } = await openTool(browser, 'html-to-pdf');
    await s.upload([html('first.htm', '<p>FIRST-DOCUMENT</p>')]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const a = await s.download();
    expect(a[0].filename).toBe('first.pdf');
    await s.page.getByRole('button', { name: /start over/i }).click();
    await s.upload([html('second.html', '<p>SECOND-DOCUMENT</p>')]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const b = (await s.download()).slice(-1)[0];
    expect(b.filename).toBe('second.pdf');
    const text = (await pageTexts(b.bytes)).join(' ');
    expect(text).toContain('SECOND-DOCUMENT');
    expect(text).not.toContain('FIRST-DOCUMENT');
    await s.close();
  });

  it('BUG: a Ukrainian HTML page must convert; today the user only gets the error «WinAnsi cannot encode "П"»', async () => {
    const { session: s } = await openTool(browser, 'html-to-pdf');
    await s.upload([html('uk.html', '<html><head><meta charset="utf-8"></head><body><p>Привіт, світе!</p></body></html>')]);
    await s.run();
    const result = await s.waitForResult();
    await s.close();
    expect(outcome(result)).toBe('complete');
  });

  it('BUG: a long page must flow onto pages 2..n; today pages 2..n are blank and everything is overprinted on page 1', async () => {
    const { session: s } = await openTool(browser, 'html-to-pdf');
    await s.upload([html('long.html', longHtml(120))]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const [file] = await s.download();
    await s.close();
    const items = await pageItems(file.bytes);
    expect(items.length).toBeGreaterThan(1);
    const blank = items.map((p, i) => (p.length === 0 ? i + 1 : 0)).filter(Boolean);
    expect(blank, `blank pages: ${blank.join(',')} of ${items.length}`).toEqual([]);
    expect(items[items.length - 1].some((it) => it.str.includes('marker120end'))).toBe(true);
  });

  it('BUG: HTML entities and block structure must survive (&amp; -> &, each <p>/<h1> on its own line)', async () => {
    const { session: s } = await openTool(browser, 'html-to-pdf');
    await s.upload([html('entities.html', '<h1>Fish &amp; Chips</h1><p>First para</p><p>Second para</p>')]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const [file] = await s.download();
    await s.close();
    const items = (await pageItems(file.bytes))[0];
    const text = items.map((i) => i.str).join(' ');
    expect(text).toContain('Fish & Chips');
    const ys = ['Fish', 'First para', 'Second para'].map((n) => Math.round(items.find((i) => i.str.includes(n))?.y ?? -1));
    expect(new Set(ys).size).toBe(3);
  });

  it('BUG: the page promises "enter URL" and "Configure page size and margins" but offers neither control', async () => {
    const { session: s } = await openTool(browser, 'html-to-pdf');
    const stepsBefore = (await s.page.locator('ol').first().innerText()).replace(/\s+/g, ' ');
    const urlInputs = await s.page.locator('input[type="url"], input[placeholder*="http" i], input[name*="url" i]').count();
    await s.upload([html('a.html', '<p>x</p>')]);
    await s.actionButton().waitFor({ state: 'visible' });
    const settingsControls = await s.page.locator('select, input[type="number"], input[type="radio"], input[type="range"]').count();
    await s.close();
    const promisesUrl = /url/i.test(stepsBefore);
    const promisesSettings = /page size|margin/i.test(stepsBefore);
    expect(promisesUrl && urlInputs === 0, `steps: "${stepsBefore}" / url inputs on page: ${urlInputs}`).toBe(false);
    expect(promisesSettings && settingsControls === 0, `steps: "${stepsBefore}" / setting controls after upload: ${settingsControls}`).toBe(false);
  });

  it('BUG (low): the error card of the previous file must disappear when a new file is chosen', async () => {
    const { session: s } = await openTool(browser, 'html-to-pdf');
    await s.upload([html('bad.html', '<p>\u2192 arrow only</p>')]);
    await s.run();
    expect((await s.waitForResult()).status).toBe('error');
    await s.upload([html('good.html', '<p>fine</p>')]);
    await s.page.waitForTimeout(800);
    const stale = await s.errorText();
    await s.close();
    expect(stale, 'error of bad.html is still shown next to good.html').toBeNull();
  });

  it('BUG: a page with only an image converts to an empty PDF and is still reported as "Done!"', async () => {
    const { session: s } = await openTool(browser, 'html-to-pdf');
    await s.upload([html('img.html', '<html><body><img alt="" src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="></body></html>')]);
    await s.run();
    const result = await s.waitForResult();
    let emptyPdf = false;
    if (result.status === 'complete') {
      const [file] = await s.download();
      const raw = Buffer.from(file.bytes).toString('latin1');
      emptyPdf = (await pageItems(file.bytes)).flat().length === 0 && !/\/Subtype\s*\/Image/.test(raw);
    }
    await s.close();
    expect(result.status === 'complete' && emptyPdf, 'success reported for a completely empty PDF').toBe(false);
  });
});
