/**
 * Browser tests for the Redact tool (/en/tools/redact): RedactSelector + ToolView + redactPdf.
 *
 * The user draws boxes on the pdfjs-rendered page inside the RedactSelector modal. We drive the
 * real mouse, download the result, and then
 *   - render the result with pdfjs in a scratch browser page and sample pixels (is the box black
 *     exactly where the user drew it?), and
 *   - extract text from it (is the "permanently" redacted text really gone?).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import path from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { PDFDocument, PDFRawStream, StandardFonts, decodePDFRawStream, degrees } from 'pdf-lib';
import { launchBrowser, ToolSession } from '../helpers/browser';
import { loadPdf, pageTexts } from '../helpers/fixtures';

const SECRET = 'SECRET-SSN-123-45-6789';
const PUBLIC = 'PUBLIC-INFO-KEEP-ME';
const SECRET_POS = { x: 200, y: 500, size: 14 };
const PUBLIC_POS = { x: 200, y: 300, size: 14 };

interface SecretPdfOptions {
  pages?: number;
  rotation?: number;
  mediaBox?: [number, number, number, number];
  cropBox?: [number, number, number, number];
}

async function makeSecretPdf(opts: SecretPdfOptions = {}): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < (opts.pages ?? 1); i++) {
    const page = doc.addPage([595.28, 841.89]);
    page.drawText(`${SECRET}-P${i + 1}`, { ...SECRET_POS, font });
    page.drawText(`${PUBLIC}-P${i + 1}`, { ...PUBLIC_POS, font });
    if (opts.mediaBox) page.setMediaBox(...opts.mediaBox);
    if (opts.cropBox) page.setCropBox(...opts.cropBox);
    if (opts.rotation) page.setRotation(degrees(opts.rotation));
  }
  return doc.save();
}

/** Normalised box (fractions of the rendered page, top-left origin). */
interface Box { x: number; y: number; width: number; height: number }

/** Where `needle` is displayed on the rendered page (pdfjs viewport, /Rotate + CropBox applied). */
async function locateText(bytes: Uint8Array, pageNumber: number, needle: string, pad = 6): Promise<Box> {
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.js');
  const lib = pdfjs.getDocument ? pdfjs : pdfjs.default;
  const doc = await lib.getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
  const page = await doc.getPage(pageNumber);
  const viewport = page.getViewport({ scale: 1 });
  const content = await page.getTextContent();
  const item = content.items.find((it: any) => it.str.includes(needle));
  if (!item) throw new Error(`text "${needle}" not found on page ${pageNumber}`);
  const [, , , , e, f] = item.transform as number[];
  const corners = [[e, f], [e + item.width, f], [e, f + item.height], [e + item.width, f + item.height]]
    .map(([x, y]) => viewport.convertToViewportPoint(x, y) as [number, number]);
  const xs = corners.map((c) => c[0]);
  const ys = corners.map((c) => c[1]);
  const left = Math.max(0, Math.min(...xs) - pad);
  const top = Math.max(0, Math.min(...ys) - pad);
  const right = Math.min(viewport.width, Math.max(...xs) + pad);
  const bottom = Math.min(viewport.height, Math.max(...ys) + pad);
  await doc.destroy();
  return { x: left / viewport.width, y: top / viewport.height, width: (right - left) / viewport.width, height: (bottom - top) / viewport.height };
}

const inset = (b: Box, f = 0.2): Box => ({
  x: b.x + b.width * f, y: b.y + b.height * f, width: b.width * (1 - 2 * f), height: b.height * (1 - 2 * f),
});

// ---------------------------------------------------------------------------------------------
// pdfjs renderer running in a scratch browser page (pixel truth for "where is the black box?")
// ---------------------------------------------------------------------------------------------
const PDFJS = path.resolve('node_modules/pdfjs-dist/build/pdf.min.js');
const PDFJS_WORKER = path.resolve('node_modules/pdfjs-dist/build/pdf.worker.min.js');

let browser: Browser;
let renderPage: Page;

beforeAll(async () => {
  browser = await launchBrowser();
  const ctx = await browser.newContext();
  renderPage = await ctx.newPage();
  await renderPage.goto('about:blank');
  await renderPage.addScriptTag({ path: PDFJS });
  await renderPage.addScriptTag({ path: PDFJS_WORKER }); // defines globalThis.pdfjsWorker => main-thread worker
});
afterAll(async () => { await browser?.close(); });

/** Fraction of near-black pixels inside each normalised region of the rendered page. */
async function blackFractions(bytes: Uint8Array, pageNumber: number, regions: Box[]): Promise<number[]> {
  const b64 = Buffer.from(bytes).toString('base64');
  return renderPage.evaluate(async ({ b64, pageNumber, regions }) => {
    const pdfjsLib = (window as any).pdfjsLib;
    const data = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const doc = await pdfjsLib.getDocument({ data }).promise;
    const page = await doc.getPage(pageNumber);
    const viewport = page.getViewport({ scale: 1.5 });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    const g = canvas.getContext('2d')!;
    await page.render({ canvasContext: g, viewport }).promise;
    const out: number[] = [];
    for (const r of regions) {
      const x = Math.floor(r.x * canvas.width), y = Math.floor(r.y * canvas.height);
      const w = Math.max(1, Math.floor(r.width * canvas.width)), h = Math.max(1, Math.floor(r.height * canvas.height));
      const px = g.getImageData(x, y, w, h).data;
      let black = 0;
      for (let i = 0; i < px.length; i += 4) if (px[i] < 40 && px[i + 1] < 40 && px[i + 2] < 40 && px[i + 3] > 200) black++;
      out.push(black / (w * h));
    }
    await doc.destroy();
    return out;
  }, { b64, pageNumber, regions });
}


/** ToolSession.open waits for networkidle; when other suites hammer the same server it can time out - retry. */
async function openSession(toolId: string): Promise<ToolSession> {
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

// ---------------------------------------------------------------------------------------------
// RedactSelector driver
// ---------------------------------------------------------------------------------------------
const modal = (s: ToolSession) => s.page.locator('div.fixed.inset-0.z-50');

async function openSelector(s: ToolSession): Promise<void> {
  await s.page.getByRole('button', { name: 'Select Areas to Redact' }).click();
  await waitForPageImage(s);
}

async function waitForPageImage(s: ToolSession): Promise<void> {
  const img = modal(s).locator('img');
  await img.waitFor({ state: 'visible', timeout: 60_000 });
  await s.page.waitForFunction(() => {
    const el = document.querySelector('div.fixed.inset-0.z-50 img') as HTMLImageElement | null;
    return !!el && el.complete && el.naturalWidth > 0;
  });
  await s.page.waitForTimeout(150);
}

async function gotoNextPage(s: ToolSession, expectedPage: number): Promise<void> {
  await modal(s).getByRole('button', { name: 'Next' }).click();
  await modal(s).getByText(new RegExp(`Page ${expectedPage} of`)).waitFor({ state: 'visible' });
  await s.page.waitForTimeout(300);
  await waitForPageImage(s);
}

/** Drag a rectangle on the page image; `box` is in fractions of the displayed page. */
async function drawBox(s: ToolSession, box: Box): Promise<void> {
  const img = modal(s).locator('img');
  const bb = (await img.boundingBox())!;
  const x0 = bb.x + bb.width * box.x, y0 = bb.y + bb.height * box.y;
  const x1 = bb.x + bb.width * (box.x + box.width), y1 = bb.y + bb.height * (box.y + box.height);
  await s.page.mouse.move(x0, y0);
  await s.page.mouse.down();
  await s.page.mouse.move((x0 + x1) / 2, (y0 + y1) / 2, { steps: 4 });
  await s.page.mouse.move(x1, y1, { steps: 4 });
  await s.page.mouse.up();
  await s.page.waitForTimeout(100);
}

async function applySelector(s: ToolSession): Promise<void> {
  await modal(s).getByRole('button', { name: /Apply Redaction/ }).click();
  await modal(s).waitFor({ state: 'hidden' });
}

async function redactViaUi(bytes: Uint8Array, boxesByPage: Record<number, Box[]>, name = 'statement.pdf') {
  const s = await openSession('redact');
  await s.upload([{ name, mimeType: 'application/pdf', bytes }]);
  await openSelector(s);
  let current = 1;
  for (const pageNo of Object.keys(boxesByPage).map(Number).sort((a, b) => a - b)) {
    while (current < pageNo) {
      current++;
      await gotoNextPage(s, current);
    }
    for (const box of boxesByPage[pageNo]) await drawBox(s, box);
  }
  await applySelector(s);
  await s.run();
  const result = await s.waitForResult();
  return { s, result };
}

// ---------------------------------------------------------------------------------------------

describe('redact tool page - happy path', () => {
  it('draw a box in the selector -> Apply Redaction -> download: black box sits exactly over the boxed text, rest of the page is intact', async () => {
    const input = await makeSecretPdf({ pages: 2 });
    const secretBox = await locateText(input, 1, SECRET);
    const publicBox = await locateText(input, 1, PUBLIC);

    const [before] = await blackFractions(input, 1, [inset(secretBox)]);
    expect(before).toBeLessThan(0.6); // sanity: plain text, not a black bar

    const { s, result } = await redactViaUi(input, { 1: [secretBox] });
    expect(result).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(files).toHaveLength(1);
    expect(files[0].filename).toBe('statement_redacted.pdf');

    const out = files[0].bytes;
    const doc = await loadPdf(out);
    expect(doc.getPageCount()).toBe(2);
    expect(doc.getPage(0).getSize()).toEqual({ width: 595.28, height: 841.89 });

    const [secretBlack, publicBlack] = await blackFractions(out, 1, [inset(secretBox), publicBox]);
    expect(secretBlack).toBeGreaterThan(0.98); // blacked out
    expect(publicBlack).toBeGreaterThan(0); // public line is still drawn...
    expect(publicBlack).toBeLessThan(0.6); // ...and not blacked out
    // page 2 untouched
    const [p2] = await blackFractions(out, 2, [inset(await locateText(input, 2, SECRET))]);
    expect(p2).toBeLessThan(0.6);
    expect((await pageTexts(out))[1]).toContain(`${SECRET}-P2`);

    expect(s.pageErrors).toEqual([]);
    await s.close();
  });

  it('redacts boxes on several pages (selector page navigation)', async () => {
    const input = await makeSecretPdf({ pages: 3 });
    const b1 = await locateText(input, 1, SECRET);
    const b3 = await locateText(input, 3, PUBLIC);
    const { s, result } = await redactViaUi(input, { 1: [b1], 3: [b3] });
    expect(result).toEqual({ status: 'complete' });
    const [file] = await s.download();
    const [p1] = await blackFractions(file.bytes, 1, [inset(b1)]);
    const [p2] = await blackFractions(file.bytes, 2, [inset(b1)]);
    const [p3, p3secret] = await blackFractions(file.bytes, 3, [inset(b3), inset(b1)]);
    expect(p1).toBeGreaterThan(0.98);
    expect(p2).toBeLessThan(0.6);
    expect(p3).toBeGreaterThan(0.98);
    expect(p3secret).toBeLessThan(0.6);
    expect(s.pageErrors).toEqual([]);
    await s.close();
  });

  it('refuses to run without any selected area and says why', async () => {
    const s = await openSession('redact');
    await s.upload([{ name: 'a.pdf', mimeType: 'application/pdf', bytes: await makeSecretPdf() }]);
    await s.run();
    const result = await s.waitForResult(10_000);
    expect(result.status).toBe('error');
    expect((result as any).message).toMatch(/select areas/i);
    await s.close();
  });

  it('shows a load error in the selector for a corrupt PDF instead of crashing', async () => {
    const s = await openSession('redact');
    await s.upload([{ name: 'broken.pdf', mimeType: 'application/pdf', bytes: new TextEncoder().encode('this is not a pdf') }]);
    await s.page.getByRole('button', { name: 'Select Areas to Redact' }).click();
    await expect.poll(async () => modal(s).getByText('Failed to load PDF').count(), { timeout: 30_000 }).toBeGreaterThan(0);
    expect(s.pageErrors).toEqual([]);
    await s.close();
  });

  it('Start Over forgets the previous redaction areas', async () => {
    const input = await makeSecretPdf();
    const { s, result } = await redactViaUi(input, { 1: [await locateText(input, 1, SECRET)] });
    expect(result).toEqual({ status: 'complete' });
    await s.page.getByRole('button', { name: 'Start Over' }).click();
    await s.upload([{ name: 'again.pdf', mimeType: 'application/pdf', bytes: input }]);
    await s.page.getByRole('button', { name: 'Select Areas to Redact' }).waitFor({ state: 'visible' });
    expect(await s.page.getByText(/selected$/).count()).toBe(0);
    await s.close();
  });
});

describe('redact tool page - PERMANENT removal (security promise)', () => {
  it('text under the black box is not extractable from the downloaded PDF (no orphaned copy either)', async () => {
    const input = await makeSecretPdf({ pages: 1 });
    const secretBox = await locateText(input, 1, SECRET);
    const { s, result } = await redactViaUi(input, { 1: [secretBox] });
    expect(result).toEqual({ status: 'complete' });
    const [file] = await s.download();
    const [text] = await pageTexts(file.bytes);
    await s.close();
    expect(text).not.toContain('SECRET');
    expect(text).not.toContain('123-45-6789');

    // Added by the verifier: pdf-lib writes every indirect object on save(), reachable or not, so a fix that
    // merely swaps the page (removePage/insertPage) leaves the old content stream in the file. Scan them all.
    const doc = await PDFDocument.load(file.bytes, { updateMetadata: false });
    const bodies: string[] = [Buffer.from(file.bytes).toString('latin1')];
    for (const [, obj] of doc.context.enumerateIndirectObjects()) {
      if (obj instanceof PDFRawStream) {
        try { bodies.push(Buffer.from(decodePDFRawStream(obj).decode()).toString('latin1')); } catch { /* undecodable */ }
      }
    }
    const haystack = bodies.join('\n').toLowerCase();
    const hex = Buffer.from(SECRET, 'latin1').toString('hex');
    expect(haystack.includes(SECRET.toLowerCase()) || haystack.includes(hex), 'an (orphaned) object of the download still carries the redacted text').toBe(false);
  });

  it('a filled form field under the box is removed (value gone, nothing drawn over the black box)', async () => {
    // Added by the verifier. Widget appearances are painted ABOVE page content, so a rectangle appended to
    // the page content stream ends up UNDER the field: the "redacted" value is still readable on screen.
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage([595.28, 841.89]);
    page.drawText('SSN:', { x: 50, y: 608, size: 12, font });
    const field = doc.getForm().createTextField('ssn');
    field.setText('123-45-6789');
    field.addToPage(page, { x: 100, y: 600, width: 200, height: 24 });
    const input = await doc.save();

    const H = 841.89, W = 595.28;
    const drawn: Box = { x: 90 / W, y: (H - 634) / H, width: 220 / W, height: 44 / H }; // generous box around the field
    const inner: Box = { x: 105 / W, y: (H - 620) / H, width: 190 / W, height: 16 / H }; // strictly inside the widget
    const { s, result } = await redactViaUi(input, { 1: [drawn] }, 'form.pdf');
    expect(result).toEqual({ status: 'complete' });
    const [file] = await s.download();
    await s.close();
    const [black] = await blackFractions(file.bytes, 1, [inner]);
    expect(black, 'form field appearance is rendered over the redaction box').toBeGreaterThan(0.98);
    const texts = await pageTexts(file.bytes);
    const out = await PDFDocument.load(file.bytes, { updateMetadata: false });
    const raw = Buffer.from(file.bytes).toString('latin1');
    expect(texts[0]).not.toContain('123-45-6789');
    expect(raw.includes('123-45-6789') || out.getForm().getFields().some((f) => f.getName() === 'ssn')).toBe(false);
  });
});

describe('redact tool page - box position on unusual pages', () => {
  for (const rotation of [90, 270]) {
    it(`/Rotate ${rotation} page - the black box is where the user drew it and the rest of the page is still drawn`, async () => {
      const input = await makeSecretPdf({ rotation });
      const secretBox = await locateText(input, 1, SECRET);
      const publicBox = await locateText(input, 1, PUBLIC);
      const { s, result } = await redactViaUi(input, { 1: [secretBox] });
      expect(result).toEqual({ status: 'complete' });
      const [file] = await s.download();
      const [black, publicBlack] = await blackFractions(file.bytes, 1, [inset(secretBox), publicBox]);
      await s.close();
      expect(black).toBeGreaterThan(0.98);
      // the page is now a bitmap: the public line must still be visible exactly where it was
      expect(publicBlack).toBeGreaterThan(0);
      expect(publicBlack).toBeLessThan(0.6);
      expect((await pageTexts(file.bytes))[0]).not.toContain('SECRET');
    });
  }

  it('page with offset MediaBox + CropBox - the black box is where the user drew it and the rest of the page is still drawn', async () => {
    const input = await makeSecretPdf({ mediaBox: [100, 100, 450, 650], cropBox: [120, 120, 400, 600] });
    const secretBox = await locateText(input, 1, SECRET);
    const publicBox = await locateText(input, 1, PUBLIC);
    const { s, result } = await redactViaUi(input, { 1: [secretBox] });
    expect(result).toEqual({ status: 'complete' });
    const [file] = await s.download();
    const [black, publicBlack] = await blackFractions(file.bytes, 1, [inset(secretBox), publicBox]);
    await s.close();
    expect(black).toBeGreaterThan(0.98);
    expect(publicBlack).toBeGreaterThan(0);
    expect(publicBlack).toBeLessThan(0.6);
    expect((await pageTexts(file.bytes))[0]).not.toContain('SECRET');
  });
});

describe('redact tool page - state handling', () => {
  it('replacing the uploaded file drops the areas selected for the previous file', async () => {
    const first = await makeSecretPdf({ pages: 3 });
    const second = await makeSecretPdf({ pages: 1 });
    const s = await openSession('redact');
    await s.upload([{ name: 'first.pdf', mimeType: 'application/pdf', bytes: first }]);
    await openSelector(s);
    await gotoNextPage(s, 2);
    await gotoNextPage(s, 3);
    await drawBox(s, await locateText(first, 3, SECRET)); // area on page 3 of first.pdf
    await applySelector(s);
    expect(await s.page.getByText(/1 Redaction area selected/i).count()).toBe(1);

    // user picks a different (1-page) document
    await s.upload([{ name: 'second.pdf', mimeType: 'application/pdf', bytes: second }]);
    await s.page.getByText('second.pdf').waitFor({ state: 'visible' });
    await s.page.waitForTimeout(300);

    // Expected: selection is reset, so running now asks the user to select areas.
    // Actual: stale page-3 area is kept, redactPdf silently skips it and the UI says "Done!" for an UNREDACTED file.
    await s.run();
    const result = await s.waitForResult(20_000);
    let unredacted = false;
    if (result.status === 'complete') {
      const [file] = await s.download();
      unredacted = (await pageTexts(file.bytes))[0].includes(SECRET);
    }
    await s.close();
    expect(result.status, 'tool reported success with areas that belong to the previous file').toBe('error');
    expect(unredacted).toBe(false);
  });

  it('reopening the selector shows the areas already selected and keeps them when adding another', async () => {
    const input = await makeSecretPdf({ pages: 1 });
    const s = await openSession('redact');
    await s.upload([{ name: 'a.pdf', mimeType: 'application/pdf', bytes: input }]);
    await openSelector(s);
    await drawBox(s, await locateText(input, 1, SECRET));
    await applySelector(s);
    expect(await s.page.getByText(/1 Redaction area selected/i).count()).toBe(1);

    // reopen to add a second box
    await openSelector(s);
    const totalOnReopen = await modal(s).getByText(/Total: \d+/).textContent();
    await drawBox(s, await locateText(input, 1, PUBLIC));
    await applySelector(s);
    const summary = await s.page.getByText(/\d+ Redaction areas? selected/i).textContent();
    await s.close();
    expect(totalOnReopen).toMatch(/Total: 1/);
    expect(summary).toMatch(/^2 /);
  });
});

describe('redact tool page - selector input handling', () => {
  it('areas can be drawn with a finger on a touch device (phone / tablet)', async () => {
    // ToolSession.open() builds its own context; wrap the browser so that context is a touch device.
    const touchBrowser = {
      newContext: (opts: Record<string, unknown>) => browser.newContext({ ...opts, hasTouch: true }),
    } as unknown as Browser;
    let s: ToolSession | undefined;
    for (let attempt = 0; attempt < 3 && !s; attempt++) {
      try { s = await ToolSession.open(touchBrowser, 'redact'); } catch (err) { if (attempt === 2) throw err; }
    }
    const session = s!;
    const input = await makeSecretPdf();
    await session.upload([{ name: 'a.pdf', mimeType: 'application/pdf', bytes: input }]);
    await openSelector(session);

    const box = await locateText(input, 1, SECRET);
    const bb = (await modal(session).locator('img').boundingBox())!;
    const x0 = bb.x + bb.width * box.x, y0 = bb.y + bb.height * box.y;
    const x1 = bb.x + bb.width * (box.x + box.width), y1 = bb.y + bb.height * (box.y + box.height);
    await session.page.evaluate(() => {
      (window as any).__touchStarts = 0;
      (window as any).__mouseDowns = 0;
      const img = document.querySelector('div.fixed.inset-0.z-50 img')!;
      img.addEventListener('touchstart', () => (window as any).__touchStarts++);
      img.addEventListener('mousedown', () => (window as any).__mouseDowns++);
    });
    const cdp = await session.context.newCDPSession(session.page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x0, y: y0 }] });
    for (let i = 1; i <= 6; i++) {
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove', touchPoints: [{ x: x0 + ((x1 - x0) * i) / 6, y: y0 + ((y1 - y0) * i) / 6 }],
      });
      await session.page.waitForTimeout(30);
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await session.page.waitForTimeout(300);

    const total = await modal(session).getByText(/Total: \d+/).textContent();
    const seen = await session.page.evaluate(() => ({ touchStarts: (window as any).__touchStarts, mouseDowns: (window as any).__mouseDowns }));
    await session.close();
    expect(seen.touchStarts, 'sanity: the finger drag reached the page image').toBeGreaterThan(0);
    expect(total).toMatch(/Total: 1/);
  });

  it('a new box dragged across an already drawn box is not cut off at its edge', async () => {
    // Added by the verifier. The saved-box overlays (z-index 10, pointer events ON) sit above the <img>; as soon
    // as the pointer enters one during a drag the <img> gets mouseleave -> handleMouseUp, so the new box is
    // finalised at the border of the old one (or silently dropped when it is still < 1% of the page).
    const input = await makeSecretPdf();
    const s = await openSession('redact');
    await s.upload([{ name: 'a.pdf', mimeType: 'application/pdf', bytes: input }]);
    await openSelector(s);
    await drawBox(s, { x: 0.4, y: 0.4, width: 0.2, height: 0.1 }); // box A
    await drawBox(s, { x: 0.2, y: 0.35, width: 0.6, height: 0.2 }); // box B fully contains A; the drag passes over A
    const imgWidth = (await modal(s).locator('img').boundingBox())!.width;
    const overlays = await modal(s)
      .locator('div[style*="rgba(0, 0, 0, 0.7)"]')
      .evaluateAll((els) => els.map((e) => e.getBoundingClientRect().width));
    await s.close();
    expect(overlays).toHaveLength(2);
    expect(overlays[1] / imgWidth, 'second box was truncated where the pointer entered the first box').toBeGreaterThan(0.58);
  });

  it('clicking Next twice quickly never leaves another page\'s image under the "Page 3" header', async () => {
    // Added by the verifier. The load/render effect in RedactSelector has no cancellation: every page change starts
    // a new async loadPdfDocument + render, and whichever finishes LAST wins setPageImage. With a slow page 2 and a
    // fast page 3 the header says "Page 3 of 3" while the picture is page 2 - boxes drawn on what the user sees are
    // stored with pageNumber 3, i.e. the WRONG page gets redacted. (Control: with a pause between the clicks the
    // page-3 image is shown - verified manually with the same fixture.)
    const { rgb } = await import('pdf-lib');
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    doc.addPage([595.28, 841.89]).drawText('one', { x: 200, y: 500, size: 14, font });
    const heavy = doc.addPage([595.28, 841.89]);
    for (let i = 0; i < 6000; i++) {
      heavy.drawText('heavy page two ' + i, { x: 20 + (i % 50) * 10, y: 20 + ((i * 7) % 800), size: 6, font, color: rgb(0.6, 0.6, 0.6) });
    }
    // page 3: black square in the top-left corner so it can be recognised in the rendered <img>
    doc.addPage([595.28, 841.89]).drawRectangle({ x: 0, y: 641.89, width: 200, height: 200, color: rgb(0, 0, 0) });

    const s = await openSession('redact');
    await s.upload([{ name: 'race.pdf', mimeType: 'application/pdf', bytes: await doc.save() }]);
    await openSelector(s);
    const next = modal(s).getByRole('button', { name: 'Next' });
    await next.click();
    await next.click(); // no pause: page 2 is still rendering
    await modal(s).getByText(/Page 3 of/).waitFor({ state: 'visible' });
    await s.page.waitForTimeout(8000); // let both renders settle
    await waitForPageImage(s);
    const showsPage3 = await s.page.evaluate(() => {
      const img = document.querySelector('div.fixed.inset-0.z-50 img') as HTMLImageElement;
      const c = document.createElement('canvas');
      c.width = img.naturalWidth; c.height = img.naturalHeight;
      const g = c.getContext('2d')!;
      g.drawImage(img, 0, 0);
      const d = g.getImageData(50, 50, 1, 1).data;
      return d[0] < 40 && d[1] < 40 && d[2] < 40;
    });
    await s.close();
    expect(showsPage3, 'header says "Page 3" but the rendered image belongs to another page').toBe(true);
  });

  it('a tight box around one line of small print (7pt high on A4) is accepted, not silently discarded', async () => {
    const input = await makeSecretPdf();
    const s = await openSession('redact');
    await s.upload([{ name: 'a.pdf', mimeType: 'application/pdf', bytes: input }]);
    await openSelector(s);
    const around = await locateText(input, 1, SECRET, 0);
    // 7pt tall = 0.0083 of an A4 page height; RedactSelector requires height > 0.01 (8.4pt)
    await drawBox(s, { x: around.x, y: around.y, width: around.width, height: 7 / 841.89 });
    const total = await modal(s).getByText(/Total: \d+/).textContent();
    await s.close();
    expect(total).toMatch(/Total: 1/);
  });
});
