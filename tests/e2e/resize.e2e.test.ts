import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser, Page } from 'playwright-core';
import { PDFDocument, PDFName, PDFDict, PDFArray, PDFNumber, PDFString } from 'pdf-lib';
import { launchBrowser, ToolSession } from '../helpers/browser';
import { makePdf, makePdfDoc, loadPdf, pageTexts, A4, LETTER } from '../helpers/fixtures';

const A3: [number, number] = [841.89, 1190.55];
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

const pdf = (name: string, bytes: Uint8Array) => ({ name, mimeType: 'application/pdf', bytes });

function visibleSize(doc: PDFDocument, index: number): [number, number] {
  const page = doc.getPage(index);
  const m = page.getMediaBox();
  const c = page.getCropBox();
  const x0 = Math.max(m.x, c.x);
  const y0 = Math.max(m.y, c.y);
  const x1 = Math.min(m.x + m.width, c.x + c.width);
  const y1 = Math.min(m.y + m.height, c.y + c.height);
  return [Math.round(x1 - x0), Math.round(y1 - y0)];
}

function sizeButton(page: Page, label: string) {
  return page.locator('button:visible', { hasText: new RegExp(`^\\s*${label}\\s*$`) }).first();
}

async function resizeWithPreset(label: string, input: Uint8Array): Promise<{ size: [number, number]; filename: string; bytes: Uint8Array }> {
  const s = await openTool('resize');
  try {
    await s.upload([pdf('doc.pdf', input)]);
    const btn = sizeButton(s.page, label);
    await btn.waitFor({ state: 'visible', timeout: 10_000 });
    await btn.click();
    await s.run();
    const result = await s.waitForResult(60_000);
    expect(result).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(files).toHaveLength(1);
    const doc = await loadPdf(files[0].bytes);
    return { size: visibleSize(doc, 0), filename: files[0].filename, bytes: files[0].bytes };
  } finally {
    await s.close();
  }
}

describe('resize tool page', () => {
  it('offers the A4 / A3 / A5 / Letter / Legal / Tabloid / Custom presets after upload', async () => {
    const s = await openTool('resize');
    await s.upload([pdf('doc.pdf', await makePdf({ pages: 1 }))]);
    for (const label of ['A4', 'A3', 'A5', 'Letter', 'Legal', 'Tabloid', 'Custom']) {
      await sizeButton(s.page, label).waitFor({ state: 'visible', timeout: 10_000 });
    }
    expect(await s.actionButton().textContent()).toContain('Resize Pages');
    await s.close();
  });

  it('default (A4): a Letter PDF becomes A4, content scaled, file named *_resized.pdf', async () => {
    const s = await openTool('resize');
    await s.upload([pdf('letter.pdf', await makePdf({ pages: 2, size: LETTER }))]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(files).toHaveLength(1);
    expect(files[0].filename).toBe('letter_resized.pdf');
    const doc = await loadPdf(files[0].bytes);
    expect(doc.getPageCount()).toBe(2);
    expect(visibleSize(doc, 0)).toEqual([595, 842]);
    expect(visibleSize(doc, 1)).toEqual([595, 842]);
    expect(await pageTexts(files[0].bytes)).toEqual(['Page 1', 'Page 2']);
    expect(s.pageErrors).toEqual([]);
    await s.close();
  });

  it.each([
    ['Letter', [612, 792]],
    ['Legal', [612, 1008]],
    ['A3', [842, 1191]],
    ['A5', [420, 595]],
    ['Tabloid', [792, 1224]],
  ] as const)('choosing the "%s" preset produces that page size', async (label, expected) => {
    const { size } = await resizeWithPreset(label, await makePdf({ pages: 1, size: A4 }));
    expect(size).toEqual(expected);
  });

  it('clicking a preset highlights it (visual feedback that the choice was registered)', async () => {
    const s = await openTool('resize');
    await s.upload([pdf('doc.pdf', await makePdf({ pages: 1 }))]);
    const letter = sizeButton(s.page, 'Letter');
    await letter.waitFor({ state: 'visible' });
    await letter.click();
    const a4 = sizeButton(s.page, 'A4');
    expect(await letter.getAttribute('class')).toContain('text-primary-300');
    expect(await a4.getAttribute('class')).not.toContain('text-primary-300');
    await s.close();
  });

  it('"Custom" lets the user enter width and height and the output has that size', async () => {
    const s = await openTool('resize');
    await s.upload([pdf('doc.pdf', await makePdf({ pages: 1 }))]);
    const custom = sizeButton(s.page, 'Custom');
    await custom.waitFor({ state: 'visible' });
    await custom.click();
    const inputs = s.page.locator('input[type="number"]:visible');
    expect(await inputs.count(), 'Custom must reveal width/height inputs').toBeGreaterThanOrEqual(2);
    await inputs.nth(0).fill('100');
    await inputs.nth(1).fill('150');
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    const [w, h] = visibleSize(await loadPdf(files[0].bytes), 0);
    // accept millimetres (expected for this UI) or points
    const ok = (w === Math.round(100 * MM) && h === Math.round(150 * MM)) || (w === 100 && h === 150);
    expect({ w, h, ok }).toEqual({ w, h, ok: true });
    await s.close();
  });

  it('landscape input stays landscape (A4 => 842x595) instead of a half-empty portrait page', async () => {
    const s = await openTool('resize');
    await s.upload([pdf('slides.pdf', await makePdf({ pages: 1, size: [960, 540] }))]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(visibleSize(await loadPdf(files[0].bytes), 0)).toEqual([842, 595]);
    await s.close();
  });

  it('link annotations are scaled with the content (A3 -> A4)', async () => {
    const d = await makePdfDoc({ pages: 1, size: A3 });
    const ctx = d.context;
    const link = ctx.obj({
      Type: 'Annot', Subtype: 'Link', Rect: [50, A3[1] - 90, 250, A3[1] - 50], Border: [0, 0, 0],
      A: { Type: 'Action', S: 'URI', URI: PDFString.of('https://example.com') },
    });
    d.getPage(0).node.set(PDFName.of('Annots'), ctx.obj([ctx.register(link)]));
    const s = await openTool('resize');
    await s.upload([pdf('a3.pdf', await d.save())]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    const doc = await loadPdf(files[0].bytes);
    expect(visibleSize(doc, 0)).toEqual([595, 842]);
    const annot = doc.getPage(0).node.Annots()!.lookup(0, PDFDict);
    const rect = annot.lookup(PDFName.of('Rect'), PDFArray).asArray().map((n) => (n as PDFNumber).asNumber());
    // The link was on the top of the A3 page (y 1100..1140). On the A4 result it must be inside the page.
    expect(rect[3]).toBeLessThanOrEqual(842.5);
    const scale = Math.min(595 / A3[0], 842 / A3[1]);
    expect(rect[2] - rect[0]).toBeCloseTo(200 * scale, 0);
    await s.close();
  });

  it('shows an error for a corrupt PDF (no crash, no endless spinner)', async () => {
    const s = await openTool('resize');
    await s.upload([pdf('broken.pdf', new TextEncoder().encode('%PDF-1.4 garbage'))]);
    await s.run();
    const result = await s.waitForResult(30_000);
    expect(result.status).toBe('error');
    expect(s.pageErrors).toEqual([]);
    await s.close();
  });

  it('can be run twice in a row (Start Over) with a different file', async () => {
    const s = await openTool('resize');
    await s.upload([pdf('first.pdf', await makePdf({ pages: 1, size: LETTER }))]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    await s.page.getByRole('button', { name: 'Start Over' }).click();
    await s.upload([pdf('second.pdf', await makePdf({ pages: 3, size: A3 }))]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(files[0].filename).toBe('second_resized.pdf');
    const doc = await loadPdf(files[0].bytes);
    expect(doc.getPageCount()).toBe(3);
    expect(visibleSize(doc, 2)).toEqual([595, 842]);
    await s.close();
  });
});
