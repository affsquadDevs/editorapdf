/**
 * Verifier scratch checks for group enhance-b (add-watermark, page-numbers).
 * Writes output PDFs to VERIFY_OUT (if set) so they can be rasterised with pdftoppm for a visual check,
 * and probes a few things the auditor did not cover.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { PDFDocument, PDFName } from 'pdf-lib';
import { addWatermark, type WatermarkConfig } from '@/app/lib/pdf/addWatermark';
import { addPageNumbers } from '@/app/lib/pdf/addPageNumbers';
import { makePdf, makeOffsetBoxPdf, toFile, pageTexts } from '../helpers/fixtures';
import { findText } from './enhance-b.helpers';
import { cropPages } from '@/app/lib/pdf/cropPages';
import { rotatePages } from '@/app/lib/pdf/rotatePages';

const OUT = process.env.VERIFY_OUT;
const dump = (name: string, bytes: Uint8Array) => {
  if (OUT) fs.writeFileSync(path.join(OUT, name), bytes);
};

const uiDefault = (o: Partial<WatermarkConfig> = {}): WatermarkConfig => ({
  id: 'w1',
  type: 'text',
  text: 'WATERMARK',
  position: 'diagonal',
  opacity: 30,
  rotation: -45,
  fontSize: 48,
  color: { r: 0.7, g: 0.7, b: 0.7 },
  scale: 0.5,
  ...o,
});

describe('enhance-b verifier dumps', () => {
  it('default watermark on A4', async () => {
    const out = await addWatermark(toFile(await makePdf({ pages: 1 }), 'in.pdf'), { watermarks: [uiDefault({ opacity: 100, color: { r: 0.2, g: 0.2, b: 0.2 } })] });
    dump('wm-default.pdf', out);
    expect(out.length).toBeGreaterThan(0);
  });

  it('page numbers on /Rotate 90 page and offset-box page', async () => {
    const rot = await addPageNumbers(toFile(await makePdf({ pages: 1, rotations: [90] }), 'in.pdf'), { position: 'bottom-center' });
    dump('pn-rot90.pdf', rot);
    const off = await addPageNumbers(toFile(await makeOffsetBoxPdf(), 'in.pdf'), { position: 'bottom-center' });
    dump('pn-offset.pdf', off);
    expect(rot.length + off.length).toBeGreaterThan(0);
  });

  it('PROBE page-numbers: {total} and numbering', async () => {
    const out = await addPageNumbers(toFile(await makePdf({ pages: 3 }), 'in.pdf'), { position: 'bottom-center', startNumber: 5 });
    const texts = await pageTexts(out);
    console.log('[verify] pn texts', JSON.stringify(texts));
    expect(texts).toHaveLength(3);
  });

  it('PROBE page-numbers: running the tool twice / on a page with unbalanced q (content stream state leak)', async () => {
    // A page whose original content leaves a scaled CTM open (no matching Q) - common in the wild.
    const doc = await PDFDocument.create();
    const page = doc.addPage([595.28, 841.89]);
    const stream = doc.context.stream('q 0.5 0 0 0.5 100 100 cm BT /F1 12 Tf (x) Tj ET');
    page.node.set(PDFName.of('Contents'), doc.context.register(stream));
    const bytes = await doc.save();
    const out = await addPageNumbers(toFile(bytes, 'in.pdf'), { position: 'bottom-center' });
    dump('pn-unbalanced.pdf', out);
    const hits = await findText(out, 0, (s) => s.trim() === '1');
    console.log('[verify] pn on unbalanced-q page', JSON.stringify(hits.map((h) => ({ c: h.normCenter, fs: h.fontSize }))));
    expect(hits.length).toBe(1);
  });

  it('PROBE watermark: same unbalanced-q page', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([595.28, 841.89]);
    const stream = doc.context.stream('q 0.5 0 0 0.5 100 100 cm BT /F1 12 Tf (x) Tj ET');
    page.node.set(PDFName.of('Contents'), doc.context.register(stream));
    const bytes = await doc.save();
    const out = await addWatermark(toFile(bytes, 'in.pdf'), { watermarks: [uiDefault({ rotation: 0, position: 'center' })] });
    const hits = await findText(out, 0, (s) => s.includes('WATERMARK'));
    console.log('[verify] wm on unbalanced-q page', JSON.stringify(hits.map((h) => ({ c: h.normCenter, fs: h.fontSize }))));
    expect(hits.length).toBe(1);
  });

  it('PROBE chain: site Crop tool (50pt margins) -> page numbers: is the number visible?', async () => {
    const cropped = await cropPages(toFile(await makePdf({ pages: 1 }), 'in.pdf'), { margins: { top: 50, right: 50, bottom: 50, left: 50 } });
    const out = await addPageNumbers(toFile(cropped, 'c.pdf'), { position: 'bottom-center' });
    const hits = await findText(out, 0, (s) => s.trim() === '1');
    console.log('[verify] crop->pn visible runs', hits.length);
    const wm = await addWatermark(toFile(cropped, 'c.pdf'), { watermarks: [uiDefault({ rotation: 0, position: 'bottom-left', fontSize: 12, text: 'WM' })] });
    const wmHits = await findText(wm, 0, (s) => s === 'WM');
    console.log('[verify] crop->wm bottom-left', JSON.stringify(wmHits.map((h) => h.normCenter)));
  });

  it('PROBE chain: site Rotate tool (90) -> page numbers', async () => {
    const rotated = await rotatePages(toFile(await makePdf({ pages: 1 }), 'in.pdf'), { 1: 90 });
    const out = await addPageNumbers(toFile(rotated, 'r.pdf'), { position: 'bottom-center' });
    const hits = await findText(out, 0, (s) => s.trim() === '1');
    console.log('[verify] rotate->pn', JSON.stringify(hits.map((h) => ({ c: h.normCenter, a: h.cssAngle }))));
  });
});
