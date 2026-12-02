import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser } from 'playwright-core';
import JSZip from 'jszip';
import sharp from 'sharp';
import { PDFDocument, PDFName, degrees, drawImage as drawImageOps } from 'pdf-lib';
import { launchBrowser, ToolSession } from '../helpers/browser';
import { makeImagePdf, makePdf, makeJpeg, makePng } from '../helpers/fixtures';

let browser: Browser;
beforeAll(async () => { browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); });

const PDF = 'application/pdf';

/** ToolSession.open waits for "networkidle"; with ad scripts + a busy shared server that can time out. */
async function openTool(): Promise<ToolSession> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await ToolSession.open(browser, 'extract-images');
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr;
}

/** Runs the tool and reports what the user sees afterwards. */
async function runExtract(s: ToolSession) {
  await s.run();
  const result = await s.waitForResult(60_000);
  const downloadBtn = s.page.locator('div[class*="border-success-500"] button.btn-primary').first();
  const downloadEnabled = result.status === 'complete' ? await downloadBtn.isEnabled() : false;
  return { result, downloadEnabled };
}

async function unzip(bytes: Uint8Array) {
  const zip = await JSZip.loadAsync(bytes);
  const entries = Object.values(zip.files).filter((f) => !f.dir);
  return Promise.all(
    entries.map(async (e) => ({ name: e.name, bytes: new Uint8Array(await e.async('uint8array')) })),
  );
}

async function meanColor(bytes: Uint8Array) {
  const { channels } = await sharp(Buffer.from(bytes)).stats();
  return channels.slice(0, 3).map((c) => Math.round(c.mean));
}

/** One page, three different kinds of embedded raster image. */
async function makeMixedImagePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([600, 800]);
  const gray = await sharp({ create: { width: 90, height: 60, channels: 3, background: { r: 128, g: 128, b: 128 } } })
    .grayscale()
    .jpeg()
    .toBuffer();
  const cmyk = await sharp({ create: { width: 80, height: 50, channels: 3, background: { r: 0, g: 160, b: 0 } } })
    .toColourspace('cmyk')
    .jpeg()
    .toBuffer();
  const alpha = await sharp({ create: { width: 70, height: 40, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 0.5 } } })
    .png()
    .toBuffer();
  page.drawImage(await doc.embedJpg(gray), { x: 20, y: 600, width: 180, height: 120 });
  page.drawImage(await doc.embedJpg(cmyk), { x: 220, y: 600, width: 160, height: 100 });
  page.drawImage(await doc.embedPng(alpha), { x: 400, y: 600, width: 140, height: 80 });
  return doc.save();
}

describe('extract-images tool page', () => {
  it('extracts the embedded PNG + JPEG from a PDF and offers them as a ZIP', async () => {
    const s = await openTool();
    await s.upload([{ name: 'catalog.pdf', mimeType: PDF, bytes: await makeImagePdf(2, [600, 400]) }]);
    const { result, downloadEnabled } = await runExtract(s);
    expect(result).toEqual({ status: 'complete' });
    // The Done card says "Your image files is ready to download" - the button must be usable.
    expect(downloadEnabled, 'Download button is disabled: extractImages() returned 0 images').toBe(true);

    const files = await s.download();
    expect(files).toHaveLength(1);
    expect(files[0].filename).toBe('catalog_images.zip');
    const entries = await unzip(files[0].bytes);
    // 2 distinct images drawn on each of 2 pages -> 2 (deduplicated) or 4 (per page) are both acceptable.
    expect([2, 4]).toContain(entries.length);
    for (const e of entries) {
      expect(e.name).toMatch(/\.png$/);
      const meta = await sharp(Buffer.from(e.bytes)).metadata();
      expect(meta.format).toBe('png');
      // "extracts them at their original resolution"
      expect([meta.width, meta.height]).toEqual([600, 400]);
    }
    const colors = await Promise.all(entries.map((e) => meanColor(e.bytes)));
    expect(colors.some(([r, , b]) => r > 180 && b < 80), 'red PNG present').toBe(true);
    expect(colors.some(([r, , b]) => b > 180 && r < 80), 'blue JPEG present').toBe(true);
    expect(s.pageErrors).toEqual([]);
    await s.close();
  });

  it('JPEG output format produces .jpg/.jpeg files that really are JPEG', async () => {
    const s = await openTool();
    await s.upload([{ name: 'catalog.pdf', mimeType: PDF, bytes: await makeImagePdf(1, [300, 200]) }]);
    await s.page.getByRole('button', { name: 'JPEG', exact: true }).click();
    const { result, downloadEnabled } = await runExtract(s);
    expect(result).toEqual({ status: 'complete' });
    expect(downloadEnabled).toBe(true);
    const files = await s.download();
    const entries = await unzip(files[0].bytes);
    expect(entries.length).toBe(2);
    for (const e of entries) {
      expect(e.name).toMatch(/\.jpe?g$/);
      expect((await sharp(Buffer.from(e.bytes)).metadata()).format).toBe('jpeg');
    }
    await s.close();
  });

  it('finds grayscale JPEG, CMYK JPEG and PNG-with-alpha images', async () => {
    const s = await openTool();
    await s.upload([{ name: 'mixed.pdf', mimeType: PDF, bytes: await makeMixedImagePdf() }]);
    const { result, downloadEnabled } = await runExtract(s);
    expect(result).toEqual({ status: 'complete' });
    expect(downloadEnabled).toBe(true);
    const files = await s.download();
    const entries = await unzip(files[0].bytes);
    expect(entries.length).toBe(3);
    const dims = await Promise.all(
      entries.map(async (e) => {
        const m = await sharp(Buffer.from(e.bytes)).metadata();
        return `${m.width}x${m.height}`;
      }),
    );
    expect(dims.sort()).toEqual(['70x40', '80x50', '90x60']);
    await s.close();
  });

  it('a PDF without any images ends in a clear "no images found" message, not a Done card', async () => {
    const s = await openTool();
    await s.upload([{ name: 'text-only.pdf', mimeType: PDF, bytes: await makePdf({ pages: 2 }) }]);
    await s.run();
    // Expected: an explicit "no images found" message (error card or any visible text), not a fake success.
    const outcome = await s.waitForResult(60_000);
    const bodyText = (await s.page.locator('body').innerText()).toLowerCase();
    const saysNoImages = /no (embedded )?images/.test(bodyText);
    expect(
      outcome.status === 'error' || saysNoImages,
      `status=${outcome.status}, page never tells the user that no images were found`,
    ).toBe(true);
    await s.close();
  });

  it('shows a readable error for a corrupt (non-PDF) upload', async () => {
    const s = await openTool();
    await s.upload([{ name: 'broken.pdf', mimeType: PDF, bytes: new TextEncoder().encode('this is not a pdf') }]);
    await s.run();
    const outcome = await s.waitForResult(60_000);
    expect(outcome.status).toBe('error');
    if (outcome.status === 'error') expect(outcome.message.length).toBeGreaterThan(5);
    await s.close();
  });

  it('Start Over after a run resets the chosen output format', async () => {
    const s = await openTool();
    await s.upload([{ name: 'catalog.pdf', mimeType: PDF, bytes: await makeImagePdf(1, [300, 200]) }]);
    await s.page.getByRole('button', { name: 'JPEG', exact: true }).click();
    await s.run();
    await s.waitForResult(60_000);
    await s.page.getByRole('button', { name: 'Start Over' }).click();
    await s.upload([{ name: 'catalog.pdf', mimeType: PDF, bytes: await makeImagePdf(1, [300, 200]) }]);
    const png = s.page.getByRole('button', { name: 'PNG', exact: true });
    await png.waitFor({ state: 'visible' });
    // Selected option carries the primary highlight class.
    expect(await png.getAttribute('class')).toContain('bg-primary-500/20');
    await s.close();
  });

  it('an image reused on every page (logo) is found once and pages 2+ do not break (global pdf.js objects)', async () => {
    const doc = await PDFDocument.create();
    const logo = await doc.embedPng(await makePng(120, 60, { r: 20, g: 200, b: 20 }));
    for (let i = 0; i < 3; i++) {
      const page = doc.addPage([400, 300]);
      page.drawImage(logo, { x: 20, y: 200, width: 120, height: 60 });
    }
    const s = await openTool();
    await s.upload([{ name: 'letterhead.pdf', mimeType: PDF, bytes: await doc.save() }]);
    const { result, downloadEnabled } = await runExtract(s);
    expect(result).toEqual({ status: 'complete' });
    expect(downloadEnabled).toBe(true);
    const entries = await unzip((await s.download())[0].bytes);
    // identical pixels are de-duplicated, so 1 is the ideal; 3 (one per page) is tolerated
    expect([1, 3]).toContain(entries.length);
    for (const e of entries) {
      const m = await sharp(Buffer.from(e.bytes)).metadata();
      expect([m.width, m.height]).toEqual([120, 60]);
    }
    expect(s.pageErrors).toEqual([]);
    await s.close();
  });

  it('JPEG output keeps the original JPEG bytes of a DCTDecode image (lossless), alpha PNG gets a white backdrop', async () => {
    const jpegBytes = await makeJpeg(160, 90, { r: 200, g: 40, b: 40 });
    const alpha = await sharp({ create: { width: 50, height: 30, channels: 4, background: { r: 0, g: 0, b: 255, alpha: 0.5 } } }).png().toBuffer();
    const doc = await PDFDocument.create();
    const page = doc.addPage([400, 300]);
    page.drawImage(await doc.embedJpg(jpegBytes), { x: 20, y: 150, width: 160, height: 90 });
    page.drawImage(await doc.embedPng(alpha), { x: 200, y: 150, width: 50, height: 30 });
    const s = await openTool();
    await s.upload([{ name: 'photo.pdf', mimeType: PDF, bytes: await doc.save() }]);
    await s.page.getByRole('button', { name: 'JPEG', exact: true }).click();
    const { result } = await runExtract(s);
    expect(result).toEqual({ status: 'complete' });
    const entries = await unzip((await s.download())[0].bytes);
    expect(entries.length).toBe(2);
    const original = entries.find((e) => e.bytes.length === jpegBytes.length && Buffer.from(e.bytes).equals(Buffer.from(jpegBytes)));
    expect(original, 'the DCTDecode stream is passed through untouched').toBeTruthy();
    const other = entries.find((e) => e !== original)!;
    const m = await sharp(Buffer.from(other.bytes)).metadata();
    expect([m.format, m.width, m.height]).toEqual(['jpeg', 50, 30]);
    const [r, g, b] = await meanColor(other.bytes);
    // 50% blue over white: light blue, not black
    expect(r).toBeGreaterThan(100);
    expect(g).toBeGreaterThan(100);
    expect(b).toBeGreaterThan(200);
    await s.close();
  });

  it('finds images drawn inside a Form XObject', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([400, 300]);
    const inner = await doc.embedJpg(await makeJpeg(64, 48, { r: 10, g: 10, b: 200 }));
    const place = { x: 0, y: 0, width: 64, height: 48, rotate: degrees(0), xSkew: degrees(0), ySkew: degrees(0) };
    const form = doc.context.formXObject(drawImageOps('Inner', place), {
      Resources: { XObject: { Inner: inner.ref } },
      BBox: [0, 0, 100, 100],
    });
    page.node.setXObject(PDFName.of('Fx'), doc.context.register(form));
    page.pushOperators(...drawImageOps('Fx', { ...place, width: 1, height: 1, x: 50, y: 100 }));
    const s = await openTool();
    await s.upload([{ name: 'form.pdf', mimeType: PDF, bytes: await doc.save() }]);
    const { result } = await runExtract(s);
    expect(result).toEqual({ status: 'complete' });
    const entries = await unzip((await s.download())[0].bytes);
    expect(entries.length).toBe(1);
    const m = await sharp(Buffer.from(entries[0].bytes)).metadata();
    expect([m.width, m.height]).toEqual([64, 48]);
    await s.close();
  });
});
