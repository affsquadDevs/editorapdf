/**
 * Browser tests for the shared raster helper app/lib/pdf/pageRaster.ts (group "enhance-d").
 *
 * The helper needs a real <canvas> and the self-hosted pdf.js worker, so it is bundled with esbuild
 * and injected into a page served by the app (same origin => /pdfjs/pdf.worker.min.js resolves).
 * Results come back as base64 and are checked in Node with pdf-lib + the pdf.js renderer of
 * ./enhance-d.render (pixels), so every assertion is about what a reader would really get.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import path from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, PDFStream, StandardFonts, decodePDFRawStream, rgb } from 'pdf-lib';
import { launchBrowser, BASE_URL } from '../helpers/browser';
import { loadPdf, pageTexts, makeFormPdf, makeAnnotatedPdf } from '../helpers/fixtures';
import { renderPdf, stats, pixel, luma, inkMismatch, makeGeometryPdf, makeColorPdf, makeEncryptedLookingPdf, visibleSize, type Raster } from './enhance-d.render';
import { getPageView, pdfRectToViewRect, type PdfRect } from '@/app/lib/pdf/pageGeometry';

const ENTRY = path.resolve(import.meta.dirname, '../../app/lib/pdf/pageRaster.ts');

let browser: Browser;
let bundle: string;

beforeAll(async () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const esbuild = await import('esbuild');
  const result = await esbuild.build({
    entryPoints: [ENTRY],
    bundle: true,
    write: false,
    format: 'iife',
    globalName: 'PageRaster',
    platform: 'browser',
    target: 'es2020',
    define: { 'process.env.NODE_ENV': '"production"' },
    logLevel: 'silent',
  });
  bundle = result.outputFiles[0].text;
  browser = await launchBrowser();
});
afterAll(async () => {
  await browser?.close();
});

type RasterOptions = Record<string, unknown> & { transform?: string };

/** Runs rasterizePages in headless Chrome; `transform` is JS source of a function (ctx, canvas, i). */
async function rasterize(bytes: Uint8Array, opts: RasterOptions = {}): Promise<Uint8Array> {
  const context = await browser.newContext();
  const page: Page = await context.newPage();
  try {
    // A blank page on the app's origin (served by playwright itself, so a busy dev server cannot
    // time the navigation out); only the self-hosted pdf.js worker is fetched from the server.
    const harness = `${BASE_URL}/__page-raster-harness__`;
    await page.route(harness, (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><body></body></html>' }));
    await page.goto(harness, { waitUntil: 'domcontentloaded' });
    await page.addScriptTag({ content: bundle });
    const { transform, ...rest } = opts;
    const b64: string = await page.evaluate(
      async ({ b64, rest, transform }) => {
        const bin = atob(b64);
        const data = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) data[i] = bin.charCodeAt(i);
        const lib = (window as any).PageRaster;
        const options: any = { ...rest };
        // eslint-disable-next-line no-new-func
        if (transform) options.transform = new Function('return (' + transform + ')')();
        let out: Uint8Array;
        try {
          out = await lib.rasterizePages(data, options);
        } catch (err: any) {
          return 'ERROR:' + (err?.code ?? '') + ':' + (err?.message ?? String(err));
        }
        let s = '';
        for (let i = 0; i < out.length; i += 0x8000) s += String.fromCharCode.apply(null, Array.from(out.subarray(i, i + 0x8000)));
        return btoa(s);
      },
      { b64: Buffer.from(bytes).toString('base64'), rest, transform },
    );
    if (b64.startsWith('ERROR:')) throw new Error(b64.slice(6));
    return new Uint8Array(Buffer.from(b64, 'base64'));
  } finally {
    await context.close();
  }
}

function numbers(doc: PDFDocument, arr: PDFArray | undefined): number[] {
  if (!arr) return [];
  const out: number[] = [];
  for (let i = 0; i < arr.size(); i++) out.push((doc.context.lookup(arr.get(i)) as PDFNumber).asNumber());
  return out;
}

function pageContent(doc: PDFDocument, index: number): string {
  const contents = doc.getPage(index).node.Contents();
  const parts: string[] = [];
  const read = (s: unknown) => {
    if (s instanceof PDFRawStream) return Buffer.from(decodePDFRawStream(s).decode()).toString('latin1');
    if (s instanceof PDFStream) return Buffer.from(s.getContents()).toString('latin1');
    return '';
  };
  if (contents instanceof PDFArray) {
    for (let i = 0; i < contents.size(); i++) parts.push(read(doc.context.lookup(contents.get(i))));
  } else if (contents) parts.push(read(contents));
  return parts.join('\n');
}

function pageImages(doc: PDFDocument, index: number): Array<{ colorSpace: string; width: number; height: number; filter: string }> {
  const xobjs = doc.getPage(index).node.Resources()?.lookupMaybe(PDFName.of('XObject'), PDFDict);
  const out: Array<{ colorSpace: string; width: number; height: number; filter: string }> = [];
  if (!xobjs) return out;
  for (const [, ref] of xobjs.entries()) {
    const obj = doc.context.lookup(ref);
    if (!(obj instanceof PDFStream) || obj.dict.get(PDFName.of('Subtype')) !== PDFName.of('Image')) continue;
    out.push({
      colorSpace: String(obj.dict.get(PDFName.of('ColorSpace'))),
      width: (obj.dict.get(PDFName.of('Width')) as PDFNumber).asNumber(),
      height: (obj.dict.get(PDFName.of('Height')) as PDFNumber).asNumber(),
      filter: String(obj.dict.get(PDFName.of('Filter'))),
    });
  }
  return out;
}

function fontCount(doc: PDFDocument, index: number): number {
  const fonts = doc.getPage(index).node.Resources()?.lookupMaybe(PDFName.of('Font'), PDFDict);
  return fonts ? fonts.entries().length : 0;
}

const corners = (r: Raster) => [pixel(r, 2, 2), pixel(r, r.width - 3, 2), pixel(r, 2, r.height - 3), pixel(r, r.width - 3, r.height - 3)];
const notWhite = (p: [number, number, number]) => luma(p) < 235;

describe('pageRaster - replace mode rebuilds the page around the rendered image', () => {
  let input: Uint8Array;
  let out: Uint8Array;
  let before: PDFDocument;
  let after: PDFDocument;

  beforeAll(async () => {
    input = await makeGeometryPdf(); // mixed sizes, /Rotate 90/180/270, offset MediaBox + CropBox
    out = await rasterize(input, { dpi: 100 });
    before = await loadPdf(input);
    after = await loadPdf(out);
  });

  it('keeps the page count, sets MediaBox = displayed size, /Rotate 0 and drops the CropBox', () => {
    expect(after.getPageCount()).toBe(before.getPageCount());
    before.getPages().forEach((p, i) => {
      const [w, h] = visibleSize(p);
      const q = after.getPage(i);
      expect(numbers(after, q.node.lookupMaybe(PDFName.of('MediaBox'), PDFArray)).map(Math.round)).toEqual([0, 0, Math.round(w), Math.round(h)]);
      expect(q.node.get(PDFName.of('CropBox'))).toBeUndefined();
      expect(q.getRotation().angle).toBe(0);
      expect(visibleSize(q)).toEqual([w, h]);
    });
  });

  it('page content is exactly one image XObject at the requested DPI; fonts and old streams are pruned', () => {
    before.getPages().forEach((p, i) => {
      const [w, h] = visibleSize(p);
      const images = pageImages(after, i);
      expect(images).toHaveLength(1);
      expect(images[0].filter).toBe('/DCTDecode');
      expect(Math.abs(images[0].width - (w * 100) / 72)).toBeLessThanOrEqual(1);
      expect(Math.abs(images[0].height - (h * 100) / 72)).toBeLessThanOrEqual(1);
      expect(fontCount(after, i)).toBe(0);
      expect(pageContent(after, i)).toMatch(/\/Im0 Do/);
    });
    expect(out.length).toBeLessThan(input.length + 6 * 200_000);
  });

  it('renders like the original: same size, ink in the same place, no blank page', async () => {
    const src = await renderPdf(browser, input);
    const dst = await renderPdf(browser, out);
    expect(dst).toHaveLength(src.length);
    src.forEach((a, i) => {
      const b = dst[i];
      expect([b.width, b.height], `page ${i + 1} size`).toEqual([a.width, a.height]);
      expect(inkMismatch(a, notWhite, b, notWhite), `page ${i + 1} content moved`).toBeLessThan(0.08);
      corners(b).forEach((c) => expect(luma(c)).toBeGreaterThan(240));
      expect(stats(b).darkFraction + (1 - stats(b).lightFraction)).toBeGreaterThan(0.01);
    });
  });
});

describe('pageRaster - page selection, duplicates and progress', () => {
  it('rasterises only the selected pages and leaves the others byte-identical', async () => {
    const input = await makeColorPdf(2);
    const before = await loadPdf(input);
    const after = await loadPdf(await rasterize(input, { pages: [1, 1] }));
    expect(pageContent(after, 0)).toBe(pageContent(before, 0));
    expect(pageContent(after, 2)).toBe(pageContent(before, 2));
    expect(pageImages(after, 1)).toHaveLength(1);
    expect(fontCount(after, 0)).toBeGreaterThan(0);
  });

  it('a page object listed twice in the page tree is rendered once', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const a = doc.addPage([300, 200]);
    a.drawText('Shared', { x: 30, y: 150, size: 24, font });
    a.drawRectangle({ x: 30, y: 30, width: 120, height: 80, color: rgb(1, 0, 0) });
    doc.addPage(a);
    const after = await loadPdf(await rasterize(await doc.save()));
    expect(after.getPageCount()).toBe(2);
    expect(after.getPage(0).ref.toString()).toBe(after.getPage(1).ref.toString());
    expect(pageImages(after, 0)).toHaveLength(1);
    const pages = await renderPdf(browser, await after.save());
    pages.forEach((r) => expect(luma(pixel(r, 90, 130))).toBeLessThan(120));
  });

  it('rejects a page index outside the document with INVALID_PAGE_RANGE', async () => {
    await expect(rasterize(await makeColorPdf(), { pages: [3] })).rejects.toThrow(/INVALID_PAGE_RANGE:Page 4 does not exist/);
  });

  it('rejects a password-protected PDF with the user-facing message (before rendering anything)', async () => {
    await expect(rasterize(await makeEncryptedLookingPdf())).rejects.toThrow(/PDF_ENCRYPTED:.*password/i);
  });
});

describe('pageRaster - transform hook', () => {
  it('is called per page with the page index and its pixels end up in the output (redaction box)', async () => {
    const input = await makeColorPdf(1);
    // black box over the top-left quarter of page 2 only (index 1)
    const out = await rasterize(input, {
      transform: `(ctx, canvas, i) => { if (i === 1) { ctx.fillStyle = '#000'; ctx.fillRect(0, 0, canvas.width / 2, canvas.height / 2); } }`,
    });
    const pages = await renderPdf(browser, out);
    expect(luma(pixel(pages[0], 10, 10))).toBeGreaterThan(240);
    expect(luma(pixel(pages[1], 10, 10))).toBeLessThan(20);
    expect(luma(pixel(pages[1], 190, 10))).toBeLessThan(20);
    expect(luma(pixel(pages[1], 210, 10))).toBeGreaterThan(240);
    expect(luma(pixel(pages[1], 10, 160))).toBeGreaterThan(240);
  });
});

describe('pageRaster - annotations and forms', () => {
  it("'links' (default) keeps the /Link, drops the note and the highlight, re-maps the link rect on a rotated page", async () => {
    const src = await PDFDocument.load(await makeAnnotatedPdf());
    src.getPage(0).setRotation({ type: 'degrees', angle: 90 } as any);
    const input = await src.save();
    const before = await loadPdf(input);
    const linkRect = numbers(before, (before.context.lookup(before.getPage(0).node.Annots()!.get(0)) as PDFDict).lookupMaybe(PDFName.of('Rect'), PDFArray)) as PdfRect;
    const expectedView = pdfRectToViewRect(getPageView(before.getPage(0)), linkRect);

    const after = await loadPdf(await rasterize(input));
    const annots = after.getPage(0).node.Annots();
    expect(annots?.size()).toBe(1);
    const link = after.context.lookup(annots!.get(0)) as PDFDict;
    expect(String(link.get(PDFName.of('Subtype')))).toBe('/Link');
    const gotView = pdfRectToViewRect(getPageView(after.getPage(0)), numbers(after, link.lookupMaybe(PDFName.of('Rect'), PDFArray)) as PdfRect);
    for (const k of ['x', 'y', 'width', 'height'] as const) expect(Math.abs(gotView[k] - expectedView[k]), k).toBeLessThan(0.01);
    expect(after.getPage(1).node.Annots()).toBeUndefined();
  });

  it("'none' drops every annotation", async () => {
    const after = await loadPdf(await rasterize(await makeAnnotatedPdf(), { keepAnnotations: 'none' }));
    expect(after.getPage(0).node.Annots()).toBeUndefined();
  });

  it('form widgets are burnt into the image and the AcroForm is removed when every page was rasterised', async () => {
    const input = await makeFormPdf();
    const src = await renderPdf(browser, input);
    const out = await rasterize(input);
    const after = await loadPdf(out);
    expect(after.catalog.get(PDFName.of('AcroForm'))).toBeUndefined();
    expect(after.getPage(0).node.Annots()).toBeUndefined();
    const dst = await renderPdf(browser, out);
    // the filled text field ("Jane Doe") was rendered into the image: ink where the field was.
    // Text-only page: anti-aliasing of thin glyph strokes differs between the 72 DPI render and
    // the resampled 150 DPI image, so the ink mask is allowed to disagree more than on the block fixtures.
    expect(inkMismatch(src[0], notWhite, dst[0], notWhite)).toBeLessThan(0.25);
    let ink = 0;
    for (let x = 52; x < 250; x++) if (notWhite(pixel(dst[0], x, dst[0].height - 612))) ink++;
    expect(ink).toBeGreaterThan(5);
  });

  it('the AcroForm stays when only some pages were rasterised', async () => {
    const after = await loadPdf(await rasterize(await makeFormPdf(), { pages: [1] }));
    expect(after.catalog.get(PDFName.of('AcroForm'))).toBeDefined();
    expect(after.getPage(0).node.Annots()?.size()).toBe(3);
  });
});

describe('pageRaster - formats and keep-content mode', () => {
  it("'png' + 'gray' stores a lossless DeviceGray image that renders neutral", async () => {
    const out = await rasterize(await makeColorPdf(), {
      format: 'png',
      colorSpace: 'gray',
      dpi: 72,
      transform: `(ctx, canvas) => PageRaster.mapCanvasPixels(ctx, canvas, (d) => { for (let i = 0; i < d.length; i += 4) { const v = (d[i] + d[i + 1] + d[i + 2]) / 3; d[i] = d[i + 1] = d[i + 2] = v; } })`,
    });
    const after = await loadPdf(out);
    const [img] = pageImages(after, 0);
    expect(img.colorSpace).toBe('/DeviceGray');
    expect(img.filter).toBe('/FlateDecode');
    expect([img.width, img.height]).toEqual([400, 300]);
    const [r] = await renderPdf(browser, out);
    expect(stats(r).colouredFraction).toBe(0);
    expect(pixel(r, 60, 60)).toEqual([85, 85, 85]);
  });

  it("'keep' draws the image over the untouched content: text extractable, boxes/rotation unchanged, pixels transformed", async () => {
    const input = await makeGeometryPdf();
    const before = await loadPdf(input);
    const out = await rasterize(input, {
      content: 'keep',
      transform: `(ctx, canvas) => PageRaster.mapCanvasPixels(ctx, canvas, (d) => { for (let i = 0; i < d.length; i += 4) { d[i] = 255 - d[i]; d[i + 1] = 255 - d[i + 1]; d[i + 2] = 255 - d[i + 2]; } })`,
    });
    const after = await loadPdf(out);
    before.getPages().forEach((p, i) => {
      const q = after.getPage(i);
      expect(q.getRotation().angle).toBe(p.getRotation().angle);
      expect(numbers(after, q.node.lookupMaybe(PDFName.of('MediaBox'), PDFArray))).toEqual(numbers(before, p.node.lookupMaybe(PDFName.of('MediaBox'), PDFArray)));
      expect(q.node.get(PDFName.of('CropBox')) === undefined).toBe(p.node.get(PDFName.of('CropBox')) === undefined);
      expect(pageContent(after, i)).toContain(pageContent(before, i).trim());
      expect(pageImages(after, i)).toHaveLength(1);
    });
    const src = await renderPdf(browser, input);
    const dst = await renderPdf(browser, out);
    src.forEach((a, i) => {
      const b = dst[i];
      expect([b.width, b.height]).toEqual([a.width, a.height]);
      corners(b).forEach((c) => expect(luma(c), `page ${i + 1} corner`).toBeLessThan(40));
      expect(inkMismatch(a, notWhite, b, (p) => luma(p) > 40), `page ${i + 1} ink moved`).toBeLessThan(0.08);
    });
    const linked = await rasterize(await makeColorPdf(), { content: 'keep' });
    expect((await pageTexts(linked))[0]).toContain('Black text');
  });
});
