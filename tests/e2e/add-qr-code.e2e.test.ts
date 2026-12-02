import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser, Page, Locator } from 'playwright-core';
import { launchBrowser } from '../helpers/browser';
import { makePdf, makeOffsetBoxPdf, loadPdf, pageTexts, A4 } from '../helpers/fixtures';
import { visualImages, scanRenderedPage, makeEncryptedPdf, openTool, appErrors, MM } from '../unit/content-a.helpers';

let browser: Browser;
beforeAll(async () => { browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); });

const pdf = (bytes: Uint8Array, name = 'report.pdf') => ({ name, mimeType: 'application/pdf', bytes });

const contentInput = (page: Page) => page.locator('input[placeholder="https://example.com or any text"]');
const rangeInput = (page: Page) => page.locator('input[placeholder="All or 1,3-5"]');
const sizeSlider = (page: Page) => page.locator('input[type="range"]').first();
const quick = (page: Page, label: string) => page.getByRole('button', { name: label, exact: true });

async function setSlider(slider: Locator, value: number) {
  await slider.evaluate((el, v) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setter.call(el, String(v));
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
}

/** Centre + size of the draggable overlay, normalised to the preview image (0..1, y from the top). */
async function previewOverlay(page: Page) {
  const img = page.locator('img[alt="PDF preview"]');
  await img.waitFor({ state: 'visible', timeout: 30_000 });
  const overlay = page.locator('div[role="presentation"]');
  await overlay.waitFor({ state: 'visible', timeout: 30_000 });
  await page.waitForTimeout(300);
  const ib = (await img.boundingBox())!;
  const ob = (await overlay.boundingBox())!;
  return {
    nx: (ob.x + ob.width / 2 - ib.x) / ib.width,
    ny: (ob.y + ob.height / 2 - ib.y) / ib.height,
    nw: ob.width / ib.width,
    nh: ob.height / ib.height,
  };
}

describe('add-qr-code tool page', () => {
  it('happy path: adds a scannable QR with the typed URL to every page, at the default size/position, and names the file <name>_qr.pdf', async () => {
    const s = await openTool(browser, 'add-qr-code');
    await s.upload([pdf(await makePdf({ pages: 3 }))]);
    await contentInput(s.page).fill('https://editorapdf.com/?utm=qr&x=1');
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(files).toHaveLength(1);
    expect(files[0].filename).toBe('report_qr.pdf');

    const out = files[0].bytes;
    expect((await loadPdf(out)).getPageCount()).toBe(3);
    expect(await pageTexts(out)).toEqual(['Page 1', 'Page 2', 'Page 3']);
    const pages = await visualImages(out);
    for (const p of pages) {
      expect(p.images).toHaveLength(1);
      const img = p.images[0];
      // 30 mm default, mm -> pt
      expect(img.width).toBeCloseTo(30 * MM, 1);
      expect(img.height).toBeCloseTo(30 * MM, 1);
      // default position: centre at 88% / 90% (bottom right), fully on the page
      expect(img.nx).toBeCloseTo(0.88, 3);
      expect(img.ny).toBeCloseTo(0.9, 3);
      expect(img.right).toBeLessThanOrEqual(A4[0]);
      expect(img.bottom).toBeLessThanOrEqual(A4[1]);
    }
    for (const n of [1, 3]) {
      const codes = await scanRenderedPage(s.page, out, n);
      expect(codes.map((c) => c.rawValue)).toEqual(['https://editorapdf.com/?utm=qr&x=1']);
    }
    expect(appErrors(s)).toEqual([]);
    await s.close();
  });

  it('page range "2" only stamps page 2; size slider (mm) and quick position "Top Left" are honoured', async () => {
    const s = await openTool(browser, 'add-qr-code');
    await s.upload([pdf(await makePdf({ pages: 3 }))]);
    await contentInput(s.page).fill('hello world');
    await rangeInput(s.page).fill('2');
    await setSlider(sizeSlider(s.page), 20);
    await quick(s.page, 'Top Left').click();
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const [file] = await s.download();
    const pages = await visualImages(file.bytes);
    expect(pages.map((p) => p.images.length)).toEqual([0, 1, 0]);
    const img = pages[1].images[0];
    expect(img.width).toBeCloseTo(20 * MM, 1);
    expect(img.nx).toBeCloseTo(0.08, 3);
    expect(img.ny).toBeCloseTo(0.08, 3);
    expect((await scanRenderedPage(s.page, file.bytes, 2)).map((c) => c.rawValue)).toEqual(['hello world']);
    expect(await scanRenderedPage(s.page, file.bytes, 1)).toEqual([]);
    await s.close();
  });

  it('non-Latin content (Cyrillic + CJK + emoji) round-trips through the QR', async () => {
    const s = await openTool(browser, 'add-qr-code');
    await s.upload([pdf(await makePdf({ pages: 1 }))]);
    const text = 'Привіт, світе! 你好 🚀';
    await contentInput(s.page).fill(text);
    await setSlider(sizeSlider(s.page), 50);
    await quick(s.page, 'Center').click();
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const [file] = await s.download();
    expect((await scanRenderedPage(s.page, file.bytes, 1)).map((c) => c.rawValue)).toEqual([text]);
    expect(appErrors(s)).toEqual([]);
    await s.close();
  });

  it('preview and output agree on an ordinary page (overlay centre/size == drawn centre/size)', async () => {
    const s = await openTool(browser, 'add-qr-code');
    await s.upload([pdf(await makePdf({ pages: 1 }))]);
    await contentInput(s.page).fill('https://example.com');
    await quick(s.page, 'Center Left').click();
    await setSlider(sizeSlider(s.page), 40);
    const pv = await previewOverlay(s.page);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const [file] = await s.download();
    const [p] = await visualImages(file.bytes);
    const img = p.images[0];
    expect(Math.abs(img.nx - pv.nx)).toBeLessThan(0.01);
    expect(Math.abs(img.ny - pv.ny)).toBeLessThan(0.01);
    expect(Math.abs(img.width / p.width - pv.nw)).toBeLessThan(0.015);
    await s.close();
  });

  it('BUG: on a landscape /Rotate 90 page the QR lands somewhere else than the preview shows', async () => {
    const s = await openTool(browser, 'add-qr-code');
    await s.upload([pdf(await makePdf({ pages: 1, rotations: [90] }))]);
    await contentInput(s.page).fill('https://example.com');
    const pv = await previewOverlay(s.page); // default: bottom right of what the user sees
    expect(pv.nx).toBeGreaterThan(0.8);
    expect(pv.ny).toBeGreaterThan(0.8);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const [file] = await s.download();
    const [p] = await visualImages(file.bytes);
    const img = p.images[0];
    expect({ nx: +img.nx.toFixed(2), ny: +img.ny.toFixed(2) }).toEqual({ nx: +pv.nx.toFixed(2), ny: +pv.ny.toFixed(2) });
    await s.close();
  });

  it('BUG: on a PDF with an offset MediaBox + CropBox the QR is drawn outside the visible page while the UI reports success', async () => {
    const s = await openTool(browser, 'add-qr-code');
    await s.upload([pdf(await makeOffsetBoxPdf(), 'cropped.pdf')]);
    await contentInput(s.page).fill('https://example.com/cropped');
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const [file] = await s.download();
    // what a viewer shows: the code must be there and scannable
    expect((await scanRenderedPage(s.page, file.bytes, 1)).map((c) => c.rawValue)).toEqual(['https://example.com/cropped']);
    await s.close();
  });

  it('BUG: quick position "Top Left" with a large QR (80 mm slider max) must keep the whole code on the page and scannable', async () => {
    const s = await openTool(browser, 'add-qr-code');
    await s.upload([pdf(await makePdf({ pages: 1 }))]);
    await contentInput(s.page).fill('https://example.com/large');
    await setSlider(sizeSlider(s.page), 80);
    await quick(s.page, 'Top Left').click();
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const [file] = await s.download();
    const [p] = await visualImages(file.bytes);
    const img = p.images[0];
    expect((await scanRenderedPage(s.page, file.bytes, 1)).map((c) => c.rawValue)).toEqual(['https://example.com/large']);
    expect(img.left).toBeGreaterThanOrEqual(0);
    expect(img.top).toBeGreaterThanOrEqual(0);
    await s.close();
  });

  it('BUG(low): clicking "Add QR Code" without typing anything must not produce a "Done!" PDF whose QR just says "https://"', async () => {
    const s = await openTool(browser, 'add-qr-code');
    await s.upload([pdf(await makePdf({ pages: 1 }))]);
    await s.run(); // content input still holds the pre-filled "https://"
    const res = await s.waitForResult();
    expect(res.status).toBe('error');
    await s.close();
  });

  it('empty content shows a clear error and no result', async () => {
    const s = await openTool(browser, 'add-qr-code');
    await s.upload([pdf(await makePdf({ pages: 1 }))]);
    await contentInput(s.page).fill('   ');
    await s.run();
    const res = await s.waitForResult(15_000);
    expect(res).toEqual({ status: 'error', message: 'Please enter text or a URL for the QR code' });
    expect(appErrors(s)).toEqual([]);
    await s.close();
  });

  it('content over the QR capacity shows a clear error (no crash / endless spinner)', async () => {
    const s = await openTool(browser, 'add-qr-code');
    await s.upload([pdf(await makePdf({ pages: 1 }))]);
    await contentInput(s.page).fill('a'.repeat(5000));
    await s.run();
    const res = await s.waitForResult(30_000);
    expect(res.status).toBe('error');
    expect((res as { message: string }).message).toMatch(/too big|too long|capacity/i);
    expect(await s.actionButton().isEnabled()).toBe(true);
    expect(appErrors(s)).toEqual([]);
    await s.close();
  });

  it('invalid page ranges show an error instead of a wrong result; fixing the range then works (no stale error)', async () => {
    const s = await openTool(browser, 'add-qr-code');
    await s.upload([pdf(await makePdf({ pages: 3 }))]);
    await contentInput(s.page).fill('https://example.com');
    await rangeInput(s.page).fill('3-1');
    await s.run();
    const res = await s.waitForResult(15_000);
    expect(res.status).toBe('error');
    await rangeInput(s.page).fill('1-2');
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const [file] = await s.download();
    expect((await visualImages(file.bytes)).map((p) => p.images.length)).toEqual([1, 1, 0]);
    await s.close();
  });

  it('BUG: page "7" on a 3-page PDF must not silently put the QR on page 3', async () => {
    const s = await openTool(browser, 'add-qr-code');
    await s.upload([pdf(await makePdf({ pages: 3 }))]);
    await contentInput(s.page).fill('https://example.com');
    await rangeInput(s.page).fill('7');
    await s.run();
    const res = await s.waitForResult(15_000);
    if (res.status === 'complete') {
      const [file] = await s.download();
      expect((await visualImages(file.bytes)).map((p) => p.images.length)).toEqual([0, 0, 0]);
    } else {
      expect(res.message).toMatch(/page|range/i);
    }
    await s.close();
  });

  it('corrupt / zero-byte / non-PDF uploads end in an error message, never an endless spinner', async () => {
    for (const bad of [
      { name: 'empty.pdf', mimeType: 'application/pdf', bytes: new Uint8Array(0) },
      { name: 'notes.pdf', mimeType: 'application/pdf', bytes: new TextEncoder().encode('just some text') },
      { name: 'truncated.pdf', mimeType: 'application/pdf', bytes: (await makePdf({ pages: 2 })).slice(0, 300) },
    ]) {
      const s = await openTool(browser, 'add-qr-code');
      await s.upload([bad]);
      await contentInput(s.page).fill('https://example.com');
      await s.run();
      const res = await s.waitForResult(30_000);
      expect(res.status, bad.name).toBe('error');
      expect(await s.actionButton().isEnabled()).toBe(true);
      await s.close();
    }
  });

  it('BUG(low): a password-protected PDF shows pdf-lib developer advice instead of a user message', async () => {
    const s = await openTool(browser, 'add-qr-code');
    await s.upload([pdf(await makeEncryptedPdf(), 'locked.pdf')]);
    await contentInput(s.page).fill('https://example.com');
    await s.run();
    const res = await s.waitForResult(30_000);
    expect(res.status).toBe('error');
    expect((res as { message: string }).message).not.toMatch(/PDFDocument\.load|ignoreEncryption/);
    await s.close();
  });

  it('Start Over resets everything; a second run uses the NEW file and NEW content (no stale state)', async () => {
    const s = await openTool(browser, 'add-qr-code');
    await s.upload([pdf(await makePdf({ pages: 2 }), 'first.pdf')]);
    await contentInput(s.page).fill('first-content');
    await rangeInput(s.page).fill('1');
    await quick(s.page, 'Center').click();
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const [first] = await s.download();
    expect(first.filename).toBe('first_qr.pdf');

    await s.page.getByRole('button', { name: 'Start Over' }).click();
    await s.upload([pdf(await makePdf({ pages: 3 }), 'second.pdf')]);
    expect(await contentInput(s.page).inputValue()).toBe('https://');
    expect(await rangeInput(s.page).inputValue()).toBe('');
    await contentInput(s.page).fill('second-content');
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    const second = files[files.length - 1];
    expect(second.filename).toBe('second_qr.pdf');
    const pages = await visualImages(second.bytes);
    expect(pages.map((p) => p.images.length)).toEqual([1, 1, 1]);
    expect(pages[0].images[0].nx).toBeCloseTo(0.88, 3); // back to the default position
    expect((await scanRenderedPage(s.page, second.bytes, 1)).map((c) => c.rawValue)).toEqual(['second-content']);
    expect(appErrors(s)).toEqual([]);
    await s.close();
  });

  it('dragging the QR in the preview moves it; the output follows the preview', async () => {
    const s = await openTool(browser, 'add-qr-code');
    await s.upload([pdf(await makePdf({ pages: 1 }))]);
    await contentInput(s.page).fill('https://example.com/drag');
    const img = s.page.locator('img[alt="PDF preview"]');
    const overlay = s.page.locator('div[role="presentation"]');
    await overlay.waitFor({ state: 'visible', timeout: 30_000 });
    await img.scrollIntoViewIfNeeded();
    await s.page.waitForTimeout(300);
    const ib = (await img.boundingBox())!;
    const ob = (await overlay.boundingBox())!;
    await s.page.mouse.move(ob.x + ob.width / 2, ob.y + ob.height / 2);
    await s.page.mouse.down();
    await s.page.mouse.move(ib.x + ib.width * 0.3, ib.y + ib.height * 0.4, { steps: 10 });
    await s.page.mouse.up();
    const pv = await previewOverlay(s.page);
    expect(pv.nx).toBeCloseTo(0.3, 1);
    expect(pv.ny).toBeCloseTo(0.4, 1);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const [file] = await s.download();
    const [p] = await visualImages(file.bytes);
    expect(Math.abs(p.images[0].nx - pv.nx)).toBeLessThan(0.01);
    expect(Math.abs(p.images[0].ny - pv.ny)).toBeLessThan(0.01);
    expect((await scanRenderedPage(s.page, file.bytes, 1)).map((c) => c.rawValue)).toEqual(['https://example.com/drag']);
    await s.close();
  });

  it('preview page navigation works on a multi-page PDF (1 / 3 -> 2 / 3)', async () => {
    const s = await openTool(browser, 'add-qr-code');
    await s.upload([pdf(await makePdf({ pages: 3 }))]);
    const img = s.page.locator('img[alt="PDF preview"]');
    await img.waitFor({ state: 'visible', timeout: 30_000 });
    const first = await img.getAttribute('src');
    await expect.poll(() => s.page.getByText('1 / 3').count()).toBe(1);
    await s.page.getByRole('button', { name: 'Next page' }).click();
    await expect.poll(() => s.page.getByText('2 / 3').count()).toBe(1);
    await expect.poll(async () => (await img.getAttribute('src')) !== first, { timeout: 15_000 }).toBe(true);
    expect(appErrors(s)).toEqual([]);
    await s.close();
  });

  it('BUG: with all defaults on a 4x6 in label page the QR hangs over the right page edge (cut off, unscannable)', async () => {
    const s = await openTool(browser, 'add-qr-code');
    await s.upload([pdf(await makePdf({ pages: 1, size: [288, 432] }), 'label.pdf')]);
    await contentInput(s.page).fill('https://example.com/label');
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const [file] = await s.download();
    const [p] = await visualImages(file.bytes);
    const img = p.images[0];
    expect(img.right).toBeLessThanOrEqual(p.width);
    expect(img.bottom).toBeLessThanOrEqual(p.height);
    expect((await scanRenderedPage(s.page, file.bytes, 1)).map((c) => c.rawValue)).toEqual(['https://example.com/label']);
    await s.close();
  });

  it('file names without a .pdf extension / upper-case extension still download as <base>_qr.pdf', async () => {
    const s = await openTool(browser, 'add-qr-code');
    await s.upload([pdf(await makePdf({ pages: 1 }), 'Scan 01.PDF')]);
    await contentInput(s.page).fill('x');
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const [file] = await s.download();
    expect(file.filename).toBe('Scan 01_qr.pdf');
    await s.close();
  });
});
