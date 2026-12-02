/**
 * Verifier additions (group "enhance-d": grayscale, invert-colors).
 *
 * 1. Fix pitfall - page object referenced MORE THAN ONCE in the page tree.
 *    This app's own "Duplicate Pages" tool produces such files (app/lib/pdf/duplicatePages.ts calls
 *    newPdf.addPage(copiedPages[i]) several times with the same PDFPage => the same "N 0 R" appears
 *    several times in /Kids). pdf-lib's doc.getPages() then returns the SAME PDFPage object once per
 *    occurrence, so a naive `for (const page of doc.getPages())` overlay loop (the auditor's reference
 *    implementation) paints the /BM /Difference rectangle twice on that page: |1 - |1 - c|| = c, i.e.
 *    the duplicated pages come out NOT inverted while the rest of the document is dark.
 *    Measured (poppler + pdf.js) on the reference impl: backgrounds [255,255,255], [255,255,255], [0,0,0].
 *    The fix must de-duplicate pages by ref (or node) before adding overlays.
 *
 *    The "real tool" tests drive the actual tool pages (implementation-agnostic, pixels only); the
 *    auditor's reference-implementation tests were deleted together with the reference impl once
 *    the fix landed (pageRaster.ts de-duplicates page objects by ref).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser } from 'playwright-core';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { launchBrowser, type DownloadedFile } from '../helpers/browser';
import { openTool, renderPdf, stats, pixel, luma, type Raster } from './enhance-d.render';

const PDF = 'application/pdf';

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
});
afterAll(async () => {
  await browser?.close();
});

/**
 * 3 pages in the page tree, but pages 1 and 2 are the SAME page object (what Duplicate Pages emits).
 * Page content: black title + a saturated red block on unpainted paper.
 */
async function makeSharedPagePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const a = doc.addPage([300, 200]);
  a.drawText('Shared page', { x: 30, y: 150, size: 24, font, color: rgb(0, 0, 0) });
  a.drawRectangle({ x: 30, y: 30, width: 120, height: 80, color: rgb(1, 0, 0) });
  doc.addPage(a); // same ref a second time
  const b = doc.addPage([300, 200]);
  b.drawText('Own page', { x: 30, y: 150, size: 24, font, color: rgb(0, 0, 0) });
  b.drawRectangle({ x: 30, y: 30, width: 120, height: 80, color: rgb(0, 0, 1) });
  return doc.save();
}

const corners = (r: Raster) => [pixel(r, 2, 2), pixel(r, r.width - 3, 2), pixel(r, 2, r.height - 3), pixel(r, r.width - 3, r.height - 3)];

async function runTool(toolId: string, bytes: Uint8Array, name: string): Promise<DownloadedFile> {
  const s = await openTool(browser, toolId);
  try {
    await s.upload([{ name, mimeType: PDF, bytes }]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(files).toHaveLength(1);
    return files[0];
  } finally {
    await s.close();
  }
}

describe('enhance-d verifier - fixture sanity', () => {
  it('the fixture really has one page object listed twice, and renders as 3 white pages', async () => {
    const bytes = await makeSharedPagePdf();
    const doc = await PDFDocument.load(bytes);
    const refs = doc.getPages().map((p) => p.ref.toString());
    expect(refs).toHaveLength(3);
    expect(refs[0]).toBe(refs[1]);
    expect(refs[2]).not.toBe(refs[0]);
    const pages = await renderPdf(browser, bytes);
    expect(pages).toHaveLength(3);
    pages.forEach((r) => corners(r).forEach((c) => expect(luma(c)).toBeGreaterThan(240)));
  });
});

describe('enhance-d verifier - real tools on a PDF with a shared page object', () => {
  it('invert-colors makes EVERY page dark, including the page that is listed twice', async () => {
    const out = await runTool('invert-colors', await makeSharedPagePdf(), 'dup.pdf');
    const pages = await renderPdf(browser, out.bytes);
    expect(pages).toHaveLength(3);
    const bgs = pages.map((r) => pixel(r, r.width - 3, r.height - 3));
    // eslint-disable-next-line no-console
    console.log('[verifier] invert-colors, shared page object, backgrounds:', JSON.stringify(bgs));
    pages.forEach((r, i) => {
      corners(r).forEach((c) => expect(luma(c), `page ${i + 1} background is ${JSON.stringify(c)} (overlay applied twice?)`).toBeLessThan(60));
    });
  });

  it('grayscale leaves no coloured pixel and keeps the ink visible on the shared page', async () => {
    const out = await runTool('grayscale', await makeSharedPagePdf(), 'dup.pdf');
    const pages = await renderPdf(browser, out.bytes);
    expect(pages).toHaveLength(3);
    pages.forEach((r, i) => {
      expect(stats(r).colouredFraction, `page ${i + 1} still coloured`).toBeLessThan(0.002);
      expect(luma(pixel(r, r.width - 3, r.height - 3))).toBeGreaterThan(240);
      expect(luma(pixel(r, 90, r.height - 70)), `page ${i + 1}: block vanished`).toBeLessThan(200);
    });
  });
});
