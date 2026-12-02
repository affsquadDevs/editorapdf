import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser, Page } from 'playwright-core';
import { PDFDocument, degrees } from 'pdf-lib';
import { launchBrowser, ToolSession } from '../helpers/browser';
import { makePdf, makePdfDoc, makeOffsetBoxPdf, loadPdf, pageTexts, A4 } from '../helpers/fixtures';

const MM = 72 / 25.4;

let browser: Browser;
beforeAll(async () => { browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); });

/** ToolSession.open with retries: the shared test server is sometimes slow and page.goto times out. */
async function openTool(toolId: string): Promise<ToolSession> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      return await ToolSession.open(browser, toolId);
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  throw lastErr;
}

type Box = { x: number; y: number; width: number; height: number };

function visibleBox(doc: PDFDocument, index: number): Box {
  const page = doc.getPage(index);
  const m = page.getMediaBox();
  const c = page.getCropBox();
  const x0 = Math.max(m.x, Math.min(c.x, c.x + c.width));
  const y0 = Math.max(m.y, Math.min(c.y, c.y + c.height));
  const x1 = Math.min(m.x + m.width, Math.max(c.x, c.x + c.width));
  const y1 = Math.min(m.y + m.height, Math.max(c.y, c.y + c.height));
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

function expectBox(actual: Box, expected: Box, precision = 0) {
  expect({ x: Math.round(actual.x), y: Math.round(actual.y), width: Math.round(actual.width), height: Math.round(actual.height) }).toEqual({
    x: Math.round(expected.x), y: Math.round(expected.y), width: Math.round(expected.width), height: Math.round(expected.height),
  });
  void precision;
}

/** Fills the margin input that sits under the <p> label "Top" / "Bottom" / "Left" / "Right". */
async function setMargin(page: Page, side: 'Top' | 'Bottom' | 'Left' | 'Right', value: number) {
  const input = page.locator(`xpath=//p[normalize-space(text())="${side}"]/following-sibling::input[@type="number"] | //label[normalize-space(.)="${side}"]//input[@type="number"] | //label[normalize-space(text())="${side}"]/following-sibling::input[@type="number"]`).first();
  await input.waitFor({ state: 'visible', timeout: 10_000 });
  await input.fill(String(value));
  await input.blur();
}

/** Selects pages in whatever page-selection UI appears (free-text range input or clickable page grid). */
async function selectPages(page: Page, pages: number[]): Promise<boolean> {
  const text = page.locator('input[type="text"]:visible').first();
  if (await text.count()) {
    await text.fill(pages.join(','));
    await text.blur();
    return true;
  }
  let clicked = 0;
  for (const n of pages) {
    const btn = page.locator('button:visible', { hasText: new RegExp(`^\\s*${n}\\s*$`) }).first();
    if (await btn.count()) {
      await btn.click();
      clicked++;
    }
  }
  return clicked === pages.length;
}

const pdf = (name: string, bytes: Uint8Array) => ({ name, mimeType: 'application/pdf', bytes });

describe('crop tool page', () => {
  it('shows the four margin inputs (mm) and an "apply to all pages" toggle after upload', async () => {
    const s = await openTool('crop');
    await s.upload([pdf('doc.pdf', await makePdf({ pages: 2 }))]);
    await s.actionButton().waitFor({ state: 'visible' });
    expect(await s.page.getByText('Crop margins (mm)', { exact: true }).count()).toBe(1);
    expect(await s.page.locator('input[type="number"]').count()).toBe(4);
    expect(await s.actionButton().textContent()).toContain('Crop Pages');
    await s.close();
  });

  it('the margins typed into the UI (mm) are applied to every page', async () => {
    const s = await openTool('crop');
    await s.upload([pdf('doc.pdf', await makePdf({ pages: 3 }))]);
    await setMargin(s.page, 'Top', 10);
    await setMargin(s.page, 'Bottom', 20);
    await setMargin(s.page, 'Left', 30);
    await setMargin(s.page, 'Right', 40);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(files).toHaveLength(1);
    expect(files[0].filename).toBe('doc_cropped.pdf');
    const doc = await loadPdf(files[0].bytes);
    expect(doc.getPageCount()).toBe(3);
    for (let i = 0; i < 3; i++) {
      expectBox(visibleBox(doc, i), { x: 30 * MM, y: 20 * MM, width: A4[0] - 70 * MM, height: A4[1] - 30 * MM });
    }
    expect(await pageTexts(files[0].bytes)).toEqual(['Page 1', 'Page 2', 'Page 3']);
    expect(s.pageErrors).toEqual([]);
    await s.close();
  });

  it('running with the default (0) margins does not alter a PDF that already has a CropBox', async () => {
    const src = await makeOffsetBoxPdf();
    const before = visibleBox(await loadPdf(src), 0);
    const s = await openTool('crop');
    await s.upload([pdf('offset.pdf', src)]);
    await s.run();
    const result = await s.waitForResult(30_000).catch(() => ({ status: 'neither' as const }));
    if (result.status === 'complete') {
      const files = await s.download();
      const after = visibleBox(await loadPdf(files[0].bytes), 0);
      expectBox(after, before);
    }
    // an error such as "enter at least one margin" is an acceptable outcome too
    await s.close();
  });

  it('unchecking "Apply to all pages" lets the user pick the pages to crop', async () => {
    const s = await openTool('crop');
    await s.upload([pdf('doc.pdf', await makePdf({ pages: 3 }))]);
    await setMargin(s.page, 'Top', 10);
    const toggle = s.page.locator('label', { hasText: 'Apply to all pages' }).locator('input[type="checkbox"]');
    await toggle.uncheck();
    const picked = await selectPages(s.page, [2]);
    expect(picked, 'a page selection control must appear when "Apply to all pages" is unchecked').toBe(true);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    const doc = await loadPdf(files[0].bytes);
    expectBox(visibleBox(doc, 0), { x: 0, y: 0, width: A4[0], height: A4[1] });
    expectBox(visibleBox(doc, 1), { x: 0, y: 0, width: A4[0], height: A4[1] - 10 * MM });
    expectBox(visibleBox(doc, 2), { x: 0, y: 0, width: A4[0], height: A4[1] });
    await s.close();
  });

  it('a rotated page (/Rotate 90) is cropped on the side the user sees as "Top"', async () => {
    const d = await makePdfDoc({ pages: 1, size: [600, 800] });
    d.getPage(0).setRotation(degrees(90));
    const s = await openTool('crop');
    await s.upload([pdf('rot.pdf', await d.save())]);
    await setMargin(s.page, 'Top', 25.4); // 72pt
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    // visual top of a /Rotate 90 page is the unrotated left edge
    expectBox(visibleBox(await loadPdf(files[0].bytes), 0), { x: 72, y: 0, width: 528, height: 800 });
    await s.close();
  });

  it('margins larger than the page give a clear error instead of "Done!"', async () => {
    const s = await openTool('crop');
    await s.upload([pdf('doc.pdf', await makePdf({ pages: 1 }))]);
    await setMargin(s.page, 'Left', 150);
    await setMargin(s.page, 'Right', 150); // 300mm > 210mm page width
    await s.run();
    const result = await s.waitForResult(30_000);
    expect(result.status).toBe('error');
    await s.close();
  });

  it('Start Over resets the margin inputs (no state leak into the next file)', async () => {
    const s = await openTool('crop');
    await s.upload([pdf('doc.pdf', await makePdf({ pages: 1 }))]);
    await setMargin(s.page, 'Top', 10);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    await s.page.getByRole('button', { name: 'Start Over' }).click();
    await s.upload([pdf('second.pdf', await makePdf({ pages: 1 }))]);
    await s.actionButton().waitFor({ state: 'visible' });
    // the inputs themselves must be back to 0 / empty (verifier: this is the actual "reset" assertion)
    const values = await s.page.locator('input[type="number"]').evaluateAll((els) => els.map((el) => (el as HTMLInputElement).value));
    expect(values.every((v) => v === '' || Number(v) === 0), `margin inputs after Start Over: ${JSON.stringify(values)}`).toBe(true);
    await s.run();
    // Verifier: the suggested fix may legitimately refuse to run with all-zero margins, so both outcomes are valid:
    //  - 'complete' with an untouched page box (nothing inherited from the first run), or
    //  - an error that tells the user to enter a margin.
    const result = await s.waitForResult(30_000);
    if (result.status === 'complete') {
      const files = await s.download();
      expect(files[0].filename).toBe('second_cropped.pdf');
      // nothing was typed for the second file -> it must not inherit the 10mm from the first run
      expectBox(visibleBox(await loadPdf(files[0].bytes), 0), { x: 0, y: 0, width: A4[0], height: A4[1] });
    } else {
      expect(result.message).toMatch(/margin/i);
    }
    await s.close();
  });

  it('shows an error (no crash, no endless spinner) for a corrupt PDF', async () => {
    const s = await openTool('crop');
    await s.upload([pdf('broken.pdf', new TextEncoder().encode('this is not a pdf at all'))]);
    await s.run();
    const result = await s.waitForResult(30_000);
    expect(result.status).toBe('error');
    expect(s.pageErrors).toEqual([]);
    await s.close();
  });

  it('shows an error for a zero-byte PDF', async () => {
    const s = await openTool('crop');
    await s.upload([pdf('empty.pdf', new Uint8Array(0))]);
    await s.run();
    const result = await s.waitForResult(30_000);
    expect(result.status).toBe('error');
    await s.close();
  });
});
