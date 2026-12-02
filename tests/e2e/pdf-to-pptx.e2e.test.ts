/**
 * pdf-to-pptx
 *
 * Part 1 drives the real site (catalogue card -> tool page -> convert -> download).
 * Part 2 runs the REAL lib (app/lib/pdf/pdfToPptx.ts, bundled on the fly with esbuild) inside
 * headless Chrome, because the lib needs <canvas> + pdf.js rendering; this lets the slide
 * geometry be asserted for many page sizes without driving the UI each time.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import path from 'node:path';
import type { Browser, Page } from 'playwright-core';
import JSZip from 'jszip';
import { build } from 'esbuild';
import sharp from 'sharp';
import { PDFDocument } from 'pdf-lib';
import { launchBrowser, ToolSession, BASE_URL } from '../helpers/browser';
import { makePdf, A4 } from '../helpers/fixtures';
import { textlessPdf } from '../unit/convert-c.fixtures';

const ROOT = path.resolve(__dirname, '../..');

let browser: Browser;
beforeAll(async () => { browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); });

/** ToolSession.open waits for "networkidle", which is flaky while ads/analytics load: retry. */
async function openTool(toolId: string, attempts = 3): Promise<ToolSession> {
  let last: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await ToolSession.open(browser, toolId);
    } catch (err) {
      last = err;
      if (/HTTP \d{3}/.test(String(err))) throw err; // a real HTTP error: do not retry
    }
  }
  throw last;
}

interface SlideInfo {
  pic?: { x: number; y: number; cx: number; cy: number };
  image?: { width: number; height: number };
  texts: string[];
}
interface Deck {
  slideSize: { cx: number; cy: number };
  slides: SlideInfo[];
}

/** Pixel size of a PNG or JPEG (a fix may legitimately switch the slide bitmaps to JPEG). */
function imageSize(bytes: Uint8Array): { width: number; height: number } {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes[0] === 0x89 && bytes[1] === 0x50) return { width: dv.getUint32(16), height: dv.getUint32(20) };
  let i = 2; // JPEG: walk the segments up to the SOFn marker
  while (i < bytes.length) {
    const marker = bytes[i + 1];
    const len = dv.getUint16(i + 2);
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { height: dv.getUint16(i + 5), width: dv.getUint16(i + 7) };
    }
    i += 2 + len;
  }
  throw new Error('unknown image format');
}

async function readDeck(bytes: Uint8Array): Promise<Deck> {
  const zip = await JSZip.loadAsync(bytes);
  const pres = await zip.file('ppt/presentation.xml')!.async('string');
  const sz = /<p:sldSz[^>]*cx="(\d+)"[^>]*cy="(\d+)"/.exec(pres)!;
  const slideNames = Object.keys(zip.files)
    .filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
    .sort((a, b) => Number(/(\d+)\.xml$/.exec(a)![1]) - Number(/(\d+)\.xml$/.exec(b)![1]));
  const slides: SlideInfo[] = [];
  for (const name of slideNames) {
    const xml = await zip.file(name)!.async('string');
    const info: SlideInfo = { texts: Array.from(xml.matchAll(/<a:t>([^<]*)<\/a:t>/g)).map((m) => m[1]) };
    const pic = /<p:pic>[\s\S]*?<a:off x="(-?\d+)" y="(-?\d+)"\/>\s*<a:ext cx="(\d+)" cy="(\d+)"\/>[\s\S]*?<\/p:pic>/.exec(xml);
    if (pic) {
      info.pic = { x: Number(pic[1]), y: Number(pic[2]), cx: Number(pic[3]), cy: Number(pic[4]) };
      const relId = /<a:blip r:embed="([^"]+)"/.exec(xml)?.[1];
      const rels = await zip.file(name.replace('slides/', 'slides/_rels/') + '.rels')!.async('string');
      const target = new RegExp(`Id="${relId}"[^>]*Target="([^"]+)"|Target="([^"]+)"[^>]*Id="${relId}"`).exec(rels);
      const mediaPath = path.posix.normalize(`ppt/slides/${target?.[1] ?? target?.[2]}`);
      const media = await zip.file(mediaPath)?.async('uint8array');
      if (media) info.image = imageSize(media);
    }
    slides.push(info);
  }
  return { slideSize: { cx: Number(sz[1]), cy: Number(sz[2]) }, slides };
}

// ---------------------------------------------------------------------------------------------
describe('pdf-to-pptx - reachability through the site', () => {
  it('GET /en/tools/pdf-to-pptx answers 200 (the tool is listed in the tools catalogue)', async () => {
    const res = await fetch(`${BASE_URL}/en/tools/pdf-to-pptx`, { redirect: 'manual' });
    expect(res.status).toBe(200);
  });

  it('the "PDF to PowerPoint" card on /en/tools opens a working tool page, not a 404', async () => {
    const context = await browser.newContext({ viewport: { width: 1366, height: 900 } });
    const page = await context.newPage();
    try {
      await page.goto(`${BASE_URL}/en/tools`, { waitUntil: 'domcontentloaded' });
      const card = page.locator('a[href="/en/tools/pdf-to-pptx"]').first();
      await card.waitFor({ state: 'visible', timeout: 30_000 });
      await card.click();
      await page.waitForURL('**/en/tools/pdf-to-pptx', { timeout: 30_000 });
      // A working tool page has the upload input; the 404 page does not.
      await expect
        .poll(() => page.locator('#tool-file-input-pdf-to-pptx').count(), { timeout: 15_000 })
        .toBe(1);
    } finally {
      await context.close();
    }
  });

  it('happy path - upload, convert, download a .pptx with one slide per page', async () => {
    const s = await openTool('pdf-to-pptx');
    try {
      await s.upload([{ name: 'Deck Source.pdf', mimeType: 'application/pdf', bytes: await makePdf({ pages: 3 }) }]);
      await s.run();
      expect(await s.waitForResult()).toEqual({ status: 'complete' });
      const files = await s.download();
      expect(files.map((f) => f.filename)).toEqual(['Deck Source.pptx']);
      const deck = await readDeck(files[0].bytes);
      expect(deck.slides).toHaveLength(3);
      expect(deck.slides.every((sl) => sl.pic && sl.image)).toBe(true);
      expect(s.pageErrors).toEqual([]);
    } finally {
      await s.close();
    }
  });

  it('slide options: the page field and the slide-size select exist; "16:9" + page "2" gives one widescreen slide with the page centred', async () => {
    const s = await openTool('pdf-to-pptx');
    try {
      await s.upload([{ name: 'deck.pdf', mimeType: 'application/pdf', bytes: await makePdf({ pages: 3 }) }]);
      await s.page.locator('#table-convert-page-range').waitFor({ state: 'visible', timeout: 30_000 });
      await s.page.locator('#pdf-to-pptx-slide-size').selectOption('16:9');
      await s.page.locator('#table-convert-page-range').fill('2');
      await s.run();
      expect(await s.waitForResult()).toEqual({ status: 'complete' });
      const files = await s.download();
      const deck = await readDeck(files[0].bytes);
      expect(deck.slides).toHaveLength(1);
      expect(deck.slideSize.cx / deck.slideSize.cy).toBeCloseTo(16 / 9, 2);
      const { pic } = deck.slides[0];
      expect(pic!.cx / pic!.cy).toBeCloseTo(A4[0] / A4[1], 1);
      expect(pic!.cy).toBeLessThanOrEqual(deck.slideSize.cy + 1);
      expect(Math.abs(pic!.x * 2 + pic!.cx - deck.slideSize.cx)).toBeLessThan(2000); // centred (EMU rounding)
    } finally {
      await s.close();
    }
  });

  it('a scanned/image-only PDF still converts (slides are pictures, no text layer needed)', async () => {
    const s = await openTool('pdf-to-pptx');
    try {
      await s.upload([{ name: 'scan.pdf', mimeType: 'application/pdf', bytes: await textlessPdf(2) }]);
      await s.run();
      expect(await s.waitForResult()).toEqual({ status: 'complete' });
      const files = await s.download();
      expect((await readDeck(files[0].bytes)).slides).toHaveLength(2);
    } finally {
      await s.close();
    }
  });
});

// ---------------------------------------------------------------------------------------------
describe('pdf-to-pptx - lib executed in real Chrome', () => {
  let page: Page;

  beforeAll(async () => {
    const result = await build({
      stdin: {
        contents: `import { pdfToPptx } from './app/lib/pdf/pdfToPptx'; (window as any).__pdfToPptx = pdfToPptx;`,
        resolveDir: ROOT,
        loader: 'ts',
      },
      bundle: true,
      write: false,
      format: 'iife',
      platform: 'browser',
      target: 'es2020',
      logLevel: 'silent',
      define: { 'process.env.NODE_ENV': '"production"', global: 'window' },
      external: ['fs', 'https', 'http', 'url', 'zlib', 'canvas', 'path', 'node:fs', 'node:https', 'image-size'],
    });
    const context = await browser.newContext({ viewport: { width: 1366, height: 900 } });
    page = await context.newPage();
    // Same origin as the app (robots.txt is tiny and has no scripts of its own).
    await page.goto(`${BASE_URL}/robots.txt`);
    await page.addScriptTag({ content: result.outputFiles[0].text });
    await page.waitForFunction(() => typeof (window as any).__pdfToPptx === 'function');
  });

  afterAll(async () => { await page?.context().close(); });

  async function rawConvert(pdf: Uint8Array, options: Record<string, unknown> = {}): Promise<Uint8Array> {
    const b64 = await page.evaluate(
      async ({ data, options }) => {
        const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
        const file = new File([bytes], 'input.pdf', { type: 'application/pdf' });
        const out: Uint8Array = await (window as any).__pdfToPptx(file, options);
        let bin = '';
        for (let i = 0; i < out.length; i += 0x8000) bin += String.fromCharCode(...out.subarray(i, i + 0x8000));
        return btoa(bin);
      },
      { data: Buffer.from(pdf).toString('base64'), options },
    );
    return new Uint8Array(Buffer.from(b64, 'base64'));
  }

  const convert = async (pdf: Uint8Array, options: Record<string, unknown> = {}): Promise<Deck> => readDeck(await rawConvert(pdf, options));

  const ratio = (w: number, h: number) => w / h;

  it('creates one picture slide per PDF page, rendered from the page', async () => {
    const deck = await convert(await makePdf({ pages: 3 }));
    expect(deck.slides).toHaveLength(3);
    for (const slide of deck.slides) {
      expect(slide.pic).toBeDefined();
      expect(slide.image!.width).toBeGreaterThanOrEqual(1280); // sharp enough for a full-screen slide
      expect(ratio(slide.image!.width, slide.image!.height)).toBeCloseTo(ratio(A4[0], A4[1]), 2);
      expect(slide.texts.join(' ')).not.toMatch(/Error converting/);
    }
  });

  it('an A4 portrait page is not stretched to 16:9 (picture keeps the page proportions)', async () => {
    const deck = await convert(await makePdf({ pages: 1 }));
    const { pic } = deck.slides[0];
    const pageRatio = ratio(A4[0], A4[1]); // 0.707
    expect(ratio(pic!.cx, pic!.cy)).toBeCloseTo(pageRatio, 1);
  });

  it('a US-Letter landscape page keeps its 11:8.5 proportions too', async () => {
    const deck = await convert(await makePdf({ pages: 1, size: [792, 612] }));
    const { pic } = deck.slides[0];
    expect(ratio(pic!.cx, pic!.cy)).toBeCloseTo(792 / 612, 1);
  });

  it('a 16:9 page fills the slide exactly', async () => {
    const deck = await convert(await makePdf({ pages: 1, size: [960, 540] }));
    const { pic } = deck.slides[0];
    expect(ratio(pic!.cx, pic!.cy)).toBeCloseTo(16 / 9, 2);
    expect(pic!.cx).toBeLessThanOrEqual(deck.slideSize.cx);
    expect(pic!.cy).toBeLessThanOrEqual(deck.slideSize.cy);
  });

  it('the slide takes the size of the page: A4 portrait gives a portrait slide the picture fills', async () => {
    const deck = await convert(await makePdf({ pages: 1 }));
    expect(deck.slideSize.cx / deck.slideSize.cy).toBeCloseTo(A4[0] / A4[1], 2);
    const { pic } = deck.slides[0];
    expect(pic!.cx).toBe(deck.slideSize.cx);
    expect(pic!.cy).toBe(deck.slideSize.cy);
  });

  it('mixed page sizes: the slide follows the first page and a landscape page is contain-fitted and centred', async () => {
    const deck = await convert(await makePdf({ pages: 2, sizes: [A4, [792, 612]] }));
    const [first, second] = deck.slides;
    expect(first.pic!.cx).toBe(deck.slideSize.cx);
    expect(second.pic!.cx / second.pic!.cy).toBeCloseTo(792 / 612, 1);
    expect(second.pic!.cx).toBeLessThanOrEqual(deck.slideSize.cx + 1);
    expect(second.pic!.y).toBeGreaterThan(0); // letterboxed vertically
  });

  it('slideSize "4:3" uses the standard layout with the page contain-fitted', async () => {
    const deck = await convert(await makePdf({ pages: 1 }), { slideSize: '4:3' });
    expect(deck.slideSize.cx / deck.slideSize.cy).toBeCloseTo(4 / 3, 2);
    const { pic } = deck.slides[0];
    expect(pic!.cx / pic!.cy).toBeCloseTo(A4[0] / A4[1], 1);
  });

  it('slides are JPEG bitmaps (photo decks stay small)', async () => {
    const zip = await JSZip.loadAsync(await rawConvert(await makePdf({ pages: 1 })));
    const media = Object.keys(zip.files).filter((n) => n.startsWith('ppt/media/'));
    expect(media).toHaveLength(1);
    expect(media[0]).toMatch(/\.jpe?g$/i);
  });

  it('the picture never overflows the slide', async () => {
    const deck = await convert(await makePdf({ pages: 1 }));
    const { pic } = deck.slides[0];
    expect(pic!.x).toBeGreaterThanOrEqual(0);
    expect(pic!.y).toBeGreaterThanOrEqual(0);
    expect(pic!.x + pic!.cx).toBeLessThanOrEqual(deck.slideSize.cx + 1);
    expect(pic!.y + pic!.cy).toBeLessThanOrEqual(deck.slideSize.cy + 1);
  });

  it('a /Rotate 90 page is rendered the way viewers show it (landscape bitmap)', async () => {
    const deck = await convert(await makePdf({ pages: 1, rotations: [90] }));
    const { image } = deck.slides[0];
    expect(image!.width).toBeGreaterThan(image!.height);
  });

  it('pageRange "2" gives a single slide', async () => {
    const deck = await convert(await makePdf({ pages: 3 }), { pageRange: '2' });
    expect(deck.slides).toHaveLength(1);
  });

  it('pageRange "7-9" on a 3-page PDF is rejected instead of silently converting page 3', async () => {
    await expect(convert(await makePdf({ pages: 3 }), { pageRange: '7-9' })).rejects.toThrow(/page/i);
  });

  it('a 20-page PDF of full-page photos converts instead of failing with "Invalid array length"', async () => {
    // Full-page photographic content (noise compresses like a photo: badly, as PNG).
    const photo = await sharp({
      create: { width: 1240, height: 1754, channels: 3, background: '#888888', noise: { type: 'gaussian', mean: 128, sigma: 60 } },
    }).jpeg({ quality: 80 }).toBuffer();
    const doc = await PDFDocument.create();
    const img = await doc.embedJpg(photo);
    for (let i = 0; i < 20; i++) doc.addPage([595, 842]).drawImage(img, { x: 0, y: 0, width: 595, height: 842 });
    const pdf = await doc.save(); // ~1.2 MB: the image is shared by all pages
    const result = await page.evaluate(async (data) => {
      const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
      const file = new File([bytes], 'photos.pdf', { type: 'application/pdf' });
      try {
        const out: Uint8Array = await (window as any).__pdfToPptx(file, {});
        return { ok: true, magic: String.fromCharCode(out[0], out[1]), sizeMB: Math.round(out.length / 1e6) };
      } catch (e) {
        return { ok: false, error: String(e) };
      }
    }, Buffer.from(pdf).toString('base64'));
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, magic: 'PK' });
  }, 600_000);

  it('rejects a corrupt PDF with an error', async () => {
    await expect(convert(new TextEncoder().encode('%PDF-1.7\ngarbage'))).rejects.toThrow();
  });
});
