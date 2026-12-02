import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser } from 'playwright-core';
import { launchBrowser, ToolSession } from '../helpers/browser';
import { PDFDocument, PDFDict, PDFName } from 'pdf-lib';
import { makePdf, makeAnnotatedPdf, makeOffsetBoxPdf, pageTexts } from '../helpers/fixtures';

let browser: Browser;
beforeAll(async () => { browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); });

/* ------------------------------------------------------------------ helpers */

interface NRect { x: number; y: number; w: number; h: number }
interface VisualLink { url: string | undefined; rect: NRect }

async function openWithPdfjs(bytes: Uint8Array) {
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.js');
  const lib = pdfjs.getDocument ? pdfjs : pdfjs.default;
  return lib.getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
}

/** Link annotations with rectangles in normalized *visual* (top-left, as displayed) coordinates. */
async function visualLinks(bytes: Uint8Array, pageNumber: number): Promise<VisualLink[]> {
  const doc = await openWithPdfjs(bytes);
  const page = await doc.getPage(pageNumber);
  const viewport = page.getViewport({ scale: 1 });
  const annots = (await page.getAnnotations()).filter((a: any) => a.subtype === 'Link');
  const out = annots.map((a: any) => {
    const [x1, y1, x2, y2] = viewport.convertToViewportRectangle(a.rect);
    return {
      url: a.url ?? a.unsafeUrl,
      rect: {
        x: Math.min(x1, x2) / viewport.width,
        y: Math.min(y1, y2) / viewport.height,
        w: Math.abs(x2 - x1) / viewport.width,
        h: Math.abs(y2 - y1) / viewport.height,
      },
    };
  });
  await doc.destroy();
  return out;
}

function expectRectClose(actual: NRect, expected: NRect, tol = 0.012) {
  expect(Math.abs(actual.x - expected.x), `x ${actual.x.toFixed(3)} vs ${expected.x.toFixed(3)}`).toBeLessThan(tol);
  expect(Math.abs(actual.y - expected.y), `y ${actual.y.toFixed(3)} vs ${expected.y.toFixed(3)}`).toBeLessThan(tol);
  expect(Math.abs(actual.w - expected.w), `w ${actual.w.toFixed(3)} vs ${expected.w.toFixed(3)}`).toBeLessThan(tol);
  expect(Math.abs(actual.h - expected.h), `h ${actual.h.toFixed(3)} vs ${expected.h.toFixed(3)}`).toBeLessThan(tol);
}

const DEFAULT_RECT: NRect = { x: 0.08, y: 0.88, w: 0.42, h: 0.07 };
const pdfUpload = (bytes: Uint8Array, name = 'doc.pdf') => [{ name, mimeType: 'application/pdf', bytes }];

const urlInputs = (s: ToolSession) => s.page.locator('input[placeholder="https://example.com"]');
const labelInputs = (s: ToolSession) => s.page.locator('input[placeholder="Visible text in the box"]');
const pageInputs = (s: ToolSession) => s.page.locator('div[role="button"] input[type="number"]');
const addLink = (s: ToolSession) => s.page.getByRole('button', { name: 'Add link', exact: true }).click();
const previewImg = (s: ToolSession) => s.page.locator('img[alt="PDF preview"]');
const overlays = (s: ToolSession) => s.page.locator('div.touch-none');

async function waitForPreview(s: ToolSession) {
  await urlInputs(s).first().waitFor({ state: 'visible', timeout: 15_000 });
  await previewImg(s).waitFor({ state: 'visible', timeout: 30_000 });
  await overlays(s).first().waitFor({ state: 'visible', timeout: 15_000 });
}

/** Normalized rect of the n-th overlay box relative to the preview image, i.e. what the user sees. */
async function previewRect(s: ToolSession, n = 0): Promise<NRect> {
  const img = await previewImg(s).boundingBox();
  const box = await overlays(s).nth(n).boundingBox();
  if (!img || !box) throw new Error('preview not rendered');
  return { x: (box.x - img.x) / img.width, y: (box.y - img.y) / img.height, w: box.width / img.width, h: box.height / img.height };
}

/**
 * Scrolls the preview image to the middle of the viewport and waits until the scroll position is stable.
 * globals.css sets `scroll-behavior: smooth`, so a plain scrollIntoView() is animated and raw mouse
 * coordinates measured right after it go stale (the drag / resize then misses the box).
 */
async function bringPreviewIntoView(s: ToolSession) {
  await previewImg(s).evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' as ScrollBehavior }));
  let last = Number.NaN;
  for (let i = 0; i < 40; i++) {
    const y = await s.page.evaluate(() => window.scrollY);
    if (y === last) break;
    last = y;
    await s.page.waitForTimeout(150);
  }
}

/* -------------------------------------------------------------------- tests */

describe('add-hyperlinks tool page', () => {
  it('happy path: URL + label on page 2 -> link annotation + visible label in the download', async () => {
    const s = await ToolSession.open(browser, 'add-hyperlinks');
    await s.upload(pdfUpload(await makePdf({ pages: 3 }), 'Brochure.pdf'));
    await waitForPreview(s);
    await urlInputs(s).first().fill('https://editorapdf.com/pricing?ref=pdf');
    await labelInputs(s).first().fill('See pricing');
    await pageInputs(s).first().fill('2');
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(files).toHaveLength(1);
    expect(files[0].filename).toBe('Brochure_hyperlinked.pdf');
    expect(await visualLinks(files[0].bytes, 1)).toEqual([]);
    const links = await visualLinks(files[0].bytes, 2);
    expect(links).toHaveLength(1);
    expect(links[0].url).toBe('https://editorapdf.com/pricing?ref=pdf');
    expectRectClose(links[0].rect, DEFAULT_RECT, 0.003);
    const texts = await pageTexts(files[0].bytes);
    expect(texts[1]).toContain('See pricing');
    expect(texts[0]).toBe('Page 1');
    expect(s.pageErrors).toEqual([]);
    await s.close();
  });

  it('no label -> invisible link, page text unchanged; bare domain upgraded to https; existing annotations kept', async () => {
    const s = await ToolSession.open(browser, 'add-hyperlinks');
    await s.upload(pdfUpload(await makeAnnotatedPdf()));
    await waitForPreview(s);
    await urlInputs(s).first().fill('  editorapdf.com/tools ');
    await labelInputs(s).first().fill('');
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const [file] = await s.download();
    const links = await visualLinks(file.bytes, 1);
    expect(links.map((l) => l.url).sort()).toEqual(['https://editorapdf.com/tools', 'https://example.com/']);
    expect(await pageTexts(file.bytes)).toEqual(['Page 1', 'Page 2']);
    await s.close();
  });

  it('several links on several pages + mailto', async () => {
    const s = await ToolSession.open(browser, 'add-hyperlinks');
    await s.upload(pdfUpload(await makePdf({ pages: 3 })));
    await waitForPreview(s);
    await urlInputs(s).nth(0).fill('https://one.example');
    await addLink(s);
    await urlInputs(s).nth(1).fill('mailto:hello@example.com');
    await addLink(s);
    await urlInputs(s).nth(2).fill('https://three.example');
    const pages = await pageInputs(s).evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
    expect(pages).toEqual(['1', '2', '3']);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const [file] = await s.download();
    expect((await visualLinks(file.bytes, 1)).map((l) => l.url)).toEqual(['https://one.example/']);
    expect((await visualLinks(file.bytes, 2)).map((l) => l.url)).toEqual(['mailto:hello@example.com']);
    expect((await visualLinks(file.bytes, 3)).map((l) => l.url)).toEqual(['https://three.example/']);
    await s.close();
  });

  it('dragging the box in the preview moves the link: output rect == what the preview showed', async () => {
    const s = await ToolSession.open(browser, 'add-hyperlinks');
    await s.upload(pdfUpload(await makePdf({ pages: 1 })));
    await waitForPreview(s);
    const before = await previewRect(s);
    expectRectClose(before, DEFAULT_RECT, 0.02);
    // the preview sits below the fold: bring the whole image into the viewport before using raw mouse coordinates
    await bringPreviewIntoView(s);
    const box = (await overlays(s).first().boundingBox())!;
    const img = (await previewImg(s).boundingBox())!;
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    await s.page.mouse.move(cx, cy);
    await s.page.mouse.down();
    await s.page.mouse.move(cx + img.width * 0.1, cy - img.height * 0.25, { steps: 8 });
    await s.page.mouse.move(cx + img.width * 0.2, cy - img.height * 0.5, { steps: 8 });
    await s.page.mouse.up();
    await s.page.waitForTimeout(300);
    const after = await previewRect(s);
    expect(after.y).toBeLessThan(before.y - 0.4);
    expect(after.x).toBeGreaterThan(before.x + 0.15);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const [file] = await s.download();
    const links = await visualLinks(file.bytes, 1);
    expect(links).toHaveLength(1);
    expectRectClose(links[0].rect, after);
    await s.close();
  });

  it('resizing the box with the corner handle changes the link size: output rect == preview', async () => {
    const s = await ToolSession.open(browser, 'add-hyperlinks');
    await s.upload(pdfUpload(await makePdf({ pages: 1 })));
    await waitForPreview(s);
    await bringPreviewIntoView(s);
    const before = await previewRect(s);
    const img = (await previewImg(s).boundingBox())!;
    const handle = (await s.page.getByRole('button', { name: 'Resize' }).boundingBox())!;
    const hx = handle.x + handle.width / 2;
    const hy = handle.y + handle.height / 2;
    await s.page.mouse.move(hx, hy);
    await s.page.mouse.down();
    await s.page.mouse.move(hx + img.width * 0.15, hy - img.height * 0.01, { steps: 6 });
    await s.page.mouse.move(hx + img.width * 0.3, hy - img.height * 0.02, { steps: 6 });
    await s.page.mouse.up();
    await s.page.waitForTimeout(300);
    const after = await previewRect(s);
    expect(after.w).toBeGreaterThan(before.w + 0.2);
    expect(Math.abs(after.x - before.x)).toBeLessThan(0.01);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const [file] = await s.download();
    const links = await visualLinks(file.bytes, 1);
    expectRectClose(links[0].rect, after, 0.02);
    await s.close();
  });

  it.each([90, 180, 270])('BUG: /Rotate %i page – link lands where the preview showed it', async (rot) => {
    const s = await ToolSession.open(browser, 'add-hyperlinks');
    await s.upload(pdfUpload(await makePdf({ pages: 1, rotations: [rot] }), `rot${rot}.pdf`));
    await waitForPreview(s);
    const shown = await previewRect(s);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const [file] = await s.download();
    const links = await visualLinks(file.bytes, 1);
    expect(links).toHaveLength(1);
    expectRectClose(links[0].rect, shown, 0.02);
    await s.close();
  });

  it('BUG: CropBox / MediaBox with non-zero origin – link lands where the preview showed it', async () => {
    const s = await ToolSession.open(browser, 'add-hyperlinks');
    await s.upload(pdfUpload(await makeOffsetBoxPdf(), 'offset.pdf'));
    await waitForPreview(s);
    const shown = await previewRect(s);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const [file] = await s.download();
    const links = await visualLinks(file.bytes, 1);
    expect(links).toHaveLength(1);
    expectRectClose(links[0].rect, shown, 0.02);
    await s.close();
  });

  it('BUG: Cyrillic label (uk locale) – tool must not fail with "WinAnsi cannot encode"', async () => {
    const s = await ToolSession.open(browser, 'add-hyperlinks', 'uk');
    await s.upload(pdfUpload(await makePdf({ pages: 1 })));
    await urlInputs(s).first().waitFor({ state: 'visible', timeout: 15_000 });
    await previewImg(s).waitFor({ state: 'visible', timeout: 30_000 });
    // the label input is the 2nd text input of the row card
    await s.page.locator('div[role="button"] input[type="text"]').nth(1).fill('Перейти на сайт');
    await s.run();
    const r = await s.waitForResult();
    expect(r).toEqual({ status: 'complete' });
    const [file] = await s.download();
    expect(await visualLinks(file.bytes, 1)).toHaveLength(1);
    // the label must be visible in some form: real text, or an image XObject drawn on the page
    const text = (await pageTexts(file.bytes))[0];
    const doc = await PDFDocument.load(file.bytes);
    const xobjects = doc.getPage(0).node.Resources()?.lookupMaybe(PDFName.of('XObject'), PDFDict);
    const hasImage = !!xobjects && xobjects.keys().length > 0;
    expect(text.includes('Перейти на сайт') || hasImage, 'label is neither text nor image on the page').toBe(true);
    await s.close();
  });

  it('BUG: a newly added row left at its default "https://" must be reported, not written as a dead link', async () => {
    const s = await ToolSession.open(browser, 'add-hyperlinks');
    await s.upload(pdfUpload(await makePdf({ pages: 2 })));
    await waitForPreview(s);
    await addLink(s); // second row: url "https://", untouched
    await s.run();
    const r = await s.waitForResult();
    if (r.status === 'complete') {
      const [file] = await s.download();
      const urls = [...(await visualLinks(file.bytes, 1)), ...(await visualLinks(file.bytes, 2))].map((l) => l.url);
      // eslint-disable-next-line no-console
      console.log('links written:', JSON.stringify(urls));
    }
    expect(r.status).toBe('error');
    await s.close();
  });

  it('BUG: spaces can be typed with the keyboard into the label input (row card onKeyDown swallows Space from its child inputs)', async () => {
    // .fill() sets the value directly and hides this bug; a real user types key by key.
    const s = await ToolSession.open(browser, 'add-hyperlinks');
    await s.upload(pdfUpload(await makePdf({ pages: 1 })));
    await waitForPreview(s);
    const label = labelInputs(s).first();
    await label.fill('');
    await label.click();
    await s.page.keyboard.type('See our pricing page', { delay: 15 });
    expect(await label.inputValue()).toBe('See our pricing page');
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const [file] = await s.download();
    expect((await pageTexts(file.bytes))[0]).toContain('See our pricing page');
    await s.close();
  });

  it('javascript: URL is refused with a visible error', async () => {
    const s = await ToolSession.open(browser, 'add-hyperlinks');
    await s.upload(pdfUpload(await makePdf({ pages: 1 })));
    await waitForPreview(s);
    await urlInputs(s).first().fill('javascript:alert(1)');
    await s.run();
    const r = await s.waitForResult();
    expect(r.status).toBe('error');
    if (r.status === 'error') expect(r.message).toMatch(/Unsupported URL scheme/);
    await s.close();
  });

  it('empty URL is refused with a visible error', async () => {
    const s = await ToolSession.open(browser, 'add-hyperlinks');
    await s.upload(pdfUpload(await makePdf({ pages: 1 })));
    await waitForPreview(s);
    await urlInputs(s).first().fill('   ');
    await s.run();
    const r = await s.waitForResult();
    expect(r.status).toBe('error');
    if (r.status === 'error') expect(r.message).toMatch(/valid URL/i);
    await s.close();
  });

  it('BUG: changing a link\'s page number moves the preview to that page so the box can be positioned', async () => {
    const s = await ToolSession.open(browser, 'add-hyperlinks');
    await s.upload(pdfUpload(await makePdf({ pages: 3 })));
    await waitForPreview(s);
    await pageInputs(s).first().fill('3');
    await s.page.waitForTimeout(1500);
    const indicator = await s.page.locator('span.tabular-nums').first().textContent();
    expect(indicator?.replace(/\s+/g, '')).toBe('3/3');
    expect(await overlays(s).count()).toBe(1);
    await s.close();
  });

  it('Start Over resets rows; second run is independent of the first', async () => {
    const s = await ToolSession.open(browser, 'add-hyperlinks');
    await s.upload(pdfUpload(await makePdf({ pages: 2 })));
    await waitForPreview(s);
    await urlInputs(s).first().fill('https://first.example');
    await addLink(s);
    await urlInputs(s).nth(1).fill('https://first-b.example');
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    await s.page.getByRole('button', { name: 'Start Over' }).click();
    await s.upload(pdfUpload(await makePdf({ pages: 1 }), 'second.pdf'));
    await waitForPreview(s);
    expect(await urlInputs(s).count()).toBe(1);
    await urlInputs(s).first().fill('https://second.example');
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const [file] = await s.download();
    expect(file.filename).toBe('second_hyperlinked.pdf');
    expect((await visualLinks(file.bytes, 1)).map((l) => l.url)).toEqual(['https://second.example/']);
    await s.close();
  });

  it('corrupt upload ends in a visible error (no crash, no endless spinner)', async () => {
    const s = await ToolSession.open(browser, 'add-hyperlinks');
    await s.upload([{ name: 'broken.pdf', mimeType: 'application/pdf', bytes: new TextEncoder().encode('%PDF-1.4 nope') }]);
    await s.page.waitForTimeout(1500);
    await s.run();
    const r = await s.waitForResult(20_000);
    expect(r.status).toBe('error');
    expect(s.pageErrors).toEqual([]);
    await s.close();
  });
});
