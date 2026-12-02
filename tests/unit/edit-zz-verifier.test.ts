/**
 * Verifier additions for the editor audit (adversarial verification pass): defects of
 * app/lib/pdf/exportPdf.ts that the first audit did not file.
 * Tests whose name starts with "BUG:" encode the expected behaviour and FAIL on the current code.
 */
import { describe, it, expect } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { exportPdf } from '@/app/lib/pdf/exportPdf';
import type { PdfPage } from '@/app/store/pdfStore';
import { makeJpeg, makePdf, makePng, toFile, loadPdf, pageTexts } from '../helpers/fixtures';
import { imageXObjectCount, placedTexts, placedBoxes, pdfjs } from './edit-helpers';

describe('exportPdf - shared resources', () => {
  it('BUG: a font/image shared by all pages is exported ONCE (copyPages is called per page with a fresh object copier, so it is duplicated for every page and the file balloons)', async () => {
    const doc = await PDFDocument.create();
    const logo = await doc.embedJpg(await makeJpeg(600, 400));
    const pageCount = 20;
    for (let i = 0; i < pageCount; i++) {
      const p = doc.addPage([595, 842]);
      p.drawImage(logo, { x: 50, y: 600, width: 200, height: 133 });
      p.drawText(`Page ${i + 1}`, { x: 50, y: 500 });
    }
    const src = await doc.save();
    expect(imageXObjectCount(await loadPdf(src))).toBe(1);

    const pages: PdfPage[] = Array.from({ length: pageCount }, (_, i) => ({
      id: `page-${i}`,
      index: i,
      rotation: 0,
      deleted: false,
      overlays: [],
      images: [],
      shapes: [],
      width: 595,
      height: 842,
    }));
    const out = await exportPdf(toFile(src, 'letterhead.pdf'), pages);
    expect((await pageTexts(out)).length).toBe(pageCount);
    // nothing was edited: the letterhead image must still exist once, and the file must not multiply in size
    expect(imageXObjectCount(await loadPdf(out)), 'copies of the shared image in the export').toBe(1);
    expect(out.length, `source ${src.length} bytes -> export ${out.length} bytes`).toBeLessThan(src.length * 2);
  });
});

/** What UploadArea stores for each page: pdf.js viewport size at scale 1. */
async function storePagesFor(bytes: Uint8Array): Promise<PdfPage[]> {
  const lib = await pdfjs();
  const doc = await lib.getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
  const pages: PdfPage[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const vp = (await doc.getPage(i)).getViewport({ scale: 1 });
    pages.push({ id: `page-${i - 1}`, index: i - 1, rotation: 0, deleted: false, overlays: [], images: [], shapes: [], width: vp.width, height: vp.height });
  }
  await doc.destroy();
  return pages;
}

describe('exportPdf - source /Rotate 270 (the first audit only pinned 90 and 180)', () => {
  it('BUG: text + image on a /Rotate 270 source page land where the user placed them, upright', async () => {
    const src = await makePdf({ pages: 1, rotations: [270] });
    const pages = await storePagesFor(src);
    pages[0].overlays.push({ id: 'overlay-1', pageId: pages[0].id, x: 0.1, y: 0.1, text: 'Stamp', fontSize: 16, color: '#000000', fontFamily: 'Helvetica' });
    const png = `data:image/png;base64,${Buffer.from(await makePng(200, 100)).toString('base64')}`;
    pages[0].images.push({ id: 'image-1', pageId: pages[0].id, x: 0.6, y: 0.7, width: 0.2, height: 0.1, dataUrl: png });
    const out = await exportPdf(toFile(src, 'a.pdf'), pages);

    const t = (await placedTexts(out)).find((i) => i.str === 'Stamp')!;
    expect(t).toBeDefined();
    expect(t.vx / t.viewport.width).toBeGreaterThan(0.09);
    expect(t.vx / t.viewport.width).toBeLessThan(0.13);
    expect(t.vy / t.viewport.height).toBeGreaterThan(0.1);
    expect(t.vy / t.viewport.height).toBeLessThan(0.16);
    expect(t.dirX).toBeCloseTo(1, 1);

    const img = (await placedBoxes(out)).find((b) => b.kind === 'image')!;
    expect(img).toBeDefined();
    expect(img.left / img.viewport.width).toBeCloseTo(0.6, 2);
    expect(img.top / img.viewport.height).toBeCloseTo(0.7, 2);
    expect(img.width / img.viewport.width).toBeCloseTo(0.2, 2);
    expect(img.height / img.viewport.height).toBeCloseTo(0.1, 2);
    // the image must be upright in the VIEW: its x-axis (bottom-left -> bottom-right) points right on screen
    const [bl, br] = img.points;
    expect(br[0] - bl[0]).toBeGreaterThan(0);
    expect(Math.abs(br[1] - bl[1])).toBeLessThan(1);
  });
});
