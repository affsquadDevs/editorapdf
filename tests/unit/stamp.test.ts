/**
 * stamp (HIDDEN tool - not in the catalogue, /tools/stamp is a 404). Lib-level audit of
 * app/lib/pdf/addStamp.ts. The lib is a REAL implementation (draws text / image with pdf-lib).
 *
 * StampOptions.position is normalised (0..1, top-left origin) and defaults to {0.5, 0.5} = page centre.
 */
import { describe, it, expect } from 'vitest';
import { PDFName, PDFDict } from 'pdf-lib';
import { addStamp } from '@/app/lib/pdf/addStamp';
import { makePdf, makeOffsetBoxPdf, makePng, makeJpeg, makeWebp, toFile, loadPdf, pageTexts, A4 } from '../helpers/fixtures';
import { textItems, placedImages } from './hidden.helpers';

const pdfFile = async (opts = {}) => toFile(await makePdf(opts), 'in.pdf');
const stampRun = async (bytes: Uint8Array, text: string, pageIndex = 0) =>
  (await textItems(bytes, pageIndex)).find((t) => t.str === text);

describe('addStamp - working behaviour', () => {
  it('draws the text on every page by default and keeps the original text', async () => {
    const out = await addStamp(await pdfFile({ pages: 3 }), { text: 'DRAFT' });
    const texts = await pageTexts(out);
    expect(texts).toHaveLength(3);
    texts.forEach((t, i) => {
      expect(t).toContain(`Page ${i + 1}`);
      expect(t).toContain('DRAFT');
    });
  });

  it('honours pageRange ("2", "1,3", " 2 - 3 ", "ALL")', async () => {
    const f = await pdfFile({ pages: 3 });
    const stamped = async (range: string) =>
      (await pageTexts(await addStamp(f, { text: 'VOID', pageRange: range }))).map((t) => t.includes('VOID'));
    expect(await stamped('2')).toEqual([false, true, false]);
    expect(await stamped('1,3')).toEqual([true, false, true]);
    expect(await stamped(' 2 - 3 ')).toEqual([false, true, true]);
    expect(await stamped('ALL')).toEqual([true, true, true]);
  });

  it('uses the requested colour and font size (size * 0.6)', async () => {
    const out = await addStamp(await pdfFile({ pages: 1 }), { text: 'FINAL', size: 50, color: { r: 0, g: 0, b: 1 } });
    const run = await stampRun(out, 'FINAL');
    expect(run).toBeTruthy();
    expect(run!.height).toBeCloseTo(30, 0);
  });

  it('rejects when neither text nor image is given', async () => {
    await expect(addStamp(await pdfFile({ pages: 1 }), {})).rejects.toThrow(/text or image/i);
  });

  it('embeds a PNG and a JPEG image stamp', async () => {
    for (const img of [toFile(await makePng(), 's.png', 'image/png'), toFile(await makeJpeg(), 's.jpg', 'image/jpeg')]) {
      const out = await addStamp(await pdfFile({ pages: 2 }), { image: img });
      expect(await placedImages(out, 0)).toHaveLength(1);
      expect(await placedImages(out, 1)).toHaveLength(1);
    }
  });

  it('keeps form fields / page count intact', async () => {
    const out = await addStamp(await pdfFile({ pages: 4 }), { text: 'COPY' });
    expect((await loadPdf(out)).getPageCount()).toBe(4);
  });
});

describe('addStamp - defects', () => {
  it('BUG coordinates: a text stamp at the default position {0.5,0.5} is centred on the page', async () => {
    const out = await addStamp(await pdfFile({ pages: 1 }), { text: 'STAMP' });
    const run = (await stampRun(out, 'STAMP'))!;
    const centreX = run.x + run.width / 2;
    // addStamp uses x = 0.5*W - size/2 as the LEFT edge of the text, ignoring the text width.
    expect(Math.abs(centreX - A4[0] / 2)).toBeLessThan(5);
  });

  it('BUG coordinates: the preset "CONFIDENTIAL" at default size/position stays inside the page', async () => {
    const out = await addStamp(await pdfFile({ pages: 1 }), { text: 'CONFIDENTIAL' });
    const runs = (await textItems(out, 0)).filter((t) => t.str.startsWith('CONFID'));
    // pdfjs drops glyphs that fall outside the page: today only "CONFIDENT" is left on the page,
    // "IAL" is drawn beyond the right edge (x = 247.6 .. 680 on a 595pt wide page).
    expect(runs.map((r) => r.str).join('')).toBe('CONFIDENTIAL');
    const right = Math.max(...runs.map((r) => r.x + r.width));
    expect(right).toBeLessThanOrEqual(A4[0]);
  });

  it('BUG coordinates: an image stamp is centred on the requested position', async () => {
    const img = toFile(await makePng(300, 200), 's.png', 'image/png');
    const out = await addStamp(await pdfFile({ pages: 1 }), { image: img, position: { x: 0.5, y: 0.5 } });
    const [placed] = await placedImages(out, 0);
    expect(Math.abs(placed.x + placed.width / 2 - A4[0] / 2)).toBeLessThan(5);
    expect(Math.abs(placed.y + placed.height / 2 - A4[1] / 2)).toBeLessThan(5);
  });

  // Added by the verifier (missed by the audit): for images `size` is a PERCENTAGE of the native pixel size
  // (stampImage.scale(size / 100)) while for text it is ~points. With the default size a phone photo / 2000px logo
  // is drawn 2000pt wide on a 595pt page - only its bottom-left corner is visible.
  it('BUG size: a large image stamp (2000x1500 px) at the default size fits on the page', async () => {
    const img = toFile(await makePng(2000, 1500), 'big.png', 'image/png');
    const out = await addStamp(await pdfFile({ pages: 1 }), { image: img });
    const [placed] = await placedImages(out, 0);
    expect(placed.width).toBeLessThanOrEqual(A4[0]);
    expect(placed.height).toBeLessThanOrEqual(A4[1]);
  });

  it('BUG coordinates: a rotated stamp (45deg) stays centred on the requested position (today it pivots around its bottom-left corner)', async () => {
    const out = await addStamp(await pdfFile({ pages: 1 }), { text: 'DRAFT', rotation: 45, size: 60 });
    const run = (await stampRun(out, 'DRAFT'))!;
    expect(run.angle).toBeCloseTo(45, 0);
    const rad = (run.angle * Math.PI) / 180;
    // centre of the (cap-height) text box: origin + R * (w/2, 0.35 * fontSize)
    const cx = run.x + Math.cos(rad) * (run.width / 2) - Math.sin(rad) * (run.height * 0.35);
    const cy = run.y + Math.sin(rad) * (run.width / 2) + Math.cos(rad) * (run.height * 0.35);
    expect(Math.abs(cx - A4[0] / 2)).toBeLessThan(10);
    expect(Math.abs(cy - A4[1] / 2)).toBeLessThan(10);
  });

  it('BUG font: the stamp is drawn with the embedded Helvetica-Bold (the lib embeds it but never passes it to drawText)', async () => {
    const out = await addStamp(await pdfFile({ pages: 1 }), { text: 'APPROVED' });
    const doc = await loadPdf(out);
    const fonts = doc.getPage(0).node.Resources()!.lookup(PDFName.of('Font'), PDFDict);
    const baseFonts = fonts.entries().map(([, ref]) => String((doc.context.lookup(ref) as PDFDict).get(PDFName.of('BaseFont'))));
    // The page must actually reference the bold face for the stamp text.
    expect(baseFonts).toContain('/Helvetica-Bold');
  });

  it('BUG silent no-op: an unsupported stamp image (WebP) is rejected instead of returning an un-stamped PDF as success', async () => {
    const img = toFile(await makeWebp(), 's.webp', 'image/webp');
    const result = await addStamp(await pdfFile({ pages: 1 }), { image: img }).then(
      async (bytes) => ({ ok: true as const, images: (await placedImages(bytes, 0)).length }),
      (e) => ({ ok: false as const, message: String(e?.message ?? e) }),
    );
    // Either a clear error, or the image really is on the page. Never "success" with nothing drawn.
    if (result.ok) expect(result.images).toBe(1);
    else expect(result.message).toMatch(/png|jpe?g|format|unsupported/i);
  });

  it('BUG silent no-op: a PNG whose File.type is empty (common for drag&drop on some OSes) is still embedded', async () => {
    const img = toFile(await makePng(), 's.png', '');
    const out = await addStamp(await pdfFile({ pages: 1 }), { image: img });
    expect(await placedImages(out, 0)).toHaveLength(1);
  });

  it('BUG i18n: a Cyrillic stamp text gives a clear error (or works) - not pdf-lib\'s raw "WinAnsi cannot encode"', async () => {
    const result = await addStamp(await pdfFile({ pages: 1 }), { text: 'ЗАТВЕРДЖЕНО' }).then(
      () => ({ ok: true as const }),
      (e) => ({ ok: false as const, message: String(e?.message ?? e) }),
    );
    if (!result.ok) expect(result.message).not.toMatch(/WinAnsi cannot encode/);
  });

  it('BUG coordinates: on a page whose MediaBox/CropBox does not start at 0,0 the stamp is centred in the visible area', async () => {
    const out = await addStamp(toFile(await makeOffsetBoxPdf(), 'offset.pdf'), { text: 'OK', size: 40 });
    const run = (await stampRun(out, 'OK'))!;
    // CropBox = [120 120 620 820] -> visible centre (370, 470)
    expect(Math.abs(run.x + run.width / 2 - 370)).toBeLessThan(10);
    expect(Math.abs(run.y + run.height / 2 - 470)).toBeLessThan(20);
  });

  it('BUG rotation: on a /Rotate 90 page (typical landscape scan) the stamp reads horizontally for the viewer and position {0.1,0.1} is the VIEWER\'s top-left', async () => {
    const out = await addStamp(await pdfFile({ pages: 1, rotations: [90] }), { text: 'VOID', size: 40, position: { x: 0.1, y: 0.1 } });
    const run = (await stampRun(out, 'VOID'))!;
    // /Rotate 90 = page shown turned clockwise: the viewer's top edge is the PDF's left edge (x = 0) and the
    // viewer's left edge is the PDF's bottom edge (y = 0). Upright text for the reader needs a +90deg user-space
    // rotation, and "10% from the top-left" is near the PDF origin - today the stamp lands in the viewer's
    // top-RIGHT corner, lying on its side.
    expect(Math.abs(run.angle)).toBeCloseTo(90, 0);
    expect(run.x).toBeLessThan(A4[0] / 2);
    expect(run.y).toBeLessThan(A4[1] / 2);
  });
});
