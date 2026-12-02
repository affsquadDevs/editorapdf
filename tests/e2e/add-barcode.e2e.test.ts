import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser, Page, Locator } from 'playwright-core';
import { launchBrowser } from '../helpers/browser';
import { makePdf, makeOffsetBoxPdf, loadPdf, pageTexts, A4 } from '../helpers/fixtures';
import { visualImages, scanRenderedPage, openTool, appErrors, MM } from '../unit/content-a.helpers';

let browser: Browser;
beforeAll(async () => { browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); });

const pdf = (bytes: Uint8Array, name = 'labels.pdf') => ({ name, mimeType: 'application/pdf', bytes });

const typeButton = (page: Page, label: string) => page.getByRole('button', { name: label, exact: true });
const dataInput = (page: Page) => page.locator('p:text-is("Barcode data") + input');
const rangeInput = (page: Page) => page.locator('input[placeholder="All or 1,3-5"]');
const widthSlider = (page: Page) => page.locator('input[type="range"]').nth(0);
const heightSlider = (page: Page) => page.locator('input[type="range"]').nth(1);
const quick = (page: Page, label: string) => page.getByRole('button', { name: label, exact: true });

async function setSlider(slider: Locator, value: number) {
  await slider.evaluate((el, v) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setter.call(el, String(v));
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
}

/** Overlay box + the barcode bitmap shown inside it, normalised to the preview page image. */
async function previewOverlay(page: Page) {
  const img = page.locator('img[alt="PDF preview"]');
  await img.waitFor({ state: 'visible', timeout: 30_000 });
  const overlay = page.locator('div[role="presentation"]');
  await overlay.waitFor({ state: 'visible', timeout: 30_000 });
  await page.waitForTimeout(400);
  const ib = (await img.boundingBox())!;
  const ob = (await overlay.boundingBox())!;
  const bb = (await overlay.locator('img').boundingBox())!;
  return {
    nx: (ob.x + ob.width / 2 - ib.x) / ib.width,
    ny: (ob.y + ob.height / 2 - ib.y) / ib.height,
    /** overlay box size in PDF points */
    boxW: (ob.width / ib.width) * A4[0],
    boxH: (ob.height / ib.height) * A4[1],
    /** aspect ratio of the barcode picture the user actually sees inside the box */
    shownAspect: bb.width / bb.height,
  };
}

async function runAndDownload(s: Awaited<ReturnType<typeof openTool>>) {
  await s.run();
  expect(await s.waitForResult()).toEqual({ status: 'complete' });
  const files = await s.download();
  return files[files.length - 1];
}

describe('add-barcode tool page', () => {
  it('happy path: default Code 128 on every page, 55 x 18 mm at bottom centre, scannable, named <name>_barcode.pdf', async () => {
    const s = await openTool(browser, 'add-barcode');
    await s.upload([pdf(await makePdf({ pages: 2 }))]);
    const file = await runAndDownload(s);
    expect(file.filename).toBe('labels_barcode.pdf');
    expect((await loadPdf(file.bytes)).getPageCount()).toBe(2);
    expect(await pageTexts(file.bytes)).toEqual(['Page 1', 'Page 2']);
    const pages = await visualImages(file.bytes);
    for (const p of pages) {
      expect(p.images).toHaveLength(1);
      const img = p.images[0];
      expect(img.width).toBeCloseTo(55 * MM, 1);
      expect(img.height).toBeCloseTo(18 * MM, 1);
      expect(img.nx).toBeCloseTo(0.5, 3);
      expect(img.ny).toBeCloseTo(0.92, 3);
      expect(img.upright).toBe(true);
      expect(img.bottom).toBeLessThanOrEqual(A4[1]);
    }
    const codes = await scanRenderedPage(s.page, file.bytes, 2);
    expect(codes).toEqual([{ format: 'code_128', rawValue: '1234567890128' }]);
    expect(appErrors(s)).toEqual([]);
    await s.close();
  });

  const linear: Array<{ label: string; data: string; format: string; expected: RegExp }> = [
    { label: 'Code 128', data: 'INV-2024/000187', format: 'code_128', expected: /^INV-2024\/000187$/ },
    { label: 'Code 39', data: 'abc-123', format: 'code_39', expected: /^ABC-123$/ }, // Code 39 has no lower case => upper-cased
    { label: 'EAN-13', data: '5901234123457', format: 'ean_13', expected: /^5901234123457$/ },
    { label: 'EAN-13', data: '590123412345', format: 'ean_13', expected: /^5901234123457$/ }, // check digit is appended
    { label: 'UPC-A', data: '036000291452', format: 'ean_13|upc_a', expected: /^0?036000291452$/ },
    { label: 'ITF-14', data: '1540014128876', format: 'itf', expected: /^1540014128876\d$/ },
  ];
  for (const c of linear) {
    it(`${c.label} "${c.data}" is drawn and decodes back to the data`, async () => {
      const s = await openTool(browser, 'add-barcode');
      await s.upload([pdf(await makePdf({ pages: 1 }))]);
      await typeButton(s.page, c.label).click();
      await dataInput(s.page).fill(c.data);
      await setSlider(widthSlider(s.page), 80);
      await setSlider(heightSlider(s.page), 25);
      await quick(s.page, 'Center').click();
      const file = await runAndDownload(s);
      const [p] = await visualImages(file.bytes);
      expect(p.images).toHaveLength(1);
      expect(p.images[0].width).toBeCloseTo(80 * MM, 1);
      expect(p.images[0].height).toBeCloseTo(25 * MM, 1);
      const codes = await scanRenderedPage(s.page, file.bytes, 1);
      expect(codes).toHaveLength(1);
      expect(codes[0].format).toMatch(new RegExp(`^(${c.format})$`));
      expect(codes[0].rawValue).toMatch(c.expected);
      expect(appErrors(s)).toEqual([]);
      await s.close();
    });
  }

  it('BUG: type "QR Code" is stretched into the 55 x 18 mm barcode box => distorted, unscannable QR (the preview shows a proper square)', async () => {
    const s = await openTool(browser, 'add-barcode');
    await s.upload([pdf(await makePdf({ pages: 1 }))]);
    await typeButton(s.page, 'QR Code').click();
    await dataInput(s.page).fill('https://example.com/from-barcode-tool');
    await quick(s.page, 'Center').click();
    const pv = await previewOverlay(s.page);
    expect(pv.shownAspect).toBeCloseTo(1, 1); // preview: square QR letter-boxed inside the box
    const file = await runAndDownload(s);
    const [p] = await visualImages(file.bytes);
    const img = p.images[0];
    const codes = await scanRenderedPage(s.page, file.bytes, 1);
    expect(codes.map((c) => c.rawValue)).toEqual(['https://example.com/from-barcode-tool']);
    expect(img.width / img.height).toBeCloseTo(1, 1);
    await s.close();
  });

  it('BUG(low): linear barcode - the output is stretched to fill the box while the preview letter-boxes it (preview != result, digits distorted)', async () => {
    const s = await openTool(browser, 'add-barcode');
    await s.upload([pdf(await makePdf({ pages: 1 }))]);
    // all defaults: Code 128 "1234567890128", 55 x 18 mm
    const pv = await previewOverlay(s.page);
    const file = await runAndDownload(s);
    const [p] = await visualImages(file.bytes);
    const img = p.images[0];
    // what you see (aspect of the barcode picture in the preview) must be what you get
    expect(Math.abs(img.width / img.height - pv.shownAspect) / pv.shownAspect).toBeLessThan(0.08);
    await s.close();
  });

  it('BUG: quick position "Top Left" at the DEFAULT size cuts the barcode off at the page edge (unscannable)', async () => {
    const s = await openTool(browser, 'add-barcode');
    await s.upload([pdf(await makePdf({ pages: 1 }))]);
    await quick(s.page, 'Top Left').click();
    const file = await runAndDownload(s);
    const [p] = await visualImages(file.bytes);
    const img = p.images[0];
    const codes = await scanRenderedPage(s.page, file.bytes, 1);
    expect(codes.map((c) => c.rawValue)).toEqual(['1234567890128']);
    expect(img.left).toBeGreaterThanOrEqual(0);
    expect(img.right).toBeLessThanOrEqual(p.width);
    await s.close();
  });

  it('BUG: quick position "Bottom Right" at the DEFAULT size cuts the barcode off at the page edge (unscannable)', async () => {
    const s = await openTool(browser, 'add-barcode');
    await s.upload([pdf(await makePdf({ pages: 1 }))]);
    await quick(s.page, 'Bottom Right').click();
    const file = await runAndDownload(s);
    const [p] = await visualImages(file.bytes);
    const img = p.images[0];
    expect(img.right).toBeLessThanOrEqual(p.width);
    expect((await scanRenderedPage(s.page, file.bytes, 1)).map((c) => c.rawValue)).toEqual(['1234567890128']);
    await s.close();
  });

  it('preview and output agree on position and box size on an ordinary page', async () => {
    const s = await openTool(browser, 'add-barcode');
    await s.upload([pdf(await makePdf({ pages: 1 }))]);
    await quick(s.page, 'Center').click();
    await setSlider(widthSlider(s.page), 70);
    await setSlider(heightSlider(s.page), 30);
    const pv = await previewOverlay(s.page);
    const file = await runAndDownload(s);
    const [p] = await visualImages(file.bytes);
    const img = p.images[0];
    expect(Math.abs(img.nx - pv.nx)).toBeLessThan(0.01);
    expect(Math.abs(img.ny - pv.ny)).toBeLessThan(0.01);
    expect(Math.abs(img.width - pv.boxW)).toBeLessThan(6);
    expect(Math.abs(img.height - pv.boxH)).toBeLessThan(6);
    await s.close();
  });

  it('BUG: on a landscape /Rotate 90 page the barcode is drawn sideways and not where the preview shows it', async () => {
    const s = await openTool(browser, 'add-barcode');
    await s.upload([pdf(await makePdf({ pages: 1, rotations: [90] }))]);
    const img0 = s.page.locator('img[alt="PDF preview"]');
    await img0.waitFor({ state: 'visible', timeout: 30_000 });
    const overlay = s.page.locator('div[role="presentation"]');
    await overlay.waitFor({ state: 'visible', timeout: 30_000 });
    await s.page.waitForTimeout(400);
    const ib = (await img0.boundingBox())!;
    const ob = (await overlay.boundingBox())!;
    const pv = { nx: (ob.x + ob.width / 2 - ib.x) / ib.width, ny: (ob.y + ob.height / 2 - ib.y) / ib.height };
    expect(pv.nx).toBeCloseTo(0.5, 1); // preview: bottom centre of the landscape page
    expect(pv.ny).toBeGreaterThan(0.85);
    const file = await runAndDownload(s);
    const [p] = await visualImages(file.bytes);
    const img = p.images[0];
    expect({ nx: +img.nx.toFixed(2), ny: +img.ny.toFixed(2), upright: img.upright }).toEqual({
      nx: +pv.nx.toFixed(2),
      ny: +pv.ny.toFixed(2),
      upright: true,
    });
    await s.close();
  });

  it('BUG: on a PDF with an offset MediaBox + CropBox the barcode ends up outside the visible page while the UI says "Done!"', async () => {
    const s = await openTool(browser, 'add-barcode');
    await s.upload([pdf(await makeOffsetBoxPdf(), 'cropped.pdf')]);
    const file = await runAndDownload(s);
    expect((await scanRenderedPage(s.page, file.bytes, 1)).map((c) => c.rawValue)).toEqual(['1234567890128']);
    await s.close();
  });

  const invalid: Array<{ label: string; data: string; message: RegExp }> = [
    { label: 'EAN-13', data: '12345', message: /EAN-13 requires 12 or 13 digits/ },
    { label: 'EAN-13', data: '5901234123458', message: /not a valid input|check digit|checksum/i }, // wrong check digit
    { label: 'UPC-A', data: '1234567890128', message: /UPC-A requires 11 or 12 digits/ }, // = the pre-filled default data
    { label: 'ITF-14', data: '12345', message: /ITF-14 requires 13 or 14 digits/ },
    { label: 'Code 39', data: 'under_score', message: /not a valid input|invalid|Code ?39/i },
    { label: 'Code 128', data: 'Привіт', message: /not a valid input|invalid|Code ?128/i },
  ];
  for (const c of invalid) {
    it(`invalid ${c.label} data "${c.data}" => clear error, no crash, no "Done!"`, async () => {
      const s = await openTool(browser, 'add-barcode');
      await s.upload([pdf(await makePdf({ pages: 1 }))]);
      await typeButton(s.page, c.label).click();
      await dataInput(s.page).fill(c.data);
      await s.run();
      const res = await s.waitForResult(30_000);
      expect(res.status).toBe('error');
      expect((res as { message: string }).message).toMatch(c.message);
      expect(await s.actionButton().isEnabled()).toBe(true);
      expect(appErrors(s)).toEqual([]);
      await s.close();
    });
  }

  it('empty data => "Please enter barcode data"', async () => {
    const s = await openTool(browser, 'add-barcode');
    await s.upload([pdf(await makePdf({ pages: 1 }))]);
    await dataInput(s.page).fill('  ');
    await s.run();
    expect(await s.waitForResult(15_000)).toEqual({ status: 'error', message: 'Please enter barcode data' });
    await s.close();
  });

  it('page range "1,3" only stamps pages 1 and 3; a reversed range is an error', async () => {
    const s = await openTool(browser, 'add-barcode');
    await s.upload([pdf(await makePdf({ pages: 3 }))]);
    await rangeInput(s.page).fill('3-1');
    await s.run();
    expect((await s.waitForResult(15_000)).status).toBe('error');
    await rangeInput(s.page).fill('1, 3');
    const file = await runAndDownload(s);
    expect((await visualImages(file.bytes)).map((p) => p.images.length)).toEqual([1, 0, 1]);
    await s.close();
  });

  it('BUG: page "7" on a 3-page PDF must not silently put the barcode on page 3', async () => {
    const s = await openTool(browser, 'add-barcode');
    await s.upload([pdf(await makePdf({ pages: 3 }))]);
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

  it('corrupt / zero-byte uploads end in an error message, never an endless spinner', async () => {
    for (const bad of [
      { name: 'empty.pdf', mimeType: 'application/pdf', bytes: new Uint8Array(0) },
      { name: 'notes.pdf', mimeType: 'application/pdf', bytes: new TextEncoder().encode('just some text') },
    ]) {
      const s = await openTool(browser, 'add-barcode');
      await s.upload([bad]);
      await s.run();
      const res = await s.waitForResult(30_000);
      expect(res.status, bad.name).toBe('error');
      expect(await s.actionButton().isEnabled()).toBe(true);
      await s.close();
    }
  });

  it('dragging the barcode in the preview moves it; the output follows the preview', async () => {
    const s = await openTool(browser, 'add-barcode');
    await s.upload([pdf(await makePdf({ pages: 1 }))]);
    const img = s.page.locator('img[alt="PDF preview"]');
    const overlay = s.page.locator('div[role="presentation"]');
    await overlay.waitFor({ state: 'visible', timeout: 30_000 });
    await img.scrollIntoViewIfNeeded();
    await s.page.waitForTimeout(300);
    const ib = (await img.boundingBox())!;
    const ob = (await overlay.boundingBox())!;
    await s.page.mouse.move(ob.x + ob.width / 2, ob.y + ob.height / 2);
    await s.page.mouse.down();
    await s.page.mouse.move(ib.x + ib.width * 0.5, ib.y + ib.height * 0.3, { steps: 10 });
    await s.page.mouse.up();
    const pv = await previewOverlay(s.page);
    expect(pv.nx).toBeCloseTo(0.5, 1);
    expect(pv.ny).toBeCloseTo(0.3, 1);
    const file = await runAndDownload(s);
    const [p] = await visualImages(file.bytes);
    expect(Math.abs(p.images[0].nx - pv.nx)).toBeLessThan(0.01);
    expect(Math.abs(p.images[0].ny - pv.ny)).toBeLessThan(0.01);
    await s.close();
  });

  // Added by the content-a verifier. BarcodePreview's page-load effect (BarcodePreview.tsx:103-138) declares `cancelled`
  // but never returns a cleanup, so a slow earlier load overwrites a newer one. QrCodePreview has the cleanup and is fine.
  it('BUG(low): preview race - flipping to page 2 while a heavy page 1 is still rendering must end up showing page 2', async () => {
    const { PDFDocument, StandardFonts } = await import('pdf-lib');
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const p1 = doc.addPage(A4);
    for (let i = 0; i < 60000; i++) {
      p1.drawText('HEAVY', { x: 20 + ((i * 37) % 520), y: 20 + ((i * 53) % 800), size: 6, font });
    }
    doc.addPage(A4).drawText('LIGHT PAGE TWO', { x: 50, y: 700, size: 30, font });
    const s = await openTool(browser, 'add-barcode');
    await s.upload([pdf(await doc.save(), 'heavy.pdf')]);
    const next = s.page.getByRole('button', { name: 'Next page' });
    await next.waitFor({ state: 'visible', timeout: 90_000 }); // page count known, page 1 still rendering
    await next.click();
    await s.page.getByText('2 / 2').waitFor({ state: 'visible', timeout: 30_000 });
    const img = s.page.locator('img[alt="PDF preview"]');
    await img.waitFor({ state: 'visible', timeout: 120_000 });
    await s.page.waitForTimeout(15_000); // let every pending load settle
    const darkFraction = await img.evaluate((el) => {
      const im = el as HTMLImageElement;
      const c = document.createElement('canvas');
      c.width = 200;
      c.height = Math.round((200 * im.naturalHeight) / im.naturalWidth);
      const ctx = c.getContext('2d')!;
      ctx.drawImage(im, 0, 0, c.width, c.height);
      const d = ctx.getImageData(0, 0, c.width, c.height).data;
      let dark = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] < 600) dark++;
      return dark / (d.length / 4);
    });
    // page 2 is almost white; page 1 is covered with text. The label says "2 / 2", so the picture must be page 2.
    expect(darkFraction).toBeLessThan(0.1);
    await s.close();
  });

  it('BUG(low): the error of a failed run stays on screen after the broken file has been replaced by a good one', async () => {
    const s = await openTool(browser, 'add-barcode');
    await s.upload([{ name: 'broken.pdf', mimeType: 'application/pdf', bytes: new TextEncoder().encode('not a pdf') }]);
    await s.run();
    expect((await s.waitForResult(30_000)).status).toBe('error');
    await s.upload([pdf(await makePdf({ pages: 1 }), 'good.pdf')]);
    await s.page.getByText('good.pdf').first().waitFor({ state: 'visible', timeout: 10_000 });
    expect(await s.errorText()).toBeNull();
    await s.close();
  });

  it('BUG(low, i18n): in the uk locale validation errors and the quick-position buttons are still English', async () => {
    const s = await openTool(browser, 'add-barcode', 'uk');
    await s.upload([pdf(await makePdf({ pages: 1 }))]);
    await s.page.getByRole('button', { name: 'EAN-13', exact: true }).click();
    await s.page.locator('input[type="text"]').first().fill('12345');
    await s.run();
    const res = await s.waitForResult(30_000);
    expect(res.status).toBe('error');
    expect((res as { message: string }).message).not.toBe('EAN-13 requires 12 or 13 digits');
    expect(await s.page.getByRole('button', { name: 'Top Left', exact: true }).count()).toBe(0);
    await s.close();
  });

  it('Start Over resets type/data/size/position; the second run uses the new file and new settings', async () => {
    const s = await openTool(browser, 'add-barcode');
    await s.upload([pdf(await makePdf({ pages: 1 }), 'first.pdf')]);
    await typeButton(s.page, 'Code 39').click();
    await dataInput(s.page).fill('FIRST');
    await quick(s.page, 'Center').click();
    const first = await runAndDownload(s);
    expect(first.filename).toBe('first_barcode.pdf');
    expect((await scanRenderedPage(s.page, first.bytes, 1))[0]).toEqual({ format: 'code_39', rawValue: 'FIRST' });

    await s.page.getByRole('button', { name: 'Start Over' }).click();
    await s.upload([pdf(await makePdf({ pages: 2 }), 'second.pdf')]);
    expect(await dataInput(s.page).inputValue()).toBe('1234567890128');
    const second = await runAndDownload(s);
    expect(second.filename).toBe('second_barcode.pdf');
    const pages = await visualImages(second.bytes);
    expect(pages.map((p) => p.images.length)).toEqual([1, 1]);
    expect(pages[0].images[0].ny).toBeCloseTo(0.92, 3);
    expect((await scanRenderedPage(s.page, second.bytes, 1))[0]).toEqual({ format: 'code_128', rawValue: '1234567890128' });
    expect(appErrors(s)).toEqual([]);
    await s.close();
  });
});
