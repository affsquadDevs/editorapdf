/**
 * Browser tests for the "Grayscale PDF" tool (/en/tools/grayscale).
 *
 * The tool promises (ToolsPanel/toolsMeta/ToolInfo/FAQ): "Convert colored PDF to black & white ...
 * converting colored text, images, and graphics into smooth shades of gray".
 * The downloaded PDF is rasterised with pdf.js in headless Chrome and the PIXELS are checked, so the
 * tests do not care how the conversion is implemented (vector rewrite, blend overlay or rasterise).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser } from 'playwright-core';
import { PDFArray, PDFName } from 'pdf-lib';
import { launchBrowser, type ToolSession, type DownloadedFile } from '../helpers/browser';
import { loadPdf, pageTexts } from '../helpers/fixtures';
import {
  openTool,
  renderPdf,
  stats,
  pixelAtPdf,
  luma,
  chroma,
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

const TOOL = 'grayscale';
const PDF = 'application/pdf';

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
});
afterAll(async () => {
  await browser?.close();
});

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

const notWhite = (p: RGB) => luma(p) < 235;

describe('grayscale - happy path on a strongly coloured PDF', () => {
  let input: Uint8Array;
  let out: DownloadedFile;
  let pages: Raster[];
  let pageErrors: string[];

  beforeAll(async () => {
    input = await makeColorPdf(2); // 3 pages
    const res = await convert(input, 'Report Q3.pdf');
    out = res.file;
    pageErrors = res.pageErrors;
    pages = await renderPdf(browser, out.bytes);
  });

  it('downloads "<name>_grayscale.pdf", a valid PDF with the same number of pages, without runtime errors', async () => {
    expect(out.filename).toBe('Report Q3_grayscale.pdf');
    expect(Buffer.from(out.bytes.slice(0, 5)).toString('latin1')).toBe('%PDF-');
    expect((await loadPdf(out.bytes)).getPageCount()).toBe(3);
    expect(pageErrors).toEqual([]);
  });

  it('sanity: the INPUT fixture really is colourful when rendered', async () => {
    const src = await renderPdf(browser, input);
    expect(stats(src[0]).colouredFraction).toBeGreaterThan(0.3);
    expect(pixelAtPdf(src[0], ...REGION.red)).toEqual([255, 0, 0]);
  });

  it('page 1 of the output must not contain a single coloured pixel', () => {
    const st = stats(pages[0]);
    const samples = Object.fromEntries(Object.entries(REGION).map(([k, [x, y]]) => [k, pixelAtPdf(pages[0], x, y)]));
    // eslint-disable-next-line no-console
    console.log('[grayscale] output page 1:', JSON.stringify(st), JSON.stringify(samples));
    expect(st.colouredFraction, `coloured pixels remain; samples=${JSON.stringify(samples)}`).toBeLessThan(0.002);
    for (const [name, p] of Object.entries(samples)) {
      expect(chroma(p as RGB), `${name} region is still coloured: ${JSON.stringify(p)}`).toBeLessThanOrEqual(12);
    }
  });

  it('EVERY page is converted, not only the first', () => {
    expect(pages).toHaveLength(3);
    pages.forEach((r, i) => {
      expect(stats(r).colouredFraction, `page ${i + 1} still has coloured pixels`).toBeLessThan(0.002);
    });
  });

  it('content stays visible: shapes, both images and text are distinguishable shades of gray on white', () => {
    const bg = pixelAtPdf(pages[0], ...REGION.background);
    expect(luma(bg)).toBeGreaterThan(240);
    expect(luma(pixelAtPdf(pages[0], ...REGION.black))).toBeLessThan(40);
    for (const key of ['red', 'green', 'blue', 'cyanCmyk', 'pngRed', 'jpgBlue'] as const) {
      const l = luma(pixelAtPdf(pages[0], ...REGION[key]));
      expect(l, `${key} vanished into the background`).toBeLessThan(240);
    }
    // the text rows must still contain ink
    let ink = 0;
    for (let x = 20; x < 380; x++) if (notWhite(pixelAtPdf(pages[0], x, 168))) ink++;
    expect(ink).toBeGreaterThan(20);
  });

  it('default method "Luminosity" => perceptual weights (green lighter than red lighter than blue)', () => {
    const red = pixelAtPdf(pages[0], ...REGION.red);
    const green = pixelAtPdf(pages[0], ...REGION.green);
    const blue = pixelAtPdf(pages[0], ...REGION.blue);
    for (const p of [red, green, blue]) expect(chroma(p)).toBeLessThanOrEqual(12);
    expect(luma(green)).toBeGreaterThan(luma(red) + 20);
    expect(luma(red)).toBeGreaterThan(luma(blue) + 15);
  });
});

describe('grayscale - "Grayscale method" option (Luminosity / Average / Desaturation)', () => {
  const methodButton = (s: ToolSession, name: string) => s.page.getByRole('button', { name, exact: true });
  const isSelected = async (s: ToolSession, name: string) => {
    const btn = methodButton(s, name);
    const pressed = await btn.getAttribute('aria-pressed');
    const cls = (await btn.getAttribute('class')) ?? '';
    return pressed === 'true' || /bg-primary-500\/20|border-primary-500/.test(cls);
  };

  it('clicking "Average" must select it (buttons have no onClick / state)', async () => {
    const s = await openTool(browser, TOOL);
    try {
      await s.upload([{ name: 'c.pdf', mimeType: PDF, bytes: await makeColorPdf() }]);
      await s.actionButton().waitFor({ state: 'visible' });
      if ((await methodButton(s, 'Average').count()) === 0) return; // option removed from the UI => nothing to honour
      expect(await isSelected(s, 'Luminosity')).toBe(true);
      await methodButton(s, 'Average').click();
      expect(await isSelected(s, 'Average'), '"Average" not highlighted after click').toBe(true);
      expect(await isSelected(s, 'Luminosity'), '"Luminosity" still highlighted after choosing Average').toBe(false);
    } finally {
      await s.close();
    }
  });

  it('"Average" => (R+G+B)/3, pure red, green and blue all become the same gray (~85)', async () => {
    let present = true;
    const { file } = await convert(await makeColorPdf(), 'avg.pdf', async (s) => {
      present = (await methodButton(s, 'Average').count()) > 0;
      if (present) await methodButton(s, 'Average').click();
    });
    if (!present) return;
    const [p1] = await renderPdf(browser, file.bytes);
    const grays = (['red', 'green', 'blue'] as const).map((k) => pixelAtPdf(p1, ...REGION[k]));
    // eslint-disable-next-line no-console
    console.log('[grayscale] Average r/g/b ->', JSON.stringify(grays));
    for (const g of grays) {
      expect(chroma(g)).toBeLessThanOrEqual(12);
      expect(Math.abs(luma(g) - 85)).toBeLessThanOrEqual(10);
    }
  });

  it('"Desaturation" => (max+min)/2, pure red, green and blue all become mid gray (~128)', async () => {
    let present = true;
    const { file } = await convert(await makeColorPdf(), 'desat.pdf', async (s) => {
      present = (await methodButton(s, 'Desaturation').count()) > 0;
      if (present) await methodButton(s, 'Desaturation').click();
    });
    if (!present) return;
    const [p1] = await renderPdf(browser, file.bytes);
    const grays = (['red', 'green', 'blue'] as const).map((k) => pixelAtPdf(p1, ...REGION[k]));
    // eslint-disable-next-line no-console
    console.log('[grayscale] Desaturation r/g/b ->', JSON.stringify(grays));
    for (const g of grays) {
      expect(chroma(g)).toBeLessThanOrEqual(12);
      expect(Math.abs(luma(g) - 128)).toBeLessThanOrEqual(10);
    }
  });
});

describe('grayscale - page geometry (mixed sizes, /Rotate 90/180/270, offset MediaBox + CropBox)', () => {
  let input: Uint8Array;
  let out: DownloadedFile;

  beforeAll(async () => {
    input = await makeGeometryPdf();
    out = (await convert(input, 'geometry.pdf')).file;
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

  it('every page is gray AND the ink is exactly where it was (no flip / shift / crop)', async () => {
    const src = await renderPdf(browser, input);
    const dst = await renderPdf(browser, out.bytes);
    expect(dst).toHaveLength(src.length);
    src.forEach((a, i) => {
      const b = dst[i];
      expect(Math.abs(b.width - a.width), `page ${i + 1} rendered width`).toBeLessThanOrEqual(1);
      expect(Math.abs(b.height - a.height), `page ${i + 1} rendered height`).toBeLessThanOrEqual(1);
      if (a.width === b.width && a.height === b.height) {
        expect(inkMismatch(a, notWhite, b, notWhite), `page ${i + 1} content moved`).toBeLessThan(0.08);
      }
      expect(stats(b).colouredFraction, `page ${i + 1} still coloured`).toBeLessThan(0.002);
    });
  });
});

describe('grayscale - nothing else is lost', () => {
  it('keeps text extractable, the link annotation, the bookmark and the document title', async () => {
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
});

describe('grayscale - bad input', () => {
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
      console.log('[grayscale] encrypted message:', message);
      expect(message).not.toMatch(/PDFDocument\.load|ignoreEncryption/);
      expect(message).toMatch(/password|encrypted|protected/i);
    } finally {
      await s.close();
    }
  });
});

describe('grayscale - state between runs', () => {
  it('Start Over then a different file: second download belongs to the second file', async () => {
    const s = await openTool(browser, TOOL);
    try {
      await s.upload([{ name: 'first.pdf', mimeType: PDF, bytes: await makeColorPdf(0) }]);
      await s.run();
      expect(await s.waitForResult()).toEqual({ status: 'complete' });
      const first = await s.download();
      expect(first[0].filename).toBe('first_grayscale.pdf');

      await s.page.getByRole('button', { name: 'Start Over' }).click();
      await s.page.locator(`#tool-file-input-${TOOL}`).waitFor({ state: 'attached' });
      await s.upload([{ name: 'second.pdf', mimeType: PDF, bytes: await makeColorPdf(3) }]);
      await s.run();
      expect(await s.waitForResult()).toEqual({ status: 'complete' });
      const second = await s.download();
      expect(second).toHaveLength(1);
      expect(second[0].filename).toBe('second_grayscale.pdf');
      expect((await loadPdf(second[0].bytes)).getPageCount()).toBe(4);
      expect(s.pageErrors).toEqual([]);
    } finally {
      await s.close();
    }
  });

  it('an error from a broken file does not block a following valid file', async () => {
    const s = await openTool(browser, TOOL);
    try {
      await s.upload([{ name: 'broken.pdf', mimeType: PDF, bytes: new TextEncoder().encode('nope') }]);
      await s.run();
      expect((await s.waitForResult(30_000)).status).toBe('error');
      await s.upload([{ name: 'good.pdf', mimeType: PDF, bytes: await makeColorPdf(0) }]);
      await s.run();
      expect(await s.waitForResult()).toEqual({ status: 'complete' });
      const files = await s.download();
      expect(files[0].filename).toBe('good_grayscale.pdf');
    } finally {
      await s.close();
    }
  });
});

describe('grayscale - localisation of the tool card', () => {
  it('settings label "Grayscale method" and the method names stay English on /uk', async () => {
    const s = await openTool(browser, TOOL, 'uk');
    try {
      await s.upload([{ name: 'c.pdf', mimeType: PDF, bytes: await makeColorPdf(0) }]);
      await s.actionButton().waitFor({ state: 'visible' });
      const body = (await s.page.locator('body').innerText()).replace(/\s+/g, ' ');
      expect(body).not.toContain('Grayscale method');
      expect(body).not.toMatch(/\bLuminosity\b|\bDesaturation\b/);
    } finally {
      await s.close();
    }
  });

  it('/uk page still shows the English upload label, action button and steps', async () => {
    const s = await openTool(browser, TOOL, 'uk');
    try {
      const body = (await s.page.locator('main, body').first().innerText()).replace(/\s+/g, ' ');
      expect(body).not.toContain('Drop a PDF to convert to grayscale');
      expect(body).not.toContain('Upload the PDF to convert to black & white');
      expect(body).not.toContain('Preview grayscale conversion');
      await s.upload([{ name: 'c.pdf', mimeType: PDF, bytes: await makeColorPdf(0) }]);
      await s.actionButton().waitFor({ state: 'visible' });
      expect((await s.actionButton().innerText()).trim()).not.toBe('Convert to Grayscale');
    } finally {
      await s.close();
    }
  });
});

describe('grayscale - "How it works" steps', () => {
  it('step 2 promises a preview, but the page renders no preview of any kind', async () => {
    const s = await openTool(browser, TOOL);
    try {
      await s.upload([{ name: 'c.pdf', mimeType: PDF, bytes: await makeColorPdf(0) }]);
      await s.actionButton().waitFor({ state: 'visible' });
      const steps = (await s.page.locator('ol').first().innerText()).replace(/\s+/g, ' ');
      const promisesPreview = /preview/i.test(steps);
      const previews = await s.page.locator('main canvas, main img[src^="data:"], main img[src^="blob:"], main [data-preview]').count();
      // eslint-disable-next-line no-console
      console.log('[grayscale] steps:', steps, '| preview elements:', previews);
      expect(!promisesPreview || previews > 0, `steps say "${steps}" but there is no preview element`).toBe(true);
    } finally {
      await s.close();
    }
  });
});
