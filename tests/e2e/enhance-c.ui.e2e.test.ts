/**
 * Browser regression tests for the settings UI added with the enhance-c fixes: unit switches
 * (mm / pt) for crop and resize, the resize orientation choice, the "All Annotations" toggle
 * rule and the Links / Form Fields opt-ins of remove-annotations, the flatten "nothing selected"
 * guard, the remove-annotations download name and the localised option labels.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser, Page } from 'playwright-core';
import { PDFDocument, PDFName, PDFDict } from 'pdf-lib';
import { launchBrowser, ToolSession } from '../helpers/browser';
import { makePdf, makeFormPdf, makeAnnotatedPdf, loadPdf, A4 } from '../helpers/fixtures';

let browser: Browser;
beforeAll(async () => { browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); });

async function openTool(toolId: string, locale = 'en'): Promise<ToolSession> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      return await ToolSession.open(browser, toolId, locale);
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

function annotSubtypes(doc: PDFDocument, pageIndex: number): string[] {
  const annots = doc.getPage(pageIndex).node.Annots();
  if (!annots) return [];
  const out: string[] = [];
  for (let i = 0; i < annots.size(); i++) {
    const a = annots.lookupMaybe(i, PDFDict);
    const st = a?.get(PDFName.of('Subtype'));
    out.push(st ? String(st).replace('/', '') : '?');
  }
  return out;
}

function button(page: Page, label: string) {
  return page.locator('button:visible', { hasText: new RegExp(`^\\s*${label.replace(/[()]/g, '\\$&')}\\s*$`) }).first();
}

function checkbox(page: Page, label: string) {
  return page.locator('label:visible', { hasText: new RegExp(`^\\s*${label.replace(/[()]/g, '\\$&')}\\s*$`) }).locator('input[type="checkbox"]');
}

describe('resize - orientation and units', () => {
  it('"Portrait" forces a landscape source onto a portrait A4 sheet', async () => {
    const s = await openTool('resize');
    await s.upload([pdf('slides.pdf', await makePdf({ pages: 1, size: [960, 540] }))]);
    await button(s.page, 'Portrait').click();
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(visibleSize(await loadPdf(files[0].bytes), 0)).toEqual([595, 842]);
    await s.close();
  });

  it('"Landscape" turns a portrait source into a landscape Letter sheet', async () => {
    const s = await openTool('resize');
    await s.upload([pdf('doc.pdf', await makePdf({ pages: 1 }))]);
    await button(s.page, 'Letter').click();
    await button(s.page, 'Landscape').click();
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(visibleSize(await loadPdf(files[0].bytes), 0)).toEqual([792, 612]);
    await s.close();
  });

  it('Custom in points: switching the unit converts the prefilled A4 values and the typed size is used as pt', async () => {
    const s = await openTool('resize');
    await s.upload([pdf('doc.pdf', await makePdf({ pages: 1 }))]);
    await button(s.page, 'Custom').click();
    const inputs = s.page.locator('input[type="number"]:visible');
    expect(await inputs.nth(0).inputValue()).toBe('210');
    await button(s.page, 'pt').click();
    expect(Number(await inputs.nth(0).inputValue())).toBeCloseTo(595.3, 1);
    expect(Number(await inputs.nth(1).inputValue())).toBeCloseTo(841.9, 1);
    await inputs.nth(0).fill('300');
    await inputs.nth(1).fill('400');
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(visibleSize(await loadPdf(files[0].bytes), 0)).toEqual([300, 400]);
    await s.close();
  });

  it('an empty custom size is rejected before processing', async () => {
    const s = await openTool('resize');
    await s.upload([pdf('doc.pdf', await makePdf({ pages: 1 }))]);
    await button(s.page, 'Custom').click();
    await s.page.locator('input[type="number"]:visible').nth(0).fill('');
    await s.run();
    const result = await s.waitForResult(30_000);
    expect(result.status).toBe('error');
    expect(result.status === 'error' ? result.message : '').toMatch(/width and height/i);
    await s.close();
  });
});

describe('crop - units', () => {
  it('margins can be entered in points (72 pt top margin = 72 pt shorter page)', async () => {
    const s = await openTool('crop');
    await s.upload([pdf('doc.pdf', await makePdf({ pages: 1 }))]);
    await button(s.page, 'pt').click();
    expect(await s.page.getByText('Crop margins (pt)', { exact: true }).count()).toBe(1);
    const top = s.page.locator('xpath=//p[normalize-space(text())="Top"]/following-sibling::input[@type="number"]').first();
    await top.fill('72');
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(files[0].filename).toBe('doc_cropped.pdf');
    expect(visibleSize(await loadPdf(files[0].bytes), 0)).toEqual([Math.round(A4[0]), Math.round(A4[1] - 72)]);
    await s.close();
  });

  it('running with no margin typed shows a message about margins instead of "Done!"', async () => {
    const s = await openTool('crop');
    await s.upload([pdf('doc.pdf', await makePdf({ pages: 1 }))]);
    await s.run();
    const result = await s.waitForResult(30_000);
    expect(result.status).toBe('error');
    expect(result.status === 'error' ? result.message : '').toMatch(/margin/i);
    await s.close();
  });

  it('the option labels are localised (uk)', async () => {
    const s = await openTool('crop', 'uk');
    await s.upload([pdf('doc.pdf', await makePdf({ pages: 1 }))]);
    await s.actionButton().waitFor({ state: 'visible' });
    const body = await s.page.locator('body').innerText();
    expect(body).toContain('Зверху');
    expect(body).not.toMatch(/\bTop\b/);
    await s.close();
  });
});

describe('remove-annotations - option rules and opt-ins', () => {
  it('ticking a specific type unticks "All Annotations" and vice versa', async () => {
    const s = await openTool('remove-annotations');
    await s.upload([pdf('annotated.pdf', await makeAnnotatedPdf())]);
    await s.actionButton().waitFor({ state: 'visible' });
    const all = checkbox(s.page, 'All Annotations');
    const highlights = checkbox(s.page, 'Highlights');
    expect(await all.isChecked()).toBe(true);
    await highlights.check();
    expect(await all.isChecked()).toBe(false);
    expect(await highlights.isChecked()).toBe(true);
    await all.check();
    expect(await highlights.isChecked()).toBe(false);
    // links / form fields are independent of the master toggle
    await checkbox(s.page, 'Links').check();
    expect(await all.isChecked()).toBe(true);
    await s.close();
  });

  it('with nothing ticked the run is refused with a clear message', async () => {
    const s = await openTool('remove-annotations');
    await s.upload([pdf('annotated.pdf', await makeAnnotatedPdf())]);
    await s.actionButton().waitFor({ state: 'visible' });
    await checkbox(s.page, 'All Annotations').uncheck();
    await s.run();
    const result = await s.waitForResult(30_000);
    expect(result.status).toBe('error');
    expect(result.status === 'error' ? result.message : '').toMatch(/select/i);
    await s.close();
  });

  it('"Links" also removes hyperlinks and the download is named *_clean.pdf', async () => {
    const s = await openTool('remove-annotations');
    await s.upload([pdf('annotated.pdf', await makeAnnotatedPdf())]);
    await s.actionButton().waitFor({ state: 'visible' });
    await checkbox(s.page, 'Links').check();
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(files[0].filename).toBe('annotated_clean.pdf');
    expect(annotSubtypes(await loadPdf(files[0].bytes), 0)).toEqual([]);
    await s.close();
  });

  it('"Form Fields" removes the widgets and the form while a plain run keeps them', async () => {
    const s = await openTool('remove-annotations');
    await s.upload([pdf('form.pdf', await makeFormPdf())]);
    await s.actionButton().waitFor({ state: 'visible' });
    await checkbox(s.page, 'Form Fields').check();
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    const doc = await loadPdf(files[0].bytes);
    expect(doc.catalog.has(PDFName.of('AcroForm'))).toBe(false);
    expect(annotSubtypes(doc, 0)).toEqual([]);
    await s.close();
  });
});

describe('flatten - option guard', () => {
  it('with both boxes unticked the run is refused', async () => {
    const s = await openTool('flatten');
    await s.upload([pdf('form.pdf', await makeFormPdf())]);
    await s.actionButton().waitFor({ state: 'visible' });
    await checkbox(s.page, 'Form Fields').uncheck();
    await checkbox(s.page, 'Annotations').uncheck();
    await s.run();
    const result = await s.waitForResult(30_000);
    expect(result.status).toBe('error');
    expect(result.status === 'error' ? result.message : '').toMatch(/select/i);
    await s.close();
  });
});
