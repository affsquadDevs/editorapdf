import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser } from 'playwright-core';
import sharp from 'sharp';
import { PDFDocument, PDFName, PDFDict, PDFRawStream, PDFArray, PDFNumber, decodePDFRawStream } from 'pdf-lib';
import { launchBrowser, ToolSession, type UploadFile } from '../helpers/browser';
import { makePng, makeJpeg, makeWebp, loadPdf } from '../helpers/fixtures';

let browser: Browser;
beforeAll(async () => { browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); });

// ───────────────────────── local helpers ─────────────────────────

/** ToolSession.open waits for "networkidle"; with ad scripts + a busy shared server that can time out. */
async function openTool(toolId = 'images-to-pdf'): Promise<ToolSession> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await ToolSession.open(browser, toolId);
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr;
}

type M = [number, number, number, number, number, number];
const mul = (m: M, ctm: M): M => [
  m[0] * ctm[0] + m[1] * ctm[2],
  m[0] * ctm[1] + m[1] * ctm[3],
  m[2] * ctm[0] + m[3] * ctm[2],
  m[2] * ctm[1] + m[3] * ctm[3],
  m[4] * ctm[0] + m[5] * ctm[2] + ctm[4],
  m[4] * ctm[1] + m[5] * ctm[3] + ctm[5],
];

function contentOf(doc: PDFDocument, pageIndex: number): string {
  const contents = doc.getPage(pageIndex).node.Contents();
  const streams: PDFRawStream[] = [];
  if (contents instanceof PDFArray) {
    for (let i = 0; i < contents.size(); i++) streams.push(doc.context.lookup(contents.get(i)) as PDFRawStream);
  } else if (contents) {
    streams.push(contents as unknown as PDFRawStream);
  }
  return streams.map((s) => Buffer.from(decodePDFRawStream(s).decode()).toString('latin1')).join('\n');
}

/** Bounding box (page space) of every image `Do` on the page. */
function drawnImages(doc: PDFDocument, pageIndex: number) {
  const tokens = contentOf(doc, pageIndex).split(/\s+/).filter(Boolean);
  const stack: M[] = [];
  let ctm: M = [1, 0, 0, 1, 0, 0];
  const out: Array<{ x: number; y: number; width: number; height: number }> = [];
  const operands: string[] = [];
  for (const t of tokens) {
    if (t === 'q') { stack.push(ctm); operands.length = 0; continue; }
    if (t === 'Q') { ctm = stack.pop() ?? ctm; operands.length = 0; continue; }
    if (t === 'cm') { ctm = mul(operands.slice(-6).map(Number) as M, ctm); operands.length = 0; continue; }
    if (t === 'Do') {
      const xs = [ctm[4], ctm[0] + ctm[4], ctm[2] + ctm[4], ctm[0] + ctm[2] + ctm[4]];
      const ys = [ctm[5], ctm[1] + ctm[5], ctm[3] + ctm[5], ctm[1] + ctm[3] + ctm[5]];
      out.push({ x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) });
      operands.length = 0;
      continue;
    }
    if (/^[A-Za-z*'"]+$/.test(t)) { operands.length = 0; continue; }
    operands.push(t);
  }
  return out;
}

function pageXObjects(doc: PDFDocument, pageIndex: number) {
  const xo = doc.getPage(pageIndex).node.Resources()?.lookupMaybe(PDFName.of('XObject'), PDFDict);
  if (!xo) return [];
  return xo.entries().map(([, ref]) => {
    const d = (doc.context.lookup(ref) as PDFRawStream).dict;
    return {
      width: (d.lookup(PDFName.of('Width')) as PDFNumber).asNumber(),
      height: (d.lookup(PDFName.of('Height')) as PDFNumber).asNumber(),
      filter: String(d.get(PDFName.of('Filter'))),
    };
  });
}

/** 24-bit uncompressed BMP (sharp cannot write BMP). */
function makeBmp(width: number, height: number, [r, g, b]: [number, number, number]): Uint8Array {
  const rowSize = Math.ceil((width * 3) / 4) * 4;
  const dataSize = rowSize * height;
  const buf = Buffer.alloc(54 + dataSize);
  buf.write('BM', 0, 'latin1');
  buf.writeUInt32LE(54 + dataSize, 2);
  buf.writeUInt32LE(54, 10);
  buf.writeUInt32LE(40, 14);
  buf.writeInt32LE(width, 18);
  buf.writeInt32LE(height, 22);
  buf.writeUInt16LE(1, 26);
  buf.writeUInt16LE(24, 28);
  buf.writeUInt32LE(dataSize, 34);
  buf.writeInt32LE(2835, 38);
  buf.writeInt32LE(2835, 42);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const o = 54 + y * rowSize + x * 3;
      buf[o] = b; buf[o + 1] = g; buf[o + 2] = r;
    }
  }
  return new Uint8Array(buf);
}

async function makeGif(width: number, height: number): Promise<Uint8Array> {
  return new Uint8Array(
    await sharp({ create: { width, height, channels: 3, background: { r: 250, g: 180, b: 0 } } }).gif().toBuffer(),
  );
}

const img = (name: string, mimeType: string, bytes: Uint8Array): UploadFile => ({ name, mimeType, bytes });

async function createPdf(s: ToolSession) {
  await s.run();
  return s.waitForResult(120_000);
}

// ───────────────────────── tests ─────────────────────────

describe('images-to-pdf tool page', () => {
  it('PNG + JPEG + WebP -> 3-page PDF in upload order, named <first>_combined.pdf', async () => {
    const s = await openTool();
    await s.upload([
      img('one.png', 'image/png', await makePng(120, 80)),
      img('two.jpg', 'image/jpeg', await makeJpeg(100, 50)),
      img('three.webp', 'image/webp', await makeWebp(60, 90)),
    ]);
    expect(await createPdf(s)).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(files).toHaveLength(1);
    expect(files[0].filename).toBe('one_combined.pdf');
    const doc = await loadPdf(files[0].bytes);
    expect(doc.getPageCount()).toBe(3);
    expect(pageXObjects(doc, 0)).toMatchObject([{ width: 120, height: 80 }]);
    expect(pageXObjects(doc, 1)).toMatchObject([{ width: 100, height: 50, filter: '/DCTDecode' }]);
    // WebP is rasterised to PNG via <canvas> before embedding
    expect(pageXObjects(doc, 2)).toMatchObject([{ width: 60, height: 90 }]);
    for (let i = 0; i < 3; i++) {
      const [d] = drawnImages(doc, i);
      expect(d.x).toBeGreaterThanOrEqual(0);
      expect(d.y).toBeGreaterThanOrEqual(0);
      expect(d.x + d.width).toBeLessThanOrEqual(doc.getPage(i).getWidth() + 0.01);
      expect(d.y + d.height).toBeLessThanOrEqual(doc.getPage(i).getHeight() + 0.01);
    }
    expect(s.pageErrors).toEqual([]);
    await s.close();
  });

  it('a single image is enough and is named <image>.pdf', async () => {
    const s = await openTool();
    await s.upload([img('Фото.JPG', 'image/jpeg', await makeJpeg(300, 200))]);
    expect(await createPdf(s)).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(files[0].filename).toBe('Фото.pdf');
    expect((await loadPdf(files[0].bytes)).getPageCount()).toBe(1);
    await s.close();
  });

  it('files added in a second batch are appended after the first batch', async () => {
    const s = await openTool();
    await s.upload([img('a.png', 'image/png', await makePng(111, 50))]);
    await s.upload([img('b.png', 'image/png', await makePng(50, 111))]);
    expect(await createPdf(s)).toEqual({ status: 'complete' });
    const doc = await loadPdf((await s.download())[0].bytes);
    expect(doc.getPageCount()).toBe(2);
    expect(pageXObjects(doc, 0)[0]).toMatchObject({ width: 111, height: 50 });
    expect(pageXObjects(doc, 1)[0]).toMatchObject({ width: 50, height: 111 });
    await s.close();
  });

  it('removing an image before converting drops it from the PDF', async () => {
    const s = await openTool();
    await s.upload([
      img('a.png', 'image/png', await makePng(111, 50)),
      img('b.png', 'image/png', await makePng(50, 111)),
      img('c.png', 'image/png', await makePng(70, 70)),
    ]);
    await s.page.locator('button[title="Remove file"]').nth(1).click({ force: true });
    await expect.poll(() => s.page.locator('button[title="Remove file"]').count()).toBe(2);
    expect(await createPdf(s)).toEqual({ status: 'complete' });
    const doc = await loadPdf((await s.download())[0].bytes);
    expect(doc.getPageCount()).toBe(2);
    expect(pageXObjects(doc, 0)[0]).toMatchObject({ width: 111, height: 50 });
    expect(pageXObjects(doc, 1)[0]).toMatchObject({ width: 70, height: 70 });
    await s.close();
  });

  it('GIF (advertised: "Supports PNG, JPEG, WebP, GIF, and BMP") converts to a 1-page PDF', async () => {
    const s = await openTool();
    await s.upload([img('anim.gif', 'image/gif', await makeGif(90, 60))]);
    const r = await createPdf(s);
    expect(r, JSON.stringify(r)).toEqual({ status: 'complete' });
    const doc = await loadPdf((await s.download())[0].bytes);
    expect(pageXObjects(doc, 0)[0]).toMatchObject({ width: 90, height: 60 });
    await s.close();
  });

  it('BMP (advertised: "Supports PNG, JPEG, WebP, GIF, and BMP") converts to a 1-page PDF', async () => {
    const s = await openTool();
    await s.upload([img('scan.bmp', 'image/bmp', makeBmp(90, 60, [0, 120, 255]))]);
    const r = await createPdf(s);
    expect(r, JSON.stringify(r)).toEqual({ status: 'complete' });
    const doc = await loadPdf((await s.download())[0].bytes);
    expect(pageXObjects(doc, 0)[0]).toMatchObject({ width: 90, height: 60 });
    await s.close();
  });

  it('"Drag to reorder": dragging the 2nd image above the 1st changes the page order', async () => {
    const s = await openTool();
    await s.upload([
      img('first.png', 'image/png', await makePng(111, 50)),
      img('second.png', 'image/png', await makePng(50, 111)),
    ]);
    const rows = s.page.locator('div.group:has(button[title="Remove file"])');
    await expect.poll(() => rows.count()).toBe(2);
    const handle = rows.nth(1).locator('[title="Drag to reorder"]');
    expect(await handle.count(), 'the UI shows a drag handle').toBe(1);
    // real mouse drag (works for pointer-event based DnD) ...
    const from = await handle.boundingBox();
    const to = await rows.nth(0).boundingBox();
    await s.page.mouse.move(from!.x + from!.width / 2, from!.y + from!.height / 2);
    await s.page.mouse.down();
    await s.page.mouse.move(to!.x + to!.width / 2, to!.y + 2, { steps: 12 });
    await s.page.mouse.up();
    await s.page.waitForTimeout(300);
    // ... and an HTML5 drag as a second attempt - ONLY if the first attempt did not reorder,
    // otherwise a working implementation would be dragged straight back to the original order.
    let order = await rows.locator('p.truncate').allTextContents();
    if (order[0] === 'first.png') {
      await rows.nth(1).dragTo(rows.nth(0), { targetPosition: { x: 20, y: 2 } }).catch(() => undefined);
      await s.page.waitForTimeout(300);
      order = await rows.locator('p.truncate').allTextContents();
    }
    expect(order, 'file list order after dragging').toEqual(['second.png', 'first.png']);
    // The new list order must also be the page order of the PDF (second.png is 50x111, first.png 111x50).
    expect(await createPdf(s)).toEqual({ status: 'complete' });
    const doc = await loadPdf((await s.download())[0].bytes);
    expect(doc.getPageCount()).toBe(2);
    expect(pageXObjects(doc, 0)[0]).toMatchObject({ width: 50, height: 111 });
    expect(pageXObjects(doc, 1)[0]).toMatchObject({ width: 111, height: 50 });
    await s.close();
  });

  it('phone photo with EXIF orientation 6 comes out upright (portrait), not sideways', async () => {
    // Raw pixels are 400x200 landscape: left half red, right half blue. Orientation=6 means "rotate 90deg CW to display",
    // i.e. every viewer shows a 200x400 portrait picture with red on top.
    const left = await sharp({ create: { width: 200, height: 200, channels: 3, background: { r: 255, g: 0, b: 0 } } }).png().toBuffer();
    const raw = await sharp({ create: { width: 400, height: 200, channels: 3, background: { r: 0, g: 0, b: 255 } } })
      .composite([{ input: left, left: 0, top: 0 }])
      .jpeg({ quality: 95 })
      .withMetadata({ orientation: 6 })
      .toBuffer();
    expect((await sharp(raw).metadata()).orientation).toBe(6);

    const s = await openTool();
    await s.upload([img('IMG_0001.jpg', 'image/jpeg', new Uint8Array(raw))]);
    expect(await createPdf(s)).toEqual({ status: 'complete' });
    const pdfBytes = (await s.download())[0].bytes;
    await s.close();

    const doc = await loadPdf(pdfBytes);
    const [d] = drawnImages(doc, 0);
    expect(
      d.height > d.width,
      `image drawn ${Math.round(d.width)}x${Math.round(d.height)}pt (landscape) - EXIF orientation ignored`,
    ).toBe(true);

    // Pixel check through the real renderer: top of the picture must be red, bottom blue.
    const r = await openTool('pdf-to-images');
    await r.upload([{ name: 'photo.pdf', mimeType: 'application/pdf', bytes: pdfBytes }]);
    await r.run();
    expect(await r.waitForResult()).toEqual({ status: 'complete' });
    const pngBytes = (await r.download())[0].bytes;
    await r.close();
    const scale = 2;
    const cx = Math.round((d.x + d.width / 2) * scale);
    const pageH = doc.getPage(0).getHeight();
    const topY = Math.round((pageH - (d.y + d.height * 0.9)) * scale);
    const bottomY = Math.round((pageH - (d.y + d.height * 0.1)) * scale);
    const px = async (x: number, y: number) => {
      const { data } = await sharp(Buffer.from(pngBytes)).removeAlpha().extract({ left: x, top: y, width: 1, height: 1 }).raw().toBuffer({ resolveWithObject: true });
      return [data[0], data[1], data[2]];
    };
    const top = await px(cx, topY);
    const bottom = await px(cx, bottomY);
    expect(top[0] > 200 && top[2] < 60, `top pixel ${top}`).toBe(true);
    expect(bottom[2] > 200 && bottom[0] < 60, `bottom pixel ${bottom}`).toBe(true);
  });

  it('image whose extension lies about its content (JPEG bytes in "photo.png") still converts', async () => {
    const s = await openTool();
    await s.upload([img('photo.png', 'image/png', await makeJpeg(80, 60))]);
    const r = await createPdf(s);
    expect(r, JSON.stringify(r)).toEqual({ status: 'complete' });
    await s.close();
  });

  it('non-image upload is refused with a message that names the file', async () => {
    const s = await openTool();
    await s.upload([img('notes.txt', 'text/plain', new TextEncoder().encode('hello'))]);
    // Either the upload gate refuses it right away, or the conversion fails - both must name the file.
    const atUpload = await s.page
      .locator('div[class*="border-error-500"] p[class*="text-error-400"]')
      .first()
      .waitFor({ state: 'visible', timeout: 5_000 })
      .then(() => s.errorText())
      .catch(() => null);
    if (atUpload) {
      expect(atUpload).toContain('notes.txt');
    } else {
      const r = await createPdf(s);
      expect(r.status).toBe('error');
      if (r.status === 'error') expect(r.message).toContain('notes.txt');
    }
    await s.close();
  });

  it('corrupt PNG -> readable error, and the good files can still be converted after removing it', async () => {
    const s = await openTool();
    await s.upload([
      img('good.png', 'image/png', await makePng(64, 64)),
      img('bad.png', 'image/png', new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4])),
    ]);
    const r = await createPdf(s);
    expect(r.status).toBe('error');
    if (r.status === 'error') expect(r.message).toContain('bad.png');
    await s.page.locator('button[title="Remove file"]').nth(1).click({ force: true });
    await expect.poll(() => s.page.locator('button[title="Remove file"]').count()).toBe(1);
    expect(await createPdf(s)).toEqual({ status: 'complete' });
    expect((await loadPdf((await s.download())[0].bytes)).getPageCount()).toBe(1);
    await s.close();
  });

  it('after removing an image the hidden <input type=file> is cleared, so re-picking the SAME file fires a change event', async () => {
    // Chrome only fires "change" when the selection differs from input.files. ToolView never clears input.value,
    // so "remove photo.png -> Choose Files -> photo.png again" does nothing for a real user.
    const s = await openTool();
    await s.upload([img('photo.png', 'image/png', await makePng(64, 64))]);
    await s.page.locator('button[title="Remove file"]').first().click({ force: true });
    await expect.poll(() => s.page.locator('button[title="Remove file"]').count()).toBe(0);
    const stale = await s.page.locator('#tool-file-input-images-to-pdf').evaluate((el) => (el as HTMLInputElement).files?.length ?? 0);
    expect(stale, 'file input still references the removed file').toBe(0);
    await s.close();
  });

  it('Start Over clears the previous images', async () => {
    const s = await openTool();
    await s.upload([img('a.png', 'image/png', await makePng(64, 64)), img('b.png', 'image/png', await makePng(64, 64))]);
    expect(await createPdf(s)).toEqual({ status: 'complete' });
    await s.page.getByRole('button', { name: 'Start Over' }).click();
    await s.upload([img('z.jpg', 'image/jpeg', await makeJpeg(64, 64))]);
    expect(await createPdf(s)).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(files[0].filename).toBe('z.pdf');
    expect((await loadPdf(files[0].bytes)).getPageCount()).toBe(1);
    await s.close();
  });

  it('12-megapixel photo (JPEG) converts in reasonable time', async () => {
    const big = await sharp({
      create: { width: 4000, height: 3000, channels: 3, noise: { type: 'gaussian', mean: 128, sigma: 40 }, background: { r: 0, g: 0, b: 0 } } as any,
    }).jpeg({ quality: 80 }).toBuffer();
    const s = await openTool();
    await s.upload([img('big.jpg', 'image/jpeg', new Uint8Array(big))]);
    const t0 = Date.now();
    expect(await createPdf(s)).toEqual({ status: 'complete' });
    expect(Date.now() - t0).toBeLessThan(30_000);
    const doc = await loadPdf((await s.download(3000))[0].bytes);
    expect(pageXObjects(doc, 0)[0]).toMatchObject({ width: 4000, height: 3000 });
    await s.close();
  });

  it('"Move up" / "Move down" buttons reorder without drag-and-drop (touch fallback) and the PDF follows', async () => {
    const s = await openTool();
    await s.upload([
      img('first.png', 'image/png', await makePng(111, 50)),
      img('second.png', 'image/png', await makePng(50, 111)),
      img('third.png', 'image/png', await makePng(70, 70)),
    ]);
    const rows = s.page.locator('div.group:has(button[title="Remove file"])');
    await expect.poll(() => rows.count()).toBe(3);
    await rows.nth(2).locator('button[title="Move up"]').click({ force: true });
    await rows.nth(0).locator('button[title="Move down"]').click({ force: true });
    await expect.poll(() => rows.locator('p.truncate').allTextContents()).toEqual(['third.png', 'first.png', 'second.png']);
    expect(await createPdf(s)).toEqual({ status: 'complete' });
    const doc = await loadPdf((await s.download())[0].bytes);
    expect(pageXObjects(doc, 0)[0]).toMatchObject({ width: 70, height: 70 });
    expect(pageXObjects(doc, 1)[0]).toMatchObject({ width: 111, height: 50 });
    expect(pageXObjects(doc, 2)[0]).toMatchObject({ width: 50, height: 111 });
    await s.close();
  });

  it('lossy WebP (no alpha) is embedded as JPEG, lossless/alpha WebP as PNG (SMask kept)', async () => {
    const lossy = await sharp({ create: { width: 40, height: 30, channels: 3, background: { r: 0, g: 100, b: 200 } } }).webp({ quality: 80 }).toBuffer();
    const alpha = await sharp({ create: { width: 40, height: 30, channels: 4, background: { r: 0, g: 100, b: 200, alpha: 0.5 } } }).webp({ lossless: true }).toBuffer();
    const s = await openTool();
    await s.upload([img('lossy.webp', 'image/webp', new Uint8Array(lossy)), img('alpha.webp', 'image/webp', new Uint8Array(alpha))]);
    expect(await createPdf(s)).toEqual({ status: 'complete' });
    const doc = await loadPdf((await s.download())[0].bytes);
    expect(pageXObjects(doc, 0)[0]).toMatchObject({ width: 40, height: 30, filter: '/DCTDecode' });
    expect(pageXObjects(doc, 1)[0]).toMatchObject({ width: 40, height: 30, filter: '/FlateDecode' });
    await s.close();
  });
});
