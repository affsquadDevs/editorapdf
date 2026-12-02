/**
 * Adversarial verifier (pass 3) for group enhance-b: extra browser probes for add-watermark.
 * Evidence only for defects the auditor did not list; tests named "VERIFY ..." are expected to FAIL until fixed.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser, Page } from 'playwright-core';
import { makePdf } from '../helpers/fixtures';
import { findText } from '../unit/enhance-b.helpers';
import { launchQuietBrowser, openTool, pdfUpload, settle } from './enhance-b.e2e-helpers';

let browser: Browser;
beforeAll(async () => { browser = await launchQuietBrowser(); });
afterAll(async () => { await browser?.close(); });

const modal = (page: Page) => page.locator('div.fixed.inset-0').filter({ hasText: 'Watermark Preview' });

async function openPreview(page: Page) {
  await page.locator('button:not(.btn-lg)', { hasText: 'Add Watermark' }).first().click();
  await modal(page).waitFor({ state: 'visible', timeout: 15_000 });
  await page.locator('img[alt^="Page "]').waitFor({ state: 'visible', timeout: 30_000 });
  await page.waitForFunction(() => {
    const img = document.querySelector('img[alt^="Page "]') as HTMLImageElement | null;
    return !!img && img.complete && img.naturalWidth > 0;
  });
  await page.waitForTimeout(400);
}

async function overlayNorm(page: Page) {
  return page.evaluate(() => {
    const img = document.querySelector('img[alt^="Page "]') as HTMLImageElement;
    const wm = document.querySelector('div[title^="Click to select"]') as HTMLElement;
    const ir = img.getBoundingClientRect();
    const wr = wm.getBoundingClientRect();
    return {
      x: (wr.left + wr.width / 2 - ir.left) / ir.width,
      y: (wr.top + wr.height / 2 - ir.top) / ir.height,
      img: { left: ir.left, top: ir.top, width: ir.width, height: ir.height },
      wm: { cx: wr.left + wr.width / 2, cy: wr.top + wr.height / 2 },
    };
  });
}

describe('enhance-b verifier v3 - add-watermark preview drag', () => {
  it('VERIFY fast drag: a quick vertical drag (mouse jumps further than the text height between two events) must still end where the mouse is released', async () => {
    const s = await openTool(browser, 'add-watermark');
    await s.page.setViewportSize({ width: 1366, height: 1400 }); // tall viewport => whole page visible, no clipping interference
    await s.upload([pdfUpload(await makePdf({ pages: 1 }))]);
    await openPreview(s.page);
    // make the watermark upright and re-render so it sits in the centre
    await modal(s.page).locator('input[type="number"][min="-90"][max="90"]').last().fill('0');
    await s.page.waitForTimeout(400);
    const start = await overlayNorm(s.page);
    expect(start.x).toBeCloseTo(0.5, 1);
    expect(start.y).toBeCloseTo(0.5, 1);

    const target = { x: start.img.left + start.img.width * 0.5, y: start.img.top + start.img.height * 0.15 };
    await s.page.evaluate(() => {
      (window as any).__imgLeave = 0;
      const img = document.querySelector('img[alt^="Page "]') as HTMLImageElement;
      img.addEventListener('mouseleave', () => { (window as any).__imgLeave++; });
    });
    await s.page.mouse.move(start.wm.cx, start.wm.cy);
    await s.page.mouse.down();
    // three coarse jumps (each far larger than the ~40px text height), like a quick hand movement
    const hops = 3;
    for (let i = 1; i <= hops; i++) {
      await s.page.mouse.move(target.x, start.wm.cy + ((target.y - start.wm.cy) * i) / hops, { steps: 1 });
      await s.page.waitForTimeout(80);
    }
    await s.page.mouse.up();
    await s.page.waitForTimeout(400);
    const end = await overlayNorm(s.page);
    const leaves = await s.page.evaluate(() => (window as any).__imgLeave);
    console.log('[enhance-b v3] fast drag: released at y=0.15, overlay ended at', JSON.stringify({ x: end.x, y: end.y }), '| <img> mouseleave events while the button was held:', leaves);
    expect(end.y).toBeCloseTo(0.15, 1);

    // and the PDF agrees with where it was released
    await modal(s.page).locator('button', { hasText: /^Done$/ }).click();
    await s.run();
    expect(await settle(s)).toBe('complete');
    const [file] = await s.download();
    const [hit] = await findText(file.bytes, 0, (t) => t.includes('WATERMARK'));
    console.log('[enhance-b v3] fast drag: pdf centre', JSON.stringify(hit.normCenter));
    expect(hit.normCenter.y).toBeCloseTo(0.15, 1);
    await s.close();
  });
  it('VERIFY fast drag (realistic speed): 30px per mouse event (~1800px/s at 60Hz) on the default 48pt watermark, drag must follow to the release point', async () => {
    const s = await openTool(browser, 'add-watermark');
    await s.page.setViewportSize({ width: 1366, height: 1400 });
    await s.upload([pdfUpload(await makePdf({ pages: 1 }))]);
    await openPreview(s.page);
    await modal(s.page).locator('input[type="number"][min="-90"][max="90"]').last().fill('0');
    await s.page.waitForTimeout(400);
    const start = await overlayNorm(s.page);
    await s.page.evaluate(() => {
      (window as any).__imgLeave = 0;
      const img = document.querySelector('img[alt^="Page "]') as HTMLImageElement;
      img.addEventListener('mouseleave', () => { (window as any).__imgLeave++; });
    });
    const targetY = start.img.top + start.img.height * 0.15;
    await s.page.mouse.move(start.wm.cx, start.wm.cy);
    await s.page.mouse.down();
    for (let y = start.wm.cy - 30; y > targetY; y -= 30) {
      await s.page.mouse.move(start.wm.cx, y, { steps: 1 });
      await s.page.waitForTimeout(16);
    }
    await s.page.mouse.move(start.wm.cx, targetY, { steps: 1 });
    await s.page.waitForTimeout(50);
    await s.page.mouse.up();
    await s.page.waitForTimeout(400);
    const end = await overlayNorm(s.page);
    const leaves = await s.page.evaluate(() => (window as any).__imgLeave);
    console.log('[enhance-b v3] realistic fast drag: released at y=0.15, overlay ended at', JSON.stringify({ x: end.x, y: end.y }), 'img mouseleave events during drag:', leaves);
    expect(end.y).toBeCloseTo(0.15, 1);
    await s.close();
  });

  it('control: the same drag at 8px per mouse event works', async () => {
    const s = await openTool(browser, 'add-watermark');
    await s.page.setViewportSize({ width: 1366, height: 1400 });
    await s.upload([pdfUpload(await makePdf({ pages: 1 }))]);
    await openPreview(s.page);
    await modal(s.page).locator('input[type="number"][min="-90"][max="90"]').last().fill('0');
    await s.page.waitForTimeout(400);
    const start = await overlayNorm(s.page);
    const targetY = start.img.top + start.img.height * 0.15;
    await s.page.mouse.move(start.wm.cx, start.wm.cy);
    await s.page.mouse.down();
    for (let y = start.wm.cy - 8; y > targetY; y -= 8) {
      await s.page.mouse.move(start.wm.cx, y, { steps: 1 });
      await s.page.waitForTimeout(16);
    }
    await s.page.mouse.move(start.wm.cx, targetY, { steps: 1 });
    await s.page.waitForTimeout(50);
    await s.page.mouse.up();
    await s.page.waitForTimeout(400);
    const end = await overlayNorm(s.page);
    console.log('[enhance-b v3] slow drag control: overlay ended at', JSON.stringify({ x: end.x, y: end.y }));
    expect(end.y).toBeCloseTo(0.15, 1);
    await s.close();
  });
});

