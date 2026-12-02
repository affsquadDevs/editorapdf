/**
 * Shared helpers for the grayscale / invert-colors browser tests (group "enhance-d").
 *
 * - colour fixtures built with pdf-lib (vector RGB + CMYK shapes, coloured text, PNG + JPEG images)
 * - renderPdf(): rasterises a PDF with pdf.js inside headless Chrome (pdfjs-dist from node_modules is
 *   injected into a blank page, the worker runs on the main thread so no network is needed) and
 *   returns raw RGB pixels so that tests can assert on the colours a reader would really see.
 *
 * Not a test file (does not match *.e2e.test.ts).
 */
import path from 'node:path';
import sharp from 'sharp';
import type { Browser, Page } from 'playwright-core';
import { PDFDocument, PDFName, PDFString, StandardFonts, rgb, cmyk, degrees, type PDFPage } from 'pdf-lib';
import { makePng, makeJpeg } from '../helpers/fixtures';
import { ToolSession } from '../helpers/browser';

/**
 * ToolSession.open() waits for "networkidle" with a 30 s limit; when many auditors hammer the same
 * server the first navigation sometimes times out. Retry a couple of times before giving up.
 */
export async function openTool(browser: Browser, toolId: string, locale = 'en'): Promise<ToolSession> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await ToolSession.open(browser, toolId, locale);
    } catch (err) {
      lastErr = err;
      if (!/Timeout|net::ERR/i.test(String(err))) break;
    }
  }
  throw lastErr;
}

const PDFJS_DIR = path.resolve(import.meta.dirname, '../../node_modules/pdfjs-dist/build');

export interface Raster {
  width: number;
  height: number;
  /** RGB, 3 bytes per pixel, row-major, top-left origin. */
  data: Buffer;
}

export type RGB = [number, number, number];

/** Rasterise every page of `bytes` with pdf.js in headless Chrome. scale 1 => 1 px per PDF point. */
export async function renderPdf(browser: Browser, bytes: Uint8Array, scale = 1): Promise<Raster[]> {
  const context = await browser.newContext();
  const page: Page = await context.newPage();
  try {
    await page.setContent('<!doctype html><html><body></body></html>');
    await page.addScriptTag({ path: path.join(PDFJS_DIR, 'pdf.min.js') });
    // Loading the worker script on the main thread registers globalThis.pdfjsWorker => pdf.js uses a
    // "fake worker" and never needs to fetch a worker URL.
    await page.addScriptTag({ path: path.join(PDFJS_DIR, 'pdf.worker.min.js') });
    const b64 = Buffer.from(bytes).toString('base64');
    const pngs: string[] = await page.evaluate(
      async ({ b64, scale }) => {
        const bin = atob(b64);
        const data = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) data[i] = bin.charCodeAt(i);
        const pdfjsLib = (window as any).pdfjsLib;
        const doc = await pdfjsLib.getDocument({ data, verbosity: 0 }).promise;
        const out: string[] = [];
        for (let i = 1; i <= doc.numPages; i++) {
          const pg = await doc.getPage(i);
          const viewport = pg.getViewport({ scale });
          const canvas = document.createElement('canvas');
          canvas.width = Math.round(viewport.width);
          canvas.height = Math.round(viewport.height);
          const ctx = canvas.getContext('2d')!;
          await pg.render({ canvasContext: ctx, viewport }).promise;
          out.push(canvas.toDataURL('image/png'));
        }
        return out;
      },
      { b64, scale },
    );
    const rasters: Raster[] = [];
    for (const url of pngs) {
      const buf = Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
      const { data, info } = await sharp(buf).flatten({ background: '#ffffff' }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
      rasters.push({ width: info.width, height: info.height, data });
    }
    return rasters;
  } finally {
    await context.close();
  }
}

/** Pixel at canvas coordinates (top-left origin). */
export function pixel(r: Raster, x: number, y: number): RGB {
  const xi = Math.max(0, Math.min(r.width - 1, Math.round(x)));
  const yi = Math.max(0, Math.min(r.height - 1, Math.round(y)));
  const o = (yi * r.width + xi) * 3;
  return [r.data[o], r.data[o + 1], r.data[o + 2]];
}

/**
 * Pixel at PDF user-space coordinates (bottom-left origin) for an UNROTATED page whose visible box
 * starts at 0,0 and that was rendered at `scale`.
 */
export function pixelAtPdf(r: Raster, xPt: number, yPt: number, scale = 1): RGB {
  return pixel(r, xPt * scale, r.height - yPt * scale);
}

export const chroma = ([r, g, b]: RGB) => Math.max(r, g, b) - Math.min(r, g, b);
export const luma = ([r, g, b]: RGB) => 0.299 * r + 0.587 * g + 0.114 * b;

export interface RasterStats {
  /** largest max(r,g,b)-min(r,g,b) over all pixels */
  maxChroma: number;
  /** share of pixels whose chroma is above `chromaTolerance` */
  colouredFraction: number;
  /** share of pixels with luma < 60 */
  darkFraction: number;
  /** share of pixels with luma > 195 */
  lightFraction: number;
}

export function stats(r: Raster, chromaTolerance = 12): RasterStats {
  const n = r.width * r.height;
  let maxChroma = 0;
  let coloured = 0;
  let dark = 0;
  let light = 0;
  for (let i = 0; i < n; i++) {
    const p: RGB = [r.data[i * 3], r.data[i * 3 + 1], r.data[i * 3 + 2]];
    const c = chroma(p);
    if (c > maxChroma) maxChroma = c;
    if (c > chromaTolerance) coloured++;
    const l = luma(p);
    if (l < 60) dark++;
    if (l > 195) light++;
  }
  return { maxChroma, colouredFraction: coloured / n, darkFraction: dark / n, lightFraction: light / n };
}

/**
 * "Ink mask" comparison: a pixel is ink when it differs from the page background.
 * Returns |A xor B| / |A or B| (0 = identical placement, 1 = nothing in common).
 * Used to prove that content stays where it was (rotation / offset MediaBox / CropBox handling).
 */
export function inkMismatch(a: Raster, aIsInk: (p: RGB) => boolean, b: Raster, bIsInk: (p: RGB) => boolean): number {
  if (a.width !== b.width || a.height !== b.height) return 1;
  const n = a.width * a.height;
  let union = 0;
  let xor = 0;
  for (let i = 0; i < n; i++) {
    const ia = aIsInk([a.data[i * 3], a.data[i * 3 + 1], a.data[i * 3 + 2]]);
    const ib = bIsInk([b.data[i * 3], b.data[i * 3 + 1], b.data[i * 3 + 2]]);
    if (ia || ib) union++;
    if (ia !== ib) xor++;
  }
  return union === 0 ? 0 : xor / union;
}

// ---------------------------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------------------------

export const COLOR_PAGE: [number, number] = [400, 300];

/** Sample points (PDF points, bottom-left origin) of the regions drawn by makeColorPdf(). */
export const REGION = {
  background: [390, 10] as [number, number],
  red: [60, 240] as [number, number], // rgb(1,0,0)
  green: [160, 240] as [number, number], // rgb(0,1,0)
  blue: [260, 240] as [number, number], // rgb(0,0,1)
  cyanCmyk: [350, 240] as [number, number], // cmyk(1,0,0,0)
  pngRed: [80, 80] as [number, number], // PNG  (220,30,30)
  jpgBlue: [220, 80] as [number, number], // JPEG (30,30,220)
  black: [330, 80] as [number, number], // rgb(0,0,0) block
};

/**
 * One 400x300pt page with strongly coloured vector shapes (DeviceRGB + DeviceCMYK), black and orange
 * text, a red PNG and a blue JPEG. `extraPages` adds plain text pages after it.
 */
export async function makeColorPdf(extraPages = 0): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage(COLOR_PAGE);
  page.drawRectangle({ x: 20, y: 200, width: 80, height: 80, color: rgb(1, 0, 0) });
  page.drawRectangle({ x: 120, y: 200, width: 80, height: 80, color: rgb(0, 1, 0) });
  page.drawRectangle({ x: 220, y: 200, width: 80, height: 80, color: rgb(0, 0, 1) });
  page.drawRectangle({ x: 320, y: 200, width: 60, height: 80, color: cmyk(1, 0, 0, 0) });
  page.drawText('Black text', { x: 20, y: 160, size: 24, font, color: rgb(0, 0, 0) });
  page.drawText('Orange text', { x: 200, y: 160, size: 24, font, color: rgb(1, 0.5, 0) });
  const png = await doc.embedPng(await makePng(60, 40));
  const jpg = await doc.embedJpg(await makeJpeg(60, 40));
  page.drawImage(png, { x: 20, y: 40, width: 120, height: 80 });
  page.drawImage(jpg, { x: 160, y: 40, width: 120, height: 80 });
  page.drawRectangle({ x: 300, y: 40, width: 60, height: 80, color: rgb(0, 0, 0) });
  for (let i = 0; i < extraPages; i++) {
    const p = doc.addPage(COLOR_PAGE);
    p.drawText(`Extra page ${i + 2}`, { x: 30, y: 250, size: 20, font, color: rgb(0.8, 0, 0.6) });
    p.drawRectangle({ x: 30, y: 60, width: 200, height: 120, color: rgb(0.1, 0.6, 0.9) });
  }
  doc.setTitle('Colour fixture');
  doc.setAuthor('enhance-d audit');
  return doc.save();
}

function drawAsymmetric(page: PDFPage, ox = 0, oy = 0, w = page.getWidth(), h = page.getHeight()) {
  // big red block near the top-left, small blue block near the bottom-right => any flip / rotation /
  // offset error moves the ink and is caught by inkMismatch().
  page.drawRectangle({ x: ox + 20, y: oy + h - 140, width: 160, height: 110, color: rgb(1, 0, 0) });
  page.drawRectangle({ x: ox + w - 90, y: oy + 30, width: 60, height: 40, color: rgb(0, 0, 1) });
  page.drawRectangle({ x: ox + w / 2 - 20, y: oy + h / 2 - 20, width: 40, height: 40, color: rgb(0, 0.7, 0) });
}

/**
 * Geometry torture test:
 *  p1 A5 portrait, p2 Letter landscape (mixed sizes), p3 /Rotate 90, p4 /Rotate 180, p5 /Rotate 270,
 *  p6 MediaBox not at 0,0 + CropBox.
 */
export async function makeGeometryPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const sizes: Array<[number, number]> = [
    [420, 595],
    [792, 612],
    [300, 500],
    [300, 500],
    [300, 500],
  ];
  const rotations = [0, 0, 90, 180, 270];
  sizes.forEach((size, i) => {
    const page = doc.addPage(size);
    drawAsymmetric(page);
    if (rotations[i]) page.setRotation(degrees(rotations[i]));
  });
  const off = doc.addPage([595, 842]);
  off.setMediaBox(100, 100, 400, 600);
  off.setCropBox(120, 130, 340, 520);
  drawAsymmetric(off, 120, 130, 340, 520);
  return doc.save();
}

/** Visible page size in points as a reader sees it (CropBox, swapped for /Rotate 90|270). */
export function visibleSize(page: PDFPage): [number, number] {
  const box = page.getCropBox();
  const rot = ((page.getRotation().angle % 360) + 360) % 360;
  return rot === 90 || rot === 270 ? [box.height, box.width] : [box.width, box.height];
}

/** Colour page + a /Link annotation + document outline (bookmark) + metadata. */
export async function makeLinkedColorPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.load(await makeColorPdf(1));
  const ctx = doc.context;
  const page = doc.getPage(0);
  const link = ctx.obj({
    Type: 'Annot',
    Subtype: 'Link',
    Rect: [20, 150, 180, 190],
    Border: [0, 0, 0],
    A: { Type: 'Action', S: 'URI', URI: PDFString.of('https://example.com/kept') },
  });
  page.node.set(PDFName.of('Annots'), ctx.obj([ctx.register(link)]));
  const outlinesRef = ctx.nextRef();
  const itemRef = ctx.nextRef();
  ctx.assign(
    itemRef,
    ctx.obj({ Title: PDFString.of('Chapter One'), Parent: outlinesRef, Dest: [doc.getPage(1).ref, PDFName.of('Fit')] }),
  );
  ctx.assign(outlinesRef, ctx.obj({ Type: 'Outlines', First: itemRef, Last: itemRef, Count: 1 }));
  doc.catalog.set(PDFName.of('Outlines'), outlinesRef);
  return doc.save();
}

/** Minimal PDF whose trailer carries an /Encrypt dictionary (what pdf-lib treats as "encrypted"). */
export async function makeEncryptedLookingPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.load(await makeColorPdf());
  const ctx = doc.context;
  const enc = ctx.obj({
    Filter: 'Standard',
    V: 1,
    R: 2,
    O: PDFString.of('0123456789abcdef0123456789abcdef'),
    U: PDFString.of('fedcba9876543210fedcba9876543210'),
    P: -44,
  });
  ctx.trailerInfo.Encrypt = ctx.register(enc);
  return doc.save({ useObjectStreams: false });
}
