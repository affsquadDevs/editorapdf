/**
 * Session helper for the "convert-b" group e2e tests (pdf-to-word/text/html/markdown).
 *
 * Wraps tests/helpers/browser.ts ToolSession, but
 *  - aborts third-party requests (ads / analytics) so `networkidle` is reached quickly even when the
 *    shared test server is busy,
 *  - serves the pdf.js worker (normally fetched from cdnjs at runtime) from node_modules so that the
 *    tests do not depend on external network reachability (pass `cdn: 'real'` or `'blocked'` to opt out),
 *  - retries the initial navigation.
 *
 * Not a test file.
 */
import path from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { BASE_URL, ToolSession, type UploadFile } from '../helpers/browser';

const WORKER = path.resolve(import.meta.dirname, '../../node_modules/pdfjs-dist/build/pdf.worker.min.js');

export interface OpenOptions {
  /** local (default): worker served from node_modules; real: untouched; blocked: cdn requests are aborted */
  cdn?: 'local' | 'real' | 'blocked';
  locale?: string;
}

export async function openTool(browser: Browser, toolId: string, opts: OpenOptions = {}): Promise<ToolSession> {
  const cdn = opts.cdn ?? 'local';
  const locale = opts.locale ?? 'en';
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1366, height: 900 } });
    const base = new URL(BASE_URL);
    await context.route(
      (url) => url.hostname !== base.hostname && !/cdnjs\.cloudflare\.com|unpkg\.com/.test(url.hostname),
      (route) => route.abort(),
    );
    if (cdn === 'local') {
      await context.route(/pdf\.worker(\.min)?\.js/, (route) => route.fulfill({ path: WORKER, contentType: 'application/javascript' }));
    } else if (cdn === 'blocked') {
      await context.route(/cdnjs\.cloudflare\.com|unpkg\.com/, (route) => route.abort());
    }
    const page = await context.newPage();
    // ToolSession's constructor is only `private` at the type level.
    const session: ToolSession = new (ToolSession as any)(context, page, toolId);
    page.on('console', (msg) => {
      if (msg.type() === 'error') session.consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => session.pageErrors.push(String(err)));
    page.on('download', (d) => (session as any).downloads.push(d));
    try {
      const res = await page.goto(`${BASE_URL}/${locale}/tools/${toolId}`, { waitUntil: 'load', timeout: 45_000 });
      if (!res || res.status() >= 400) throw new Error(`GET /${locale}/tools/${toolId} -> HTTP ${res?.status()}`);
      await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => undefined);
      await page.locator(`#tool-file-input-${toolId}`).waitFor({ state: 'attached', timeout: 20_000 });
      return session;
    } catch (err) {
      lastError = err;
      await context.close();
    }
  }
  throw lastError;
}

/** Upload and make sure React really registered the file (guards against uploading before hydration). */
export async function uploadFile(session: ToolSession, file: UploadFile): Promise<void> {
  for (let attempt = 0; attempt < 4; attempt++) {
    await session.upload([file]);
    try {
      await session.page.getByText(file.name, { exact: true }).first().waitFor({ state: 'visible', timeout: 5_000 });
      return;
    } catch {
      /* not hydrated yet - try again */
    }
  }
  throw new Error(`upload of ${file.name} was never reflected in the UI`);
}

export const pdfUpload = (name: string, bytes: Uint8Array): UploadFile => ({ name, mimeType: 'application/pdf', bytes });

/** upload -> run -> wait -> download; returns the single downloaded file. */
export async function convert(session: ToolSession, file: UploadFile) {
  await uploadFile(session, file);
  await session.run();
  const result = await session.waitForResult(90_000);
  if (result.status !== 'complete') throw new Error(`tool reported error: ${result.message}`);
  const files = await session.download();
  return files;
}

/** Real-world style PDF: printed by Chrome itself (embedded subset fonts, real leading, bold runs, Cyrillic). */
export async function chromePrintedPdf(browser: Browser, bodyHtml: string): Promise<Uint8Array> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.setContent(`<!doctype html><html><head><meta charset="utf-8"></head><body style="font-family: Arial, Helvetica, sans-serif; font-size: 12pt">${bodyHtml}</body></html>`);
  const pdf = await page.pdf({ format: 'A4', margin: { top: '20mm', bottom: '20mm', left: '20mm', right: '20mm' } });
  await context.close();
  return new Uint8Array(pdf);
}

export const REPORT_HTML = `
  <h1>Quarterly Report</h1>
  <p>This is the <b>first</b> paragraph of the report. It has enough words to wrap across more than one line when it is printed on an A4 page, so that we can see how line grouping behaves on ordinary body text.</p>
  <p>Привіт, світе! Це український текст.</p>
  <ul><li>First bullet</li><li>Second bullet</li></ul>
  <p>Closing sentence of page one.</p>
  <div style="page-break-before: always"><h2>Second page heading</h2><p>Second page body.</p></div>`;

/** Phrases of REPORT_HTML in reading order; each lives on its own visual line in the PDF. */
export const REPORT_PHRASES = [
  'Quarterly Report',
  'paragraph of the report',
  'printed on an A4 page',
  'Привіт, світе! Це український текст.',
  'First bullet',
  'Second bullet',
  'Closing sentence of page one.',
  'Second page heading',
  'Second page body.',
];

/** Load produced HTML in a sandboxed page and report what a browser makes of it. */
export async function inspectHtml(browser: Browser, html: string): Promise<{ text: string; scripts: number; imgs: number; dialogs: string[]; handlers: number }> {
  const context = await browser.newContext({ javaScriptEnabled: true });
  const page: Page = await context.newPage();
  const dialogs: string[] = [];
  page.on('dialog', (d) => {
    dialogs.push(d.message());
    d.dismiss().catch(() => undefined);
  });
  await page.setContent(html, { waitUntil: 'load' });
  await page.waitForTimeout(300);
  const out = await page.evaluate(() => ({
    text: document.body.innerText,
    scripts: document.querySelectorAll('script').length,
    imgs: document.querySelectorAll('img').length,
    handlers: Array.from(document.querySelectorAll('*')).filter((el) => Array.from(el.attributes).some((a) => a.name.startsWith('on'))).length,
  }));
  await context.close();
  return { ...out, dialogs };
}
