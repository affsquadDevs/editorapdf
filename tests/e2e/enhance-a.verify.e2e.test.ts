/**
 * Adversarial-verifier addition for group enhance-a: a browser fact the optimize-images fix depends on.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser } from 'playwright-core';
import sharp from 'sharp';
import { launchBrowser } from '../helpers/browser';
import { openTool, runTool, clickButtonWithText } from './enhance-a.helpers';
import { makeExifRotatedJpegPdf, imageStreamsInFile } from '../unit/enhance-a.fixtures';

let browser: Browser;
beforeAll(async () => { browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); });

describe('optimize-images: the EXIF trap is real on the audited build (latent finding)', () => {
  it('BUG (latent): every image stream the tool writes for a 1200x800 Orientation=6 JPEG must still be LANDSCAPE pixel data', async () => {
    // Today the re-encoded copy is never swapped in (lazy-embed bug) but it IS written to the file as an orphan,
    // so its geometry can be inspected: it comes out 800x1200, i.e. the canvas round-trip rotated the pixels.
    // After the fix there must be no orphan and the swapped-in image must be landscape (<= 960 on the long side).
    const input = await makeExifRotatedJpegPdf([1200, 800]);
    const r = await runTool(browser, 'optimize-images', { name: 'exif.pdf', bytes: input }, async (page) => {
      await clickButtonWithText(page, /Screen/);
    });
    expect(r.status).toBe('complete');
    const stored = await imageStreamsInFile(r.files[0].bytes);
    const dims = stored.map((i) => `${i.width}x${i.height}`);
    expect(stored.every((i) => i.width > i.height), `image streams in the output: ${dims.join(', ')}`).toBe(true);
  });
});

describe('browser fact: createImageBitmap and EXIF orientation', () => {
  it('an Orientation=6 JPEG is always decoded rotated - no imageOrientation value switches that off (strip EXIF or counter-rotate instead)', async () => {
    const raw = Buffer.alloc(120 * 80 * 3, 128);
    const jpg = await sharp(raw, { raw: { width: 120, height: 80, channels: 3 } })
      .withMetadata({ orientation: 6 })
      .jpeg({ quality: 90 })
      .toBuffer();
    const s = await openTool(browser, 'optimize-images');
    try {
      const dims = await s.page.evaluate(async (b64) => {
        const bin = atob(b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const blob = new Blob([bytes], { type: 'image/jpeg' });
        const out: Record<string, string> = {};
        for (const [label, opts] of [
          ['default', undefined],
          ['from-image', { imageOrientation: 'from-image' }],
          ['none', { imageOrientation: 'none' }],
        ] as const) {
          try {
            const bmp = await createImageBitmap(blob, opts as ImageBitmapOptions | undefined);
            out[label] = `${bmp.width}x${bmp.height}`;
          } catch (e) {
            out[label] = `ERR ${String(e)}`;
          }
        }
        return out;
      }, jpg.toString('base64'));
      // stored pixels are 120x80; PDF viewers paint the DCT stream WITHOUT applying EXIF
      expect(dims.default).toBe('80x120');
      expect(dims['from-image']).toBe('80x120');
      expect(dims.none).toBe('80x120');
    } finally {
      await s.close();
    }
  });
});
