import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser } from 'playwright-core';
import { launchBrowser } from '../helpers/browser';
import { makeImagePdf, makePdf, loadPdf, pageTexts } from '../helpers/fixtures';
import { runTool, openTool } from './enhance-a.helpers';
import {
  ENC_OWNER_ONLY_B64,
  b64ToBytes,
  makePhotoPdf,
  makeFormXObjectPdf,
  makeSharedResourcesPdf,
  pageImages,
  imageStreamsInFile,
  danglingDoOperators,
  findPdftoppm,
  renderFirstPage,
} from '../unit/enhance-a.fixtures';

let browser: Browser;
beforeAll(async () => { browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); });

/** Share of clearly non-white pixels in a render (ink coverage). */
function inkCoverage(r: { data: Buffer }): number {
  let dark = 0;
  for (let i = 0; i < r.data.length; i += 3) {
    if (r.data[i] < 200 || r.data[i + 1] < 200 || r.data[i + 2] < 200) dark++;
  }
  return dark / (r.data.length / 3);
}

describe('remove-images tool page', () => {
  it('runs end to end: images are no longer painted, text is kept, downloads <name>_no_images.pdf', async () => {
    const input = await makeImagePdf(2, [600, 400]);
    const r = await runTool(browser, 'remove-images', { name: 'brochure.pdf', bytes: input });
    expect(r.status).toBe('complete');
    expect(r.doneText).toMatch(/text-only pdf/i);
    expect(r.files.map((f) => f.filename)).toEqual(['brochure_no_images.pdf']);
    const out = r.files[0].bytes;
    expect((await loadPdf(out)).getPageCount()).toBe(2);
    expect((await pageImages(out)).map((p) => p.length)).toEqual([0, 0]);
    expect(await danglingDoOperators(out)).toEqual([[], []]);
    expect(await pageTexts(out)).toEqual(['Page 1', 'Page 2']);
    expect(r.pageErrors).toEqual([]);
    if (findPdftoppm()) {
      // the red/blue blocks are gone from the rendering
      expect(inkCoverage(await renderFirstPage(input))).toBeGreaterThan(0.05);
      expect(inkCoverage(await renderFirstPage(out))).toBeLessThan(0.01);
    }
  });

  it('the image data leaves the downloaded file: size drops below 10% and nothing is recoverable', async () => {
    const input = await makePhotoPdf({ pages: 2, px: [1600, 1200] });
    const r = await runTool(browser, 'remove-images', { name: 'photos.pdf', bytes: input });
    expect(r.status).toBe('complete');
    const out = r.files[0].bytes;
    const leftovers = await imageStreamsInFile(out);
    expect.soft(
      leftovers.map((i) => `${i.width}x${i.height} ${i.filter} ${i.bytes} B`),
      'image streams still stored in the "text-only" PDF',
    ).toEqual([]);
    expect.soft(out.length, `input ${input.length} B -> output ${out.length} B`).toBeLessThan(input.length * 0.1);
  });

  it('content drawn through a Form XObject survives (PDF has no images at all)', async () => {
    const input = await makeFormXObjectPdf(false);
    const r = await runTool(browser, 'remove-images', { name: 'form-xobject.pdf', bytes: input });
    expect(r.status).toBe('complete');
    const out = r.files[0].bytes;
    expect(await pageTexts(out)).toEqual(['DIRECT PAGE TEXT FORM XOBJECT TEXT']);
    if (findPdftoppm()) {
      const before = inkCoverage(await renderFirstPage(input));
      const after = inkCoverage(await renderFirstPage(out));
      expect(after, `ink coverage before ${before.toFixed(4)} -> after ${after.toFixed(4)}`).toBeGreaterThan(before * 0.9);
    }
  });

  it('shared /Resources (FPDF/TCPDF style): no page is left with Do operators for deleted XObjects', async () => {
    const input = await makeSharedResourcesPdf(false);
    const r = await runTool(browser, 'remove-images', { name: 'shared.pdf', bytes: input });
    expect(r.status).toBe('complete');
    const out = r.files[0].bytes;
    expect((await pageImages(out)).map((p) => p.length)).toEqual([0, 0]);
    expect(await danglingDoOperators(out)).toEqual([[], []]);
  });

  it('PDF without images: still succeeds, text intact', async () => {
    const r = await runTool(browser, 'remove-images', { name: 'plain.pdf', bytes: await makePdf({ pages: 2 }) });
    expect(r.status).toBe('complete');
    expect(await pageTexts(r.files[0].bytes)).toEqual(['Page 1', 'Page 2']);
  });

  it('shows an error (no endless spinner) for a non-PDF / zero-byte upload', async () => {
    for (const bytes of [new TextEncoder().encode('not a pdf at all'), new Uint8Array(0)]) {
      const r = await runTool(browser, 'remove-images', { name: 'broken.pdf', bytes });
      expect(r.status).toBe('error');
      expect(r.message ?? '').not.toBe('');
    }
  });

  it('password-protected PDF shows a friendly message, not a raw pdf-lib developer message', async () => {
    const r = await runTool(browser, 'remove-images', { name: 'restricted.pdf', bytes: b64ToBytes(ENC_OWNER_ONLY_B64) });
    expect(r.status).toBe('error');
    expect(r.message ?? '').not.toMatch(/PDFDocument\.load|ignoreEncryption/);
    expect(r.message ?? '').toMatch(/password|protected|encrypted/i);
  });

  it('Start Over, then a second file: result belongs to (and is named after) the second file', async () => {
    const s = await openTool(browser, 'remove-images');
    await s.upload([{ name: 'first.pdf', mimeType: 'application/pdf', bytes: await makeImagePdf(1) }]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    await s.page.getByRole('button', { name: /Start Over/i }).click();
    await s.upload([{ name: 'second.pdf', mimeType: 'application/pdf', bytes: await makeImagePdf(3) }]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(files.map((f) => f.filename)).toEqual(['second_no_images.pdf']);
    expect((await loadPdf(files[0].bytes)).getPageCount()).toBe(3);
    expect(s.pageErrors).toEqual([]);
    await s.close();
  });
});
