/**
 * Browser helpers for the enhance-b audit (add-watermark, page-numbers).
 * Not a test file (no .test.ts suffix) - imported by the two e2e suites of this group.
 */
import { chromium, type Browser } from 'playwright-core';
import { PDFDocument, PDFHexString } from 'pdf-lib';
import path from 'node:path';
import { ToolSession as ToolSessionClass, type ToolSession, type UploadFile } from '../helpers/browser';

/**
 * The tool pages pull GTM / AdSense / Trustpilot, which keeps the network busy for 10-30s and makes
 * ToolSession.open()'s `networkidle` wait time out. Resolve every host except localhost and the
 * pdf.js worker CDN to NOTFOUND so the page settles in ~1s (and the tests never ping analytics).
 */
export async function launchQuietBrowser(): Promise<Browser> {
  return chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1, EXCLUDE cdnjs.cloudflare.com'],
  });
}

/**
 * The app loads the pdf.js worker from cdnjs on first use (app/lib/pdf/pdfjsLoader.ts). Every fresh
 * browser context re-downloads ~1 MB, which made the preview time out now and then. Serve the very
 * same file (same pdfjs-dist version) from node_modules instead.
 */
export async function openTool(browser: Browser, toolId: string, locale = 'en'): Promise<ToolSession> {
  const s = await ToolSessionClass.open(browser, toolId, locale);
  await s.context.route(/pdf\.worker(\.min)?\.js(\?.*)?$/, (route) =>
    route.fulfill({
      path: path.resolve(process.cwd(), 'node_modules/pdfjs-dist/build/pdf.worker.min.js'),
      contentType: 'application/javascript',
      headers: { 'access-control-allow-origin': '*' },
    }),
  );
  return s;
}

export const pdfUpload = (bytes: Uint8Array, name = 'in.pdf'): UploadFile => ({
  name,
  mimeType: 'application/pdf',
  bytes,
});

/** A structurally valid PDF whose trailer carries an /Encrypt dictionary (pdf-lib refuses to load it). */
export async function makeEncryptedLookingPdf(): Promise<Uint8Array> {
  const enc = await PDFDocument.create();
  enc.addPage([595.28, 841.89]);
  (enc.context.trailerInfo as any).Encrypt = enc.context.register(
    enc.context.obj({
      Filter: 'Standard',
      V: 1,
      R: 2,
      P: -44,
      O: PDFHexString.of('00'.repeat(32)),
      U: PDFHexString.of('00'.repeat(32)),
    }),
  );
  return enc.save({ useObjectStreams: false });
}

/** Runtime exceptions only; CSP/report-only and blocked third-party noise is not interesting. */
export function realPageErrors(s: ToolSession): string[] {
  return s.pageErrors.filter((e) => !/googletag|adsbygoogle|trustpilot|gtm/i.test(e));
}

/** 'complete' | 'error: <msg>' | 'nothing happened' (no Done card and no error card within `ms`). */
export async function settle(s: ToolSession, ms = 20_000): Promise<string> {
  try {
    const r = await s.waitForResult(ms);
    return r.status === 'complete' ? 'complete' : `error: ${r.message}`;
  } catch {
    return 'nothing happened';
  }
}
