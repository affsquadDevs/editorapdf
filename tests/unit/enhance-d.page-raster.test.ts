/**
 * Node-side tests for the pure parts of app/lib/pdf/pageRaster.ts (scale resolution, page index
 * validation, geometry re-mapping) and the pixel transforms of the grayscale / invert-colors libs.
 * The rendering path needs a <canvas> and is covered by tests/e2e/enhance-d.page-raster.e2e.test.ts.
 */
import { describe, it, expect } from 'vitest';
import {
  DEFAULT_RASTER_DPI,
  MAX_RASTER_PIXELS,
  resolveRasterScale,
  resolvePageIndices,
  rasterPoint,
  rasterRect,
  rasterizePages,
} from '@/app/lib/pdf/pageRaster';
import { makePageView } from '@/app/lib/pdf/pageGeometry';
import { grayLevel, grayscalePixels } from '@/app/lib/pdf/grayscalePdf';
import { invertLightness, invertPixels } from '@/app/lib/pdf/invertColors';
import { toFile } from '../helpers/fixtures';
import { makeColorPdf, makeEncryptedLookingPdf } from './enhance-d.helpers';

describe('resolveRasterScale', () => {
  it('defaults to 150 DPI, honours dpi, and lets an explicit scale win', () => {
    expect(resolveRasterScale({}, 595, 842)).toBeCloseTo(DEFAULT_RASTER_DPI / 72, 6);
    expect(resolveRasterScale({ dpi: 100 }, 595, 842)).toBeCloseTo(100 / 72, 6);
    expect(resolveRasterScale({ dpi: 100, scale: 3 }, 595, 842)).toBe(3);
  });

  it('caps the bitmap at MAX_RASTER_PIXELS and never goes below 0.1', () => {
    const s = resolveRasterScale({ dpi: 600 }, 2000, 2000);
    expect(s * 2000 * (s * 2000)).toBeLessThanOrEqual(MAX_RASTER_PIXELS + 1);
    expect(resolveRasterScale({ scale: 0.0001 }, 100, 100)).toBe(0.1);
    expect(resolveRasterScale({ dpi: -5 }, 100, 100)).toBeCloseTo(DEFAULT_RASTER_DPI / 72, 6);
  });
});

describe('resolvePageIndices', () => {
  it('defaults to every page, de-duplicates and sorts', () => {
    expect(resolvePageIndices(undefined, 3)).toEqual([0, 1, 2]);
    expect(resolvePageIndices([2, 0, 2], 3)).toEqual([0, 2]);
  });

  it('rejects indices outside the document and empty documents', () => {
    expect(() => resolvePageIndices([3], 3)).toThrow(/Page 4 does not exist: this PDF has 3 pages/);
    expect(() => resolvePageIndices([-1], 3)).toThrow(/does not exist/);
    expect(() => resolvePageIndices([1.5], 3)).toThrow(/does not exist/);
    expect(() => resolvePageIndices(undefined, 0)).toThrow(/no pages/i);
  });
});

describe('rasterPoint / rasterRect (original user space -> rasterised page space)', () => {
  it('is the identity for an unrotated page at the origin', () => {
    const view = makePageView({ x: 0, y: 0, width: 400, height: 300 }, 0);
    expect(rasterPoint(view, 10, 20)).toEqual({ x: 10, y: 20 });
    expect(rasterRect(view, [10, 20, 110, 70])).toEqual([10, 20, 110, 70]);
  });

  it('removes the box offset and applies the rotation (90: displayed size is swapped)', () => {
    const view = makePageView({ x: 100, y: 100, width: 300, height: 500 }, 90);
    expect(view.viewWidth).toBe(500);
    expect(view.viewHeight).toBe(300);
    // bottom-left corner of the visible box is displayed at the TOP-left for /Rotate 90
    const p = rasterPoint(view, 100, 100);
    expect(p.x).toBeCloseTo(0, 6);
    expect(p.y).toBeCloseTo(300, 6);
    // top-left corner of the box is displayed at the top-right
    const q = rasterPoint(view, 100, 600);
    expect(q.x).toBeCloseTo(500, 6);
    expect(q.y).toBeCloseTo(300, 6);
    const r = rasterRect(view, [100, 100, 200, 150]);
    expect(r.map((v) => Math.round(v))).toEqual([0, 200, 50, 300]);
  });

  it('180 flips both axes', () => {
    const view = makePageView({ x: 0, y: 0, width: 400, height: 300 }, 180);
    const r = rasterRect(view, [0, 0, 100, 50]);
    expect(r.map((v) => Math.round(v))).toEqual([300, 250, 400, 300]);
  });
});

describe('grayscale pixel transforms', () => {
  it('luminosity uses Rec. 601 weights, average the mean, desaturation (max+min)/2', () => {
    expect(grayLevel(255, 0, 0, 'luminosity')).toBeCloseTo(76.245, 2);
    expect(grayLevel(0, 255, 0, 'luminosity')).toBeCloseTo(149.685, 2);
    expect(grayLevel(0, 0, 255, 'luminosity')).toBeCloseTo(29.07, 2);
    expect(grayLevel(255, 0, 0, 'average')).toBe(85);
    expect(grayLevel(255, 0, 0, 'desaturation')).toBe(127.5);
    expect(grayLevel(200, 200, 200, 'luminosity')).toBeCloseTo(200, 6);
  });

  it('writes R = G = B and leaves alpha alone', () => {
    const data = new Uint8ClampedArray([255, 0, 0, 255, 0, 0, 255, 128, 255, 255, 255, 255]);
    grayscalePixels(data, 'average');
    expect(Array.from(data)).toEqual([85, 85, 85, 255, 85, 85, 85, 128, 255, 255, 255, 255]);
  });
});

describe('invert pixel transforms', () => {
  it('full is the exact negative and its own inverse', () => {
    const data = new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 255, 220, 30, 30, 255]);
    invertPixels(data, 'full');
    expect(Array.from(data)).toEqual([0, 0, 0, 255, 255, 255, 255, 255, 35, 225, 225, 255]);
    invertPixels(data, 'full');
    expect(Array.from(data)).toEqual([255, 255, 255, 255, 0, 0, 0, 255, 220, 30, 30, 255]);
  });

  it('smart inverts lightness but keeps hue and saturation', () => {
    expect(invertLightness(255, 255, 255)).toEqual([0, 0, 0]);
    expect(invertLightness(0, 0, 0)).toEqual([255, 255, 255]);
    const red = invertLightness(255, 0, 0).map(Math.round);
    expect(red).toEqual([255, 0, 0]); // L = 0.5 stays 0.5: pure red stays pure red
    const darkBlue = invertLightness(0, 0, 128).map(Math.round);
    expect(darkBlue[2]).toBeGreaterThan(200);
    expect(darkBlue[0]).toBe(darkBlue[1]);
    expect(darkBlue[0]).toBeGreaterThan(100); // light blue, not cyan: hue kept
    const pngRed = invertLightness(220, 30, 30).map(Math.round);
    expect(pngRed[0]).toBeGreaterThan(pngRed[1] + 100);
    expect(pngRed[1]).toBe(pngRed[2]);
    const data = new Uint8ClampedArray([255, 255, 255, 255, 30, 30, 220, 255]);
    invertPixels(data, 'smart');
    expect(Array.from(data.slice(0, 4))).toEqual([0, 0, 0, 255]);
    expect(data[6]).toBeGreaterThan(data[4]);
  });

  it('sepia is a warm, light paper tone (gray luma times the paper colour)', () => {
    const data = new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 255, 255, 0, 0, 255]);
    invertPixels(data, 'sepia');
    expect(Array.from(data.slice(0, 3))).toEqual([245, 222, 178]); // 255 * 0.70 = 178.5 rounds to even
    expect(Array.from(data.slice(4, 7))).toEqual([0, 0, 0]);
    expect(data[8]).toBeGreaterThan(data[10]); // red block: warm gray, R > B
    expect(data[8]).toBeLessThan(120);
  });
});

describe('rasterizePages input validation (no canvas needed to fail)', () => {
  it('rejects empty, non-PDF and password-protected input with user-facing errors', async () => {
    await expect(rasterizePages(new Uint8Array())).rejects.toThrow(/empty/i);
    await expect(rasterizePages(toFile('not a pdf', 'x.pdf'))).rejects.toThrow(/not a PDF/i);
    await expect(rasterizePages(await makeEncryptedLookingPdf())).rejects.toThrow(/password/i);
  });

  it('rejects a page index outside the document before rendering', async () => {
    await expect(rasterizePages(await makeColorPdf(), { pages: [5] })).rejects.toThrow(/Page 6 does not exist/);
  });
});
