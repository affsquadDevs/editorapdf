/**
 * Adversarial-verifier e2e additions for the security-a group (sign + certificate).
 * "BUG" tests fail today and must pass after the fix phase.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser } from 'playwright-core';
import { launchBrowser, BASE_URL } from '../helpers/browser';
import { makePdf, makePng } from '../helpers/fixtures';
import { findSignature } from '../unit/security-a.shared';

let browser: Browser;
beforeAll(async () => { browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); });

const PDF = 'application/pdf';

describe('sign tool page - verifier (phone viewport)', () => {
  it('BUG: on a 390px-wide phone the signature pad canvas (800x300 internal) is displayed at a different aspect ratio, so the drawn signature comes out stretched', async () => {
    const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
    const page = await context.newPage();
    try {
      await page.goto(`${BASE_URL}/en/tools/sign`, { waitUntil: 'networkidle' });
      await page.setInputFiles('#tool-file-input-sign', { name: 'doc.pdf', mimeType: PDF, buffer: Buffer.from(await makePdf({ pages: 1 })) });
      await page.getByRole('button', { name: 'Draw signature' }).click();
      const canvas = page.locator('canvas');
      await canvas.waitFor({ state: 'visible' });
      const b = (await canvas.boundingBox())!;

      // draw a square that is 100 CSS px wide and 100 CSS px tall on screen
      const x0 = b.x + 40;
      const y0 = b.y + 40;
      await page.mouse.move(x0, y0);
      await page.mouse.down();
      await page.mouse.move(x0 + 100, y0, { steps: 5 });
      await page.mouse.move(x0 + 100, y0 + 100, { steps: 5 });
      await page.mouse.move(x0, y0 + 100, { steps: 5 });
      await page.mouse.move(x0, y0, { steps: 5 });
      await page.mouse.up();

      // bounding box of the ink in canvas pixels => what is embedded in the PDF
      const ink = await canvas.evaluate((el) => {
        const c = el as HTMLCanvasElement;
        const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
        let minX = c.width, maxX = 0, minY = c.height, maxY = 0;
        for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) {
          if (d[(y * c.width + x) * 4 + 3] > 40) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
        }
        return { w: maxX - minX, h: maxY - minY };
      });
      const stretch = ink.w / ink.h; // 1 = the square the user drew stays a square in the saved PNG / PDF
      expect(
        +stretch.toFixed(2),
        `canvas shown ${b.width.toFixed(0)}x${b.height.toFixed(0)} CSS px (aspect ${(b.width / b.height).toFixed(2)}) vs internal 800x300 (aspect 2.67); on-screen square saved as ${ink.w}x${ink.h}px`,
      ).toBeLessThan(1.25);
      expect(+stretch.toFixed(2)).toBeGreaterThan(0.8);
    } finally {
      await context.close();
    }
  });
});

describe('sign tool page - verifier (desktop sanity for the same check)', () => {
  it('on a desktop viewport a drawn square stays (nearly) square, so the phone result above is a real layout bug and not a test artefact', async () => {
    const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1366, height: 900 } });
    const page = await context.newPage();
    try {
      await page.goto(`${BASE_URL}/en/tools/sign`, { waitUntil: 'networkidle' });
      await page.setInputFiles('#tool-file-input-sign', { name: 'doc.pdf', mimeType: PDF, buffer: Buffer.from(await makePdf({ pages: 1 })) });
      await page.getByRole('button', { name: 'Draw signature' }).click();
      const canvas = page.locator('canvas');
      await canvas.waitFor({ state: 'visible' });
      const b = (await canvas.boundingBox())!;
      expect(b.width / b.height).toBeGreaterThan(2.3);
      expect(b.width / b.height).toBeLessThan(3.0);
    } finally {
      await context.close();
    }
  });
});

describe('sign tool page - verifier (latent CSP breakage)', () => {
  it('BUG(latent): signPdf turns the signature data URL into bytes with fetch(dataUrl); the site CSP (Report-Only today, "connect-src \'self\' https:") does not allow data: - the day the CSP is enforced, Draw and Upload-image signing stop working', async () => {
    const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1366, height: 900 } });
    const page = await context.newPage();
    const cspMessages: string[] = [];
    page.on('console', (msg) => {
      const text = msg.text();
      if (/Content Security Policy/i.test(text) && /data:/i.test(text) && /connect-src/i.test(text)) cspMessages.push(text.slice(0, 300));
    });
    try {
      await page.goto(`${BASE_URL}/en/tools/sign`, { waitUntil: 'networkidle' });
      await page.setInputFiles('#tool-file-input-sign', { name: 'doc.pdf', mimeType: PDF, buffer: Buffer.from(await makePdf({ pages: 1 })) });
      await page.getByRole('button', { name: 'Upload image', exact: true }).click();
      await page.setInputFiles('input[type="file"][accept^="image/png"]', { name: 'sig.png', mimeType: 'image/png', buffer: Buffer.from(await makePng(600, 200)) });
      await page.locator('img[alt="Signature"]').waitFor({ state: 'visible' });
      await page.locator('button.btn-primary.btn-lg.w-full').last().click();
      await page.locator('div[class*="border-success-500"] h3').first().waitFor({ state: 'visible', timeout: 60_000 });
      await page.waitForTimeout(300);
      expect(cspMessages, 'CSP (report-only) violations caused by fetch(data:...) while signing').toEqual([]);
    } finally {
      await context.close();
    }
  });
});

// keep the import used (helps when the fix phase extends this file)
void findSignature;
