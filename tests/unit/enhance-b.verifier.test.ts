/**
 * Adversarial-verifier checks for group enhance-b (add-watermark, page-numbers).
 *
 * The auditor's rotated-page / offset-box findings use synthetic fixtures. These tests prove the
 * same defects are reachable with PDFs produced by THIS SITE's own tools (Rotate, Crop), i.e. the
 * very common "rotate, then number" / "crop, then number" pipelines.
 * They are expected to FAIL until addPageNumbers / addWatermark work in the visual page frame.
 */
import { describe, it, expect } from 'vitest';
import { addPageNumbers } from '@/app/lib/pdf/addPageNumbers';
import { addWatermark } from '@/app/lib/pdf/addWatermark';
import { rotatePages } from '@/app/lib/pdf/rotatePages';
import { cropPages } from '@/app/lib/pdf/cropPages';
import { makePdf, toFile } from '../helpers/fixtures';
import { findText, isInside } from './enhance-b.helpers';

const label = (n: number) => `Sheet ${'abcdefghij'[n - 1] ?? 'x'}`;
const NUM = /^\d+$/;

describe('enhance-b verifier - defects reachable through the site\'s own Rotate / Crop output', () => {
  it('VERIFY Rotate tool (90deg) -> Page Numbers: "bottom-center" number must be upright at the visual bottom centre', async () => {
    const rotated = await rotatePages(toFile(await makePdf({ pages: 2, label }), 'in.pdf'), { 2: 90 });
    const out = await addPageNumbers(toFile(rotated, 'rotated.pdf'), { position: 'bottom-center' });
    const hits = await findText(out, 1, (s) => NUM.test(s.trim()));
    expect(hits.length, 'number visible on the rotated page').toBe(1);
    expect(Math.abs(hits[0].cssAngle), 'upright for the reader').toBeLessThan(1);
    expect(Math.abs(hits[0].normCenter.x - 0.5)).toBeLessThan(0.03);
    expect(hits[0].normCenter.y).toBeGreaterThan(0.88);
  });

  it('VERIFY Crop tool (60pt margins) -> Page Numbers: the number must be visible inside the cropped page', async () => {
    const cropped = await cropPages(toFile(await makePdf({ pages: 1, label }), 'in.pdf'), {
      margins: { top: 60, right: 60, bottom: 60, left: 60 },
    });
    const out = await addPageNumbers(toFile(cropped, 'cropped.pdf'), { position: 'bottom-center' });
    // pdfjs drops glyphs outside the visible page box => "not found" == "not visible"
    const hits = await findText(out, 0, (s) => NUM.test(s.trim()));
    expect(hits.length, 'number visible inside the CropBox').toBe(1);
    expect(isInside(hits[0].bounds, hits[0].viewport)).toBe(true);
    expect(hits[0].normCenter.y).toBeGreaterThan(0.88);
  });

  it('VERIFY Crop tool (80pt margins) -> Add Watermark "bottom-left": the watermark must be visible inside the cropped page', async () => {
    const cropped = await cropPages(toFile(await makePdf({ pages: 1, label }), 'in.pdf'), {
      margins: { top: 80, right: 80, bottom: 80, left: 80 },
    });
    const out = await addWatermark(toFile(cropped, 'cropped.pdf'), {
      watermarks: [
        { id: 'w', type: 'text', text: 'WM', position: 'bottom-left', opacity: 30, rotation: 0, fontSize: 12, color: { r: 0.7, g: 0.7, b: 0.7 }, scale: 0.5 },
      ],
    });
    const hits = await findText(out, 0, (s) => s === 'WM');
    expect(hits.length, 'watermark visible inside the CropBox').toBe(1);
  });

  it('VERIFY Rotate tool (90deg) -> Add Watermark "top-left" upright: must be upright in the visual top-left corner', async () => {
    const rotated = await rotatePages(toFile(await makePdf({ pages: 1, label }), 'in.pdf'), { 1: 90 });
    const out = await addWatermark(toFile(rotated, 'rotated.pdf'), {
      watermarks: [
        { id: 'w', type: 'text', text: 'WATERMARK', position: 'top-left', opacity: 30, rotation: 0, fontSize: 20, color: { r: 0.7, g: 0.7, b: 0.7 }, scale: 0.5 },
      ],
    });
    const [hit] = await findText(out, 0, (s) => s.includes('WATERMARK'));
    expect(hit, 'watermark visible').toBeDefined();
    expect(Math.abs(hit.cssAngle)).toBeLessThan(1);
    expect(hit.normCenter.x).toBeCloseTo(0.1, 1);
    expect(hit.normCenter.y).toBeCloseTo(0.1, 1);
  });
});
