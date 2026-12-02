/**
 * Browser tests for the "Invert Colors" tool (/en/tools/invert-colors).
 *
 * Promise (ToolsPanel / ToolInfo / FAQ): "Invert PDF colors for dark mode reading ... white backgrounds
 * turn dark and black text turns light across all pages ... while keeping text crisp, readable, and
 * fully selectable, so your document remains functional".
 * The downloaded PDF is rasterised with pdf.js in headless Chrome and the PIXELS are checked, so the
 * tests are independent of how the inversion is implemented.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser } from 'playwright-core';
import { PDFArray, PDFName } from 'pdf-lib';
import { launchBrowser, type ToolSession, type DownloadedFile } from '../helpers/browser';
import { loadPdf, pageTexts } from '../helpers/fixtures';
import {
  openTool,
  renderPdf,
  pixel,
  pixelAtPdf,
  luma,
  inkMismatch,
  REGION,
  makeColorPdf,
  makeGeometryPdf,
  makeLinkedColorPdf,
  makeEncryptedLookingPdf,
  visibleSize,
  type Raster,
  type RGB,
} from './enhance-d.render';

const TOOL = 'invert-colors';
const PDF = 'application/pdf';

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
});
afterAll(async () => {
  await browser?.close();
});

const modeButton = (s: ToolSession, name: string) => s.page.getByRole('button', { name, exact: true });

async function isSelected(s: ToolSession, name: string): Promise<boolean> {
  const btn = modeButton(s, name);
  const pressed = await btn.getAttribute('aria-pressed');
  const cls = (await btn.getAttribute('class')) ?? '';
  return pressed === 'true' || /bg-primary-500\/20|border-primary-500/.test(cls);
}

/** Picks a mode when the UI offers it; returns false when that mode button does not exist. */
async function chooseMode(s: ToolSession, name: string): Promise<boolean> {
  await s.actionButton().waitFor({ state: 'visible' });
  const btn = modeButton(s, name);
  if ((await btn.count()) === 0) return false;
  await btn.click();
  return true;
}

async function convert(
  bytes: Uint8Array,
  name: string,
  beforeRun?: (s: ToolSession) => Promise<void>,
): Promise<{ file: DownloadedFile; pageErrors: string[] }> {
  const s = await openTool(browser, TOOL);
  try {
    await s.upload([{ name, mimeType: PDF, bytes }]);
    if (beforeRun) await beforeRun(s);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(files).toHaveLength(1);
    return { file: files[0], pageErrors: [...s.pageErrors] };
  } finally {
    await s.close();
  }
}

/** mean absolute per-channel difference between two rasters of the same size */
function meanAbsDiff(a: Raster, b: Raster, mapA: (v: number) => number = (v) => v): number {
  if (a.width !== b.width || a.height !== b.height) return 255;
  let sum = 0;
  for (let i = 0; i < a.data.length; i++) sum += Math.abs(mapA(a.data[i]) - b.data[i]);
  return sum / a.data.length;
}

const near = (p: RGB, q: RGB, tol: number) => p.every((v, i) => Math.abs(v - q[i]) <= tol);

describe('invert-colors - happy path with the DEFAULT mode', () => {
  let input: Uint8Array;
  let out: DownloadedFile;
  let pages: Raster[];
  let pageErrors: string[];

  beforeAll(async () => {
    input = await makeColorPdf(2); // 3 pages
    const res = await convert(input, 'Lecture notes.pdf');
    out = res.file;
    pageErrors = res.pageErrors;
    pages = await renderPdf(browser, out.bytes);
  });

  it('downloads "<name>_inverted.pdf", a valid PDF with the same number of pages, without runtime errors', async () => {
    expect(out.filename).toBe('Lecture notes_inverted.pdf');
    expect(Buffer.from(out.bytes.slice(0, 5)).toString('latin1')).toBe('%PDF-');
    expect((await loadPdf(out.bytes)).getPageCount()).toBe(3);
    expect(pageErrors).toEqual([]);
  });

  it('the white page background must turn dark', () => {
    const bg = pixelAtPdf(pages[0], ...REGION.background);
    // eslint-disable-next-line no-console
    console.log('[invert-colors] default mode, page 1 samples:', JSON.stringify(Object.fromEntries(Object.entries(REGION).map(([k, [x, y]]) => [k, pixelAtPdf(pages[0], x, y)]))));
    expect(luma(bg), `background is still ${JSON.stringify(bg)}`).toBeLessThan(60);
  });

  it('black content must turn light', () => {
    const black = pixelAtPdf(pages[0], ...REGION.black);
    expect(luma(black), `black block is still ${JSON.stringify(black)}`).toBeGreaterThan(195);
  });

  it('EVERY page gets a dark background, not only the first', () => {
    expect(pages).toHaveLength(3);
    pages.forEach((r, i) => {
      const corner = pixel(r, r.width - 5, r.height - 5);
      expect(luma(corner), `page ${i + 1} background is still ${JSON.stringify(corner)}`).toBeLessThan(60);
    });
  });
});

describe('invert-colors - "Full Invert" is an exact colour negative', () => {
  let input: Uint8Array;
  let src: Raster[];
  let dst: Raster[];

  beforeAll(async () => {
    input = await makeColorPdf();
    const { file } = await convert(input, 'negative.pdf', async (s) => {
      await chooseMode(s, 'Full Invert');
    });
    src = await renderPdf(browser, input);
    dst = await renderPdf(browser, file.bytes);
  });

  it('vector RGB fills: red->cyan, green->magenta, blue->yellow, white->black, black->white', () => {
    const got = Object.fromEntries(Object.entries(REGION).map(([k, [x, y]]) => [k, pixelAtPdf(dst[0], x, y)]));
    // eslint-disable-next-line no-console
    console.log('[invert-colors] Full Invert samples:', JSON.stringify(got));
    expect(near(got.red as RGB, [0, 255, 255], 25), `red -> ${JSON.stringify(got.red)}`).toBe(true);
    expect(near(got.green as RGB, [255, 0, 255], 25), `green -> ${JSON.stringify(got.green)}`).toBe(true);
    expect(near(got.blue as RGB, [255, 255, 0], 25), `blue -> ${JSON.stringify(got.blue)}`).toBe(true);
    expect(near(got.background as RGB, [0, 0, 0], 25), `white -> ${JSON.stringify(got.background)}`).toBe(true);
    expect(near(got.black as RGB, [255, 255, 255], 25), `black -> ${JSON.stringify(got.black)}`).toBe(true);
  });

  it('embedded PNG + JPEG images and the CMYK fill are inverted too', () => {
    const inv = (p: RGB): RGB => [255 - p[0], 255 - p[1], 255 - p[2]];
    for (const key of ['pngRed', 'jpgBlue', 'cyanCmyk'] as const) {
      const before = pixelAtPdf(src[0], ...REGION[key]);
      const after = pixelAtPdf(dst[0], ...REGION[key]);
      expect(near(after, inv(before), 30), `${key}: ${JSON.stringify(before)} -> ${JSON.stringify(after)}`).toBe(true);
    }
  });

  it('whole page equals 255 - original (mean abs error < 8 levels)', () => {
    const err = meanAbsDiff(src[0], dst[0], (v) => 255 - v);
    // eslint-disable-next-line no-console
    console.log('[invert-colors] mean |(255-in) - out| =', err.toFixed(2));
    expect(err).toBeLessThan(8);
  });
});

describe('invert-colors - "Inversion mode" option (Full Invert / Dark Mode (Smart) / Sepia)', () => {
  it('clicking a mode must select it (buttons have no onClick / state)', async () => {
    const s = await openTool(browser, TOOL);
    try {
      await s.upload([{ name: 'c.pdf', mimeType: PDF, bytes: await makeColorPdf() }]);
      await s.actionButton().waitFor({ state: 'visible' });
      if ((await modeButton(s, 'Sepia').count()) === 0) return; // option removed => nothing to honour
      await modeButton(s, 'Sepia').click();
      expect(await isSelected(s, 'Sepia'), '"Sepia" not highlighted after click').toBe(true);
      if ((await modeButton(s, 'Dark Mode (Smart)').count()) > 0) {
        expect(await isSelected(s, 'Dark Mode (Smart)'), 'previous mode still highlighted').toBe(false);
      }
    } finally {
      await s.close();
    }
  });

  it('every offered mode must produce a different result for a coloured page', async () => {
    const input = await makeColorPdf();
    const renders: Record<string, Raster> = {};
    for (const mode of ['Full Invert', 'Dark Mode (Smart)', 'Sepia']) {
      let present = false;
      const { file } = await convert(input, 'modes.pdf', async (s) => {
        present = await chooseMode(s, mode);
      });
      if (present) renders[mode] = (await renderPdf(browser, file.bytes))[0];
    }
    const modes = Object.keys(renders);
    if (modes.length < 2) return; // zero or one mode left in the UI => no choice to honour
    for (let i = 0; i < modes.length; i++) {
      for (let j = i + 1; j < modes.length; j++) {
        const d = meanAbsDiff(renders[modes[i]], renders[modes[j]]);
        // eslint-disable-next-line no-console
        console.log(`[invert-colors] mean abs diff "${modes[i]}" vs "${modes[j]}" = ${d.toFixed(2)}`);
        expect(d, `"${modes[i]}" and "${modes[j]}" give the same output`).toBeGreaterThan(3);
      }
    }
  });
});

describe('invert-colors - page geometry (mixed sizes, /Rotate 90/180/270, offset MediaBox + CropBox)', () => {
  let input: Uint8Array;
  let out: DownloadedFile;

  beforeAll(async () => {
    input = await makeGeometryPdf();
    out = (
      await convert(input, 'geometry.pdf', async (s) => {
        await chooseMode(s, 'Full Invert');
      })
    ).file;
  });

  it('keeps the page count and the visible size of every page (in points)', async () => {
    const before = await loadPdf(input);
    const after = await loadPdf(out.bytes);
    expect(after.getPageCount()).toBe(before.getPageCount());
    before.getPages().forEach((p, i) => {
      const [w, h] = visibleSize(p);
      const [ow, oh] = visibleSize(after.getPage(i));
      expect(Math.abs(ow - w), `page ${i + 1} width ${ow} vs ${w}`).toBeLessThanOrEqual(1);
      expect(Math.abs(oh - h), `page ${i + 1} height ${oh} vs ${h}`).toBeLessThanOrEqual(1);
    });
  });

  it('every page is dark edge-to-edge AND the ink is exactly where it was', async () => {
    const src = await renderPdf(browser, input);
    const dst = await renderPdf(browser, out.bytes);
    expect(dst).toHaveLength(src.length);
    src.forEach((a, i) => {
      const b = dst[i];
      expect(Math.abs(b.width - a.width), `page ${i + 1} rendered width`).toBeLessThanOrEqual(1);
      expect(Math.abs(b.height - a.height), `page ${i + 1} rendered height`).toBeLessThanOrEqual(1);
      // all four corners are background in the fixture => must be dark (no un-inverted white strip left
      // by a wrong MediaBox/CropBox origin or a rotation mix-up)
      const corners: RGB[] = [pixel(b, 2, 2), pixel(b, b.width - 3, 2), pixel(b, 2, b.height - 3), pixel(b, b.width - 3, b.height - 3)];
      corners.forEach((c, k) => expect(luma(c), `page ${i + 1} corner ${k} = ${JSON.stringify(c)}`).toBeLessThan(60));
      if (a.width === b.width && a.height === b.height) {
        const mismatch = inkMismatch(a, (p) => luma(p) < 235, b, (p) => luma(p) > 40);
        expect(mismatch, `page ${i + 1} content moved`).toBeLessThan(0.08);
      }
    });
  });
});

describe('invert-colors - the document "remains functional" (ToolInfo / FAQ promise)', () => {
  it('text stays selectable/searchable, link annotation, bookmark and title survive', async () => {
    const { file } = await convert(await makeLinkedColorPdf(), 'linked.pdf');
    const after = await loadPdf(file.bytes);
    const texts = await pageTexts(file.bytes);
    expect(texts[0]).toContain('Black text');
    expect(texts[0]).toContain('Orange text');
    const annots = after.getPage(0).node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    expect(annots?.size() ?? 0, 'link annotation dropped').toBe(1);
    expect(after.catalog.get(PDFName.of('Outlines')), 'bookmarks dropped').toBeDefined();
    expect(after.getTitle()).toBe('Colour fixture');
  });

  it('inverting the inverted file gives the original look back (Full Invert is its own inverse)', async () => {
    const input = await makeColorPdf();
    const once = await convert(input, 'twice.pdf', async (s) => {
      await chooseMode(s, 'Full Invert');
    });
    const twice = await convert(once.file.bytes, once.file.filename, async (s) => {
      await chooseMode(s, 'Full Invert');
    });
    expect(twice.file.filename).toBe('twice_inverted_inverted.pdf');
    const a = (await renderPdf(browser, input))[0];
    const b = (await renderPdf(browser, twice.file.bytes))[0];
    expect(meanAbsDiff(a, b)).toBeLessThan(8);
  });
});

describe('invert-colors - bad input', () => {
  const cases: Array<[string, () => Promise<Uint8Array>]> = [
    ['zero-byte file', async () => new Uint8Array()],
    ['non-PDF bytes with a .pdf name', async () => new TextEncoder().encode('this is definitely not a pdf')],
    ['truncated PDF', async () => (await makeColorPdf()).slice(0, 300)],
  ];
  for (const [label, make] of cases) {
    it(`${label}: shows an error (no success card, no endless spinner, no uncaught exception)`, async () => {
      const s = await openTool(browser, TOOL);
      try {
        await s.upload([{ name: 'broken.pdf', mimeType: PDF, bytes: await make() }]);
        await s.run();
        const res = await s.waitForResult(30_000);
        expect(res.status).toBe('error');
        if (res.status === 'error') expect(res.message.trim().length).toBeGreaterThan(5);
        await expect.poll(() => s.actionButton().isEnabled(), { timeout: 5000 }).toBe(true);
        expect(s.pageErrors).toEqual([]);
      } finally {
        await s.close();
      }
    });
  }

  it('password-protected PDF => user-facing message, not the pdf-lib developer hint', async () => {
    const s = await openTool(browser, TOOL);
    try {
      await s.upload([{ name: 'locked.pdf', mimeType: PDF, bytes: await makeEncryptedLookingPdf() }]);
      await s.run();
      const res = await s.waitForResult(30_000);
      expect(res.status).toBe('error');
      const message = res.status === 'error' ? res.message : '';
      // eslint-disable-next-line no-console
      console.log('[invert-colors] encrypted message:', message);
      expect(message).not.toMatch(/PDFDocument\.load|ignoreEncryption/);
      expect(message).toMatch(/password|encrypted|protected/i);
    } finally {
      await s.close();
    }
  });
});

describe('invert-colors - state between runs', () => {
  it('Start Over then a different file: second download belongs to the second file', async () => {
    const s = await openTool(browser, TOOL);
    try {
      await s.upload([{ name: 'first.pdf', mimeType: PDF, bytes: await makeColorPdf(0) }]);
      await s.run();
      expect(await s.waitForResult()).toEqual({ status: 'complete' });
      const first = await s.download();
      expect(first[0].filename).toBe('first_inverted.pdf');

      await s.page.getByRole('button', { name: 'Start Over' }).click();
      await s.page.locator(`#tool-file-input-${TOOL}`).waitFor({ state: 'attached' });
      await s.upload([{ name: 'second.pdf', mimeType: PDF, bytes: await makeColorPdf(3) }]);
      await s.run();
      expect(await s.waitForResult()).toEqual({ status: 'complete' });
      const second = await s.download();
      expect(second).toHaveLength(1);
      expect(second[0].filename).toBe('second_inverted.pdf');
      expect((await loadPdf(second[0].bytes)).getPageCount()).toBe(4);
      expect(s.pageErrors).toEqual([]);
    } finally {
      await s.close();
    }
  });
});

describe('invert-colors - localisation of the settings card', () => {
  it('"Inversion mode" label and the mode names stay English on /uk', async () => {
    const s = await openTool(browser, TOOL, 'uk');
    try {
      await s.upload([{ name: 'c.pdf', mimeType: PDF, bytes: await makeColorPdf(0) }]);
      await s.actionButton().waitFor({ state: 'visible' });
      const body = (await s.page.locator('body').innerText()).replace(/\s+/g, ' ');
      expect(body).not.toContain('Inversion mode');
      expect(body).not.toMatch(/Full Invert|Dark Mode \(Smart\)/);
    } finally {
      await s.close();
    }
  });
});

describe('invert-colors - "How it works" steps', () => {
  it('step 2 promises a preview, but the page renders no preview of any kind', async () => {
    const s = await openTool(browser, TOOL);
    try {
      await s.upload([{ name: 'c.pdf', mimeType: PDF, bytes: await makeColorPdf(0) }]);
      await s.actionButton().waitFor({ state: 'visible' });
      const steps = (await s.page.locator('ol').first().innerText()).replace(/\s+/g, ' ');
      const promisesPreview = /preview/i.test(steps);
      const previews = await s.page.locator('main canvas, main img[src^="data:"], main img[src^="blob:"], main [data-preview]').count();
      // eslint-disable-next-line no-console
      console.log('[invert-colors] steps:', steps, '| preview elements:', previews);
      expect(!promisesPreview || previews > 0, `steps say "${steps}" but there is no preview element`).toBe(true);
    } finally {
      await s.close();
    }
  });
});
