/**
 * Verifier probes for group enhance-b (add-watermark preview behaviour). Evidence only - writes screenshots
 * to VERIFY_OUT when set.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser } from 'playwright-core';
import path from 'node:path';
import { makePdf } from '../helpers/fixtures';
import { launchQuietBrowser, openTool, pdfUpload } from './enhance-b.e2e-helpers';

const OUT = process.env.VERIFY_OUT;
let browser: Browser;
beforeAll(async () => { browser = await launchQuietBrowser(); });
afterAll(async () => { await browser?.close(); });

async function measure(page: import('playwright-core').Page) {
  return page.evaluate(() => {
    const img = document.querySelector('img[alt^="Page "]') as HTMLImageElement;
    const wm = document.querySelector('div[title^="Click to select"]') as HTMLElement;
    const ir = img.getBoundingClientRect();
    const wr = wm.getBoundingClientRect();
    let container = img.parentElement as HTMLElement;
    while (container && !/(auto|scroll)/.test(getComputedStyle(container).overflowY)) container = container.parentElement as HTMLElement;
    const c = container.getBoundingClientRect();
    return {
      left: wm.style.left,
      top: wm.style.top,
      norm: { x: (wr.left + wr.width / 2 - ir.left) / ir.width, y: (wr.top + wr.height / 2 - ir.top) / ir.height },
      hiddenTopPx: Math.round(c.top - ir.top),
      img: { w: Math.round(ir.width), h: Math.round(ir.height) },
      container: { h: Math.round(c.height), scrollH: container.scrollHeight },
    };
  });
}

describe('enhance-b verifier: watermark preview', () => {
  for (const vp of [
    { width: 1366, height: 900 },
    { width: 1920, height: 1080 },
  ]) {
    it(`first paint + hover + clipping at ${vp.width}x${vp.height}`, async () => {
      const s = await openTool(browser, 'add-watermark');
      await s.page.setViewportSize(vp);
      await s.upload([pdfUpload(await makePdf({ pages: 1 }))]);
      await s.page.locator('button:not(.btn-lg)', { hasText: 'Add Watermark' }).first().click();
      await s.page.locator('img[alt^="Page "]').waitFor({ state: 'visible', timeout: 30_000 });
      await s.page.waitForTimeout(1500);
      const first = await measure(s.page);
      if (OUT) await s.page.screenshot({ path: path.join(OUT, `preview-first-${vp.width}.png`) });
      // a real user moves the mouse over the page image - does that fix it?
      await s.page.mouse.move(vp.width / 2, vp.height / 3, { steps: 8 });
      await s.page.mouse.move(vp.width / 2 + 40, vp.height / 3 + 40, { steps: 8 });
      await s.page.waitForTimeout(500);
      const afterHover = await measure(s.page);
      // window resize?
      await s.page.setViewportSize({ width: vp.width - 10, height: vp.height });
      await s.page.waitForTimeout(500);
      const afterResize = await measure(s.page);
      // clicking on the watermark (what a user would do to grab it) => mousedown sets state => re-render
      console.log(`[verify ${vp.width}] first`, JSON.stringify(first));
      console.log(`[verify ${vp.width}] afterHover`, JSON.stringify(afterHover));
      console.log(`[verify ${vp.width}] afterResize`, JSON.stringify(afterResize));
      expect(first.img.w).toBeGreaterThan(0);
      await s.close();
    });
  }

  it('BUG (verifier, low): typing a value with the keyboard into the preview number boxes must work (every keystroke outside min..max is thrown away, so "20" can never be typed)', async () => {
    const s = await openTool(browser, 'add-watermark');
    await s.upload([pdfUpload(await makePdf({ pages: 1 }))]);
    await s.page.locator('button:not(.btn-lg)', { hasText: 'Add Watermark' }).first().click();
    await s.page.locator('img[alt^="Page "]').waitFor({ state: 'visible', timeout: 30_000 });
    const m = s.page.locator('div.fixed.inset-0').filter({ hasText: 'Watermark Preview' });
    const results: Record<string, string> = {};
    for (const [name, sel, typed] of [
      ['fontSize', 'input[type="number"][min="12"][max="120"]', '20'],
      ['opacity', 'input[type="number"][min="10"][max="100"]', '50'],
      ['rotation', 'input[type="number"][min="-90"][max="90"]', '-30'],
    ] as const) {
      const input = m.locator(sel).last();
      await input.click();
      await input.press('ControlOrMeta+a');
      await s.page.keyboard.type(typed, { delay: 60 });
      await s.page.waitForTimeout(200);
      await input.press('Tab'); // commit on blur is an acceptable fix
      await s.page.waitForTimeout(200);
      results[name] = await m.locator(sel).last().inputValue();
    }
    console.log('[verify typing]', JSON.stringify(results));
    expect(results).toEqual({ fontSize: '20', opacity: '50', rotation: '-30' });
    await s.close();
  });
});
