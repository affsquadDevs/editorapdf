import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser } from 'playwright-core';
import { launchBrowser } from '../helpers/browser';
import { loadPdf, pageTexts } from '../helpers/fixtures';
import { runTool, openTool, setRange, clickButtonWithText } from './enhance-a.helpers';
import {
  makePhotoPdf,
  makeSMaskJpegPdf,
  makeCmykJpegPdf,
  makeGrayJpegPdf,
  makeAlphaPngPdf,
  makeExifRotatedJpegPdf,
  makeFormXObjectPdf,
  pageImages,
  imageStreamsInFile,
  findPdftoppm,
  renderFirstPage,
  meanAbsDiff,
  pixelAt,
} from '../unit/enhance-a.fixtures';

let browser: Browser;
beforeAll(async () => { browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); });

const longestSide = (imgs: Array<{ width: number; height: number }>) =>
  Math.max(0, ...imgs.map((i) => Math.max(i.width, i.height)));

describe('optimize-images tool page', () => {
  it('runs end to end: keeps pages + text, downloads <name>_optimized.pdf, no runtime errors', async () => {
    const input = await makePhotoPdf({ pages: 2, px: [1200, 900] });
    const r = await runTool(browser, 'optimize-images', { name: 'photos.pdf', bytes: input });
    expect(r.status).toBe('complete');
    expect(r.files).toHaveLength(1);
    expect(r.files[0].filename).toBe('photos_optimized.pdf');
    const doc = await loadPdf(r.files[0].bytes);
    expect(doc.getPageCount()).toBe(2);
    expect(await pageTexts(r.files[0].bytes)).toEqual(['Photo page 1', 'Photo page 2']);
    expect(r.pageErrors).toEqual([]);
  });

  it('JPEG photos are downscaled to the chosen profile ("Screen ~960px") and the file gets smaller', async () => {
    const input = await makePhotoPdf({ pages: 2, px: [2400, 1800] });
    const r = await runTool(browser, 'optimize-images', { name: 'photos.pdf', bytes: input }, async (page) => {
      await clickButtonWithText(page, /Screen/);
    });
    expect(r.status).toBe('complete');
    const out = r.files[0].bytes;
    const imgs = (await pageImages(out)).flat();
    expect(imgs).toHaveLength(2);
    expect.soft(longestSide(imgs), `page images after optimisation: ${imgs.map((i) => `${i.width}x${i.height}`).join(', ')}`).toBeLessThanOrEqual(960);
    expect.soft(out.length, `input ${input.length} B -> output ${out.length} B`).toBeLessThan(input.length * 0.5);
  });

  it('output is never larger than the input and no orphaned image streams are left in the file', async () => {
    const input = await makePhotoPdf({ pages: 1, px: [2400, 1800] });
    const r = await runTool(browser, 'optimize-images', { name: 'photo.pdf', bytes: input });
    expect(r.status).toBe('complete');
    const out = r.files[0].bytes;
    const reachable = (await pageImages(out)).flat().length;
    const stored = (await imageStreamsInFile(out)).length;
    expect.soft(stored, `image streams stored in file = ${stored}, reachable from pages = ${reachable}`).toBe(reachable);
    expect.soft(out.length, `input ${input.length} B -> output ${out.length} B`).toBeLessThanOrEqual(input.length);
  });

  it('the "JPEG quality" slider changes the painted image (10% vs 100%)', async () => {
    const input = await makePhotoPdf({ pages: 1, px: [1500, 1100] });
    const sizes: Record<number, number> = {};
    for (const q of [10, 100]) {
      const r = await runTool(browser, 'optimize-images', { name: 'photo.pdf', bytes: input }, async (page) => {
        await clickButtonWithText(page, /Print/); // 3000px: no downscale, isolate the quality setting
        await setRange(page, q);
        await expect.poll(() => page.locator('span.tabular-nums').first().innerText()).toBe(`${q}%`);
      });
      expect(r.status).toBe('complete');
      // Measure the image the PAGE actually paints (not the file size: the current build appends
      // an orphaned re-encoded copy, which makes the file size vary although the page is unchanged).
      const imgs = (await pageImages(r.files[0].bytes)).flat();
      expect(imgs).toHaveLength(1);
      sizes[q] = imgs[0].bytes;
    }
    expect(sizes[10], `painted image: q10 -> ${sizes[10]} B, q100 -> ${sizes[100]} B`).toBeLessThan(sizes[100] * 0.6);
  });

  it('the size profile changes the image resolution (Screen 960 vs Print 2400)', async () => {
    const input = await makePhotoPdf({ pages: 1, px: [2400, 1800] });
    const dims: Record<string, number> = {};
    for (const profile of ['Screen', 'Print']) {
      const r = await runTool(browser, 'optimize-images', { name: 'photo.pdf', bytes: input }, async (page) => {
        await clickButtonWithText(page, new RegExp(profile));
      });
      expect(r.status).toBe('complete');
      dims[profile] = longestSide((await pageImages(r.files[0].bytes)).flat());
    }
    expect(dims).toEqual({ Screen: 960, Print: 2400 });
  });

  it('PNG / Flate-encoded images are downscaled and recompressed too', async () => {
    const input = await makePhotoPdf({ pages: 1, px: [2000, 1500], kind: 'png' });
    const r = await runTool(browser, 'optimize-images', { name: 'png.pdf', bytes: input }, async (page) => {
      await clickButtonWithText(page, /Screen/);
    });
    expect(r.status).toBe('complete');
    const out = r.files[0].bytes;
    const imgs = (await pageImages(out)).flat();
    expect(imgs).toHaveLength(1);
    expect(longestSide(imgs), `image after optimisation: ${imgs[0].width}x${imgs[0].height} ${imgs[0].filter}`).toBeLessThanOrEqual(960);
    expect(out.length, `input ${input.length} B -> output ${out.length} B`).toBeLessThan(input.length * 0.5);
  });

  it('an already small, low-quality JPEG PDF does not grow', async () => {
    const input = await makePhotoPdf({ pages: 1, px: [800, 600], quality: 30 });
    const r = await runTool(browser, 'optimize-images', { name: 'small.pdf', bytes: input });
    expect(r.status).toBe('complete');
    const out = r.files[0].bytes;
    expect(out.length, `input ${input.length} B -> output ${out.length} B`).toBeLessThanOrEqual(Math.round(input.length * 1.02));
  });

  it('images nested in a Form XObject: text of the form survives', async () => {
    const input = await makeFormXObjectPdf(true);
    const r = await runTool(browser, 'optimize-images', { name: 'form.pdf', bytes: input });
    expect(r.status).toBe('complete');
    expect(await pageTexts(r.files[0].bytes)).toEqual(['DIRECT PAGE TEXT FORM XOBJECT TEXT']);
    expect((await pageImages(r.files[0].bytes))[0]).toHaveLength(1);
  });

  it('soft-masked JPEG keeps its /SMask (transparency) and the page looks the same', async () => {
    const input = await makeSMaskJpegPdf([1400, 1000]);
    const r = await runTool(browser, 'optimize-images', { name: 'smask.pdf', bytes: input }, async (page) => {
      await clickButtonWithText(page, /Screen/);
    });
    expect(r.status).toBe('complete');
    const out = r.files[0].bytes;
    const imgs = (await pageImages(out)).flat();
    expect(imgs).toHaveLength(1);
    expect(imgs[0].hasSMask, 'image XObject still has /SMask').toBe(true);
    if (findPdftoppm()) {
      const before = await renderFirstPage(input);
      const after = await renderFirstPage(out);
      // Right half of the picture is transparent -> white paper.
      expect(pixelAt(before, 0.7, 0.45)).toEqual([255, 255, 255]);
      expect(pixelAt(after, 0.7, 0.45)).toEqual([255, 255, 255]);
      expect(meanAbsDiff(before, after)).toBeLessThan(6);
    }
  });

  it('PNG with alpha channel (Flate image + /SMask): transparency and page appearance are preserved', async () => {
    const input = await makeAlphaPngPdf([1400, 1000]);
    const r = await runTool(browser, 'optimize-images', { name: 'alpha.pdf', bytes: input }, async (page) => {
      await clickButtonWithText(page, /Screen/);
    });
    expect(r.status).toBe('complete');
    const out = r.files[0].bytes;
    const imgs = (await pageImages(out)).flat();
    expect(imgs).toHaveLength(1);
    expect(imgs[0].hasSMask, 'image XObject still has /SMask').toBe(true);
    expect(await pageTexts(out)).toEqual(['Alpha PNG page']);
    if (findPdftoppm()) {
      const before = await renderFirstPage(input);
      const after = await renderFirstPage(out);
      expect(pixelAt(after, 0.7, 0.45)).toEqual([255, 255, 255]);
      expect(meanAbsDiff(before, after)).toBeLessThan(6);
    }
  });

  it('JPEG with EXIF Orientation=6 is not rotated by the canvas round-trip (guards the fix)', async () => {
    const input = await makeExifRotatedJpegPdf([1200, 800]);
    const r = await runTool(browser, 'optimize-images', { name: 'exif.pdf', bytes: input }, async (page) => {
      await clickButtonWithText(page, /Screen/);
    });
    expect(r.status).toBe('complete');
    const out = r.files[0].bytes;
    const imgs = (await pageImages(out)).flat();
    expect(imgs).toHaveLength(1);
    expect(imgs[0].width).toBeGreaterThan(imgs[0].height); // still landscape pixel data
    if (findPdftoppm()) {
      const before = await renderFirstPage(input);
      const after = await renderFirstPage(out);
      expect(meanAbsDiff(before, after), 'mean abs pixel difference before/after').toBeLessThan(8);
    }
  });

  it('CMYK and grayscale JPEGs are not colour-corrupted', async () => {
    if (!findPdftoppm()) return;
    for (const [name, input] of [
      ['cmyk.pdf', await makeCmykJpegPdf([1400, 1000])],
      ['gray.pdf', await makeGrayJpegPdf([1400, 1000])],
    ] as const) {
      const r = await runTool(browser, 'optimize-images', { name, bytes: input }, async (page) => {
        await clickButtonWithText(page, /Screen/);
      });
      expect(r.status, name).toBe('complete');
      const before = await renderFirstPage(input);
      const after = await renderFirstPage(r.files[0].bytes);
      expect(meanAbsDiff(before, after), `${name}: mean abs pixel difference`).toBeLessThan(10);
    }
  });

  it('shows an error (no endless spinner) for a non-PDF / zero-byte upload', async () => {
    for (const bytes of [new TextEncoder().encode('not a pdf at all'), new Uint8Array(0)]) {
      const r = await runTool(browser, 'optimize-images', { name: 'broken.pdf', bytes });
      expect(r.status).toBe('error');
      expect(r.message ?? '').not.toBe('');
    }
  });

  it('Start Over clears the previous result; a second file is processed and named after the second file', async () => {
    const s = await openTool(browser, 'optimize-images');
    await s.upload([{ name: 'first.pdf', mimeType: 'application/pdf', bytes: await makePhotoPdf({ pages: 1, px: [600, 400] }) }]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    await s.page.getByRole('button', { name: /Start Over/i }).click();
    await s.upload([{ name: 'second.pdf', mimeType: 'application/pdf', bytes: await makePhotoPdf({ pages: 3, px: [600, 400] }) }]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(files.map((f) => f.filename)).toEqual(['second_optimized.pdf']);
    expect((await loadPdf(files[0].bytes)).getPageCount()).toBe(3);
    await s.close();
  });
});
