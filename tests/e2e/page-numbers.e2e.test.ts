import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser } from 'playwright-core';
import type { ToolSession } from '../helpers/browser';
import { makePdf, makePdfDoc, makeFormPdf, makePng, loadPdf, pageTexts, A4, LETTER } from '../helpers/fixtures';
import { findText, isInside, type VisualPlacement } from '../unit/enhance-b.helpers';
import { launchQuietBrowser, openTool, pdfUpload, makeEncryptedLookingPdf, realPageErrors, settle } from './enhance-b.e2e-helpers';

const TOOL = 'page-numbers';

let browser: Browser;
beforeAll(async () => { browser = await launchQuietBrowser(); });
afterAll(async () => { await browser?.close(); });

/** Digit-free labels so that the stamped number is the only bare-number text run on a page. */
const label = (n: number) => `Sheet ${'abcdefghij'[n - 1] ?? 'x'}`;
const numberOn = (bytes: Uint8Array, pageIndex: number) => findText(bytes, pageIndex, (t) => /^\d+$/.test(t.trim()));

const POSITIONS = [
  ['Top Left', 'top', 'left'],
  ['Top Center', 'top', 'center'],
  ['Top Right', 'top', 'right'],
  ['Bottom Left', 'bottom', 'left'],
  ['Bottom Center', 'bottom', 'center'],
  ['Bottom Right', 'bottom', 'right'],
] as const;

function expectVisual(hit: VisualPlacement, v: 'top' | 'bottom', h: 'left' | 'center' | 'right') {
  expect(Math.abs(hit.cssAngle), 'number must be upright for the reader').toBeLessThan(1);
  expect(isInside(hit.bounds, hit.viewport), 'number must be inside the visible page').toBe(true);
  if (v === 'top') expect(hit.normCenter.y).toBeLessThan(0.12);
  else expect(hit.normCenter.y).toBeGreaterThan(0.88);
  if (h === 'left') expect(hit.normCenter.x).toBeLessThan(0.25);
  if (h === 'center') expect(Math.abs(hit.normCenter.x - 0.5)).toBeLessThan(0.03);
  if (h === 'right') expect(hit.normCenter.x).toBeGreaterThan(0.75);
}

async function runAndDownload(s: ToolSession) {
  await s.run();
  expect(await settle(s)).toBe('complete');
  const files = await s.download();
  expect(files).toHaveLength(1);
  return files[0];
}

describe('page-numbers page - working behaviour', () => {
  it('happy path: default = bottom centre, starts at 1, file is <name>_numbered.pdf, content kept', async () => {
    const s = await openTool(browser, TOOL);
    await s.upload([pdfUpload(await makePdf({ pages: 3, label, sizes: [A4, LETTER, A4] }), 'Quarterly.Report.PDF')]);
    const file = await runAndDownload(s);
    expect(file.filename).toBe('Quarterly.Report_numbered.pdf');
    expect((await loadPdf(file.bytes)).getPageCount()).toBe(3);
    const texts = await pageTexts(file.bytes);
    for (let i = 0; i < 3; i++) {
      expect(texts[i]).toContain(label(i + 1));
      const hits = await numberOn(file.bytes, i);
      expect(hits.map((h) => h.text.trim())).toEqual([String(i + 1)]);
      expectVisual(hits[0], 'bottom', 'center');
    }
    expect(realPageErrors(s)).toEqual([]);
    await s.close();
  });

  it.each(POSITIONS)('position button "%s" + "Start from" 5', async (buttonLabel, v, h) => {
    const s = await openTool(browser, TOOL);
    await s.upload([pdfUpload(await makePdf({ pages: 2, label }))]);
    await s.page.locator('button', { hasText: new RegExp(`^${buttonLabel}$`) }).click();
    await s.page.locator('[data-testid="page-numbers-start"]').fill('5');
    const file = await runAndDownload(s);
    for (const i of [0, 1]) {
      const hits = await numberOn(file.bytes, i);
      expect(hits.map((x) => x.text.trim())).toEqual([String(5 + i)]);
      expectVisual(hits[0], v, h);
    }
    await s.close();
  });

  it('"Start from" rejects 0 / negative / garbage and keeps a sane value', async () => {
    const s = await openTool(browser, TOOL);
    await s.upload([pdfUpload(await makePdf({ pages: 1, label }))]);
    const input = s.page.locator('[data-testid="page-numbers-start"]');
    await input.fill('0');
    await input.blur();
    expect(await input.inputValue()).toBe('1');
    await input.fill('-4');
    await input.blur();
    expect(await input.inputValue()).toBe('1');
    await input.fill('12');
    await input.fill('');
    await input.blur();
    expect(await input.inputValue()).toBe('1');
    const file = await runAndDownload(s);
    expect((await numberOn(file.bytes, 0)).map((x) => x.text.trim())).toEqual(['1']);
    await s.close();
  });

  it('keeps form fields of the source PDF', async () => {
    const s = await openTool(browser, TOOL);
    await s.upload([pdfUpload(await makeFormPdf(), 'form.pdf')]);
    const file = await runAndDownload(s);
    const doc = await loadPdf(file.bytes);
    expect(doc.getForm().getFields()).toHaveLength(3);
    expect(doc.getForm().getTextField('applicant.name').getText()).toBe('Jane Doe');
    await s.close();
  });

  it('Start Over + second file: second output is built from the second file and numbered from the chosen start', async () => {
    const s = await openTool(browser, TOOL);
    await s.upload([pdfUpload(await makePdf({ pages: 3, label: (n) => `First ${'abc'[n - 1]}` }), 'first.pdf')]);
    await s.page.locator('button', { hasText: /^Top Right$/ }).click();
    await s.page.locator('[data-testid="page-numbers-start"]').fill('10');
    const first = await runAndDownload(s);
    expect(first.filename).toBe('first_numbered.pdf');
    await s.page.locator('button', { hasText: 'Start Over' }).click();
    await s.upload([pdfUpload(await makePdf({ pages: 2, label: (n) => `Second ${'abc'[n - 1]}` }), 'second.pdf')]);
    const shownStart = await s.page.locator('[data-testid="page-numbers-start"]').inputValue();
    const second = await runAndDownload(s);
    expect(second.filename).toBe('second_numbered.pdf');
    const texts = await pageTexts(second.bytes);
    expect(texts).toHaveLength(2);
    expect(texts[0]).toContain('Second a');
    // whatever the form shows after Start Over is what must be applied (no hidden stale state)
    const hits = await numberOn(second.bytes, 0);
    expect(hits.map((x) => x.text.trim())).toEqual([shownStart]);
    // exactly one number per page: the first run must not leak into the second file
    expect(await numberOn(second.bytes, 1)).toHaveLength(1);
    await s.close();
  });

  it('corrupt / empty / non-PDF uploads end in an error card (no crash, no endless spinner)', async () => {
    for (const [name, bytes] of [
      ['corrupt.pdf', new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 1, 2, 3, 4, 5])],
      ['empty.pdf', new Uint8Array(0)],
      ['picture.pdf', await makePng(50, 50)],
    ] as const) {
      const s = await openTool(browser, TOOL);
      await s.upload([pdfUpload(bytes, name)]);
      await s.run();
      const result = await settle(s);
      expect(result, name).toMatch(/^error: .+/);
      expect(realPageErrors(s), name).toEqual([]);
      await s.close();
    }
  });
});

describe('page-numbers page - fixed defects (regression)', () => {
  it('/Rotate 90 pages (typical landscape scan): "Bottom Center" must be upright at the visual bottom centre', async () => {
    const s = await openTool(browser, TOOL);
    await s.upload([pdfUpload(await makePdf({ pages: 2, label, rotations: [0, 90] }), 'scan.pdf')]);
    const file = await runAndDownload(s);
    const upright = await numberOn(file.bytes, 0);
    expectVisual(upright[0], 'bottom', 'center'); // sanity: page 1 is fine
    const rotated = await numberOn(file.bytes, 1);
    console.log('[page-numbers] /Rotate 90 page ->', JSON.stringify(rotated.map((r) => ({ text: r.text, norm: r.normCenter, angle: r.cssAngle }))));
    expect(rotated.length, 'number visible on rotated page').toBe(1);
    expectVisual(rotated[0], 'bottom', 'center');
    await s.close();
  });

  it('page whose MediaBox/CropBox does not start at 0,0: the number must be visible', async () => {
    const doc = await makePdfDoc({ pages: 1, label });
    doc.getPage(0).setMediaBox(100, 100, 595.28, 841.89);
    doc.getPage(0).setCropBox(120, 120, 500, 700);
    const s = await openTool(browser, TOOL);
    await s.upload([pdfUpload(await doc.save(), 'offset.pdf')]);
    const file = await runAndDownload(s);
    // pdfjs drops text runs outside the visible page box => "not found" means "not visible"
    const hits = await numberOn(file.bytes, 0);
    console.log('[page-numbers] offset box -> visible number runs:', hits.length);
    expect(hits.length, 'number visible inside the CropBox').toBe(1);
    expectVisual(hits[0], 'bottom', 'center');
    await s.close();
  });

  it('promised options missing: page copy promises style/font/size and skipping pages (cover sheet), settings offer only position + start', async () => {
    const s = await openTool(browser, TOOL);
    await s.upload([pdfUpload(await makePdf({ pages: 3, label }))]);
    const stepText = await s.page.locator('ol li', { hasText: /starting number/i }).first().innerText();
    const pageCopy = (await s.page.locator('body').innerText()).replace(/\s+/g, ' ');
    const promisesStyle = /style/i.test(stepText);
    const promisesFontSize = /tune the font, size/i.test(pageCopy) || /customize the font, size/i.test(pageCopy);
    const promisesSkipPages = /leave certain pages untouched|skip specific pages/i.test(pageCopy);
    const settings = (await s.page.locator('div.relative.z-10', { hasText: 'Start from' }).first().innerText()).replace(/\s+/g, ' ');
    const hasStyleControl = /style|format|font|size/i.test(settings);
    const hasPageSelection = /pages|range|skip/i.test(settings);
    console.log('[page-numbers] promises', JSON.stringify({ stepText, promisesStyle, promisesFontSize, promisesSkipPages }), '| settings card:', JSON.stringify(settings));
    expect({ styleOk: !(promisesStyle || promisesFontSize) || hasStyleControl, skipPagesOk: !promisesSkipPages || hasPageSelection }).toEqual({
      styleOk: true,
      skipPagesOk: true,
    });
    await s.close();
  });

  it('format, font size, skip-first and margin options reach the PDF', async () => {
    const s = await openTool(browser, TOOL);
    await s.upload([pdfUpload(await makePdf({ pages: 3, label }))]);
    await s.page.locator('[data-testid="page-numbers-format"]').selectOption('pageNumberOfTotal');
    await s.page.locator('[data-testid="page-numbers-font-size"]').fill('20');
    await s.page.locator('[data-testid="page-numbers-skip-first"]').fill('1');
    await s.page.locator('[data-testid="page-numbers-margin"]').fill('60');
    const file = await runAndDownload(s);
    const texts = await pageTexts(file.bytes);
    expect(texts[0]).not.toMatch(/Page \d/); // cover sheet skipped
    expect(texts[1]).toContain('Page 1 of 2');
    expect(texts[2]).toContain('Page 2 of 2');
    const [hit] = await findText(file.bytes, 1, (t) => t.includes('Page 1 of 2'));
    expect(hit.fontSize).toBeCloseTo(20, 0);
    expect(isInside(hit.bounds, hit.viewport)).toBe(true);
    // 60pt margin: baseline 60pt above the bottom edge of an 841.89pt page
    expect(hit.normCenter.y).toBeLessThan(1 - 60 / 841.89);
    expect(hit.normCenter.y).toBeGreaterThan(1 - 90 / 841.89);
    await s.close();
  });

  it('on /uk the position buttons and new controls are translated', async () => {
    const s = await openTool(browser, TOOL, 'uk');
    await s.upload([pdfUpload(await makePdf({ pages: 2, label }))]);
    await s.page.locator('[data-testid="page-numbers-start"]').waitFor({ state: 'visible', timeout: 15_000 });
    const settings = (await s.page.locator('div.relative.z-10').filter({ has: s.page.locator('[data-testid="page-numbers-start"]') }).first().innerText()).replace(/\s+/g, ' ');
    expect(settings).not.toMatch(/Top Left|Bottom Center|Skip first|Font size|Margin \(pt\)/);
    expect(settings).toMatch(/Угорі ліворуч/);
    await s.close();
  });

  it('encrypted PDF: the error must be user-facing, not pdf-lib developer advice', async () => {
    const s = await openTool(browser, TOOL);
    await s.upload([pdfUpload(await makeEncryptedLookingPdf(), 'locked.pdf')]);
    await s.run();
    const result = await settle(s);
    console.log('[page-numbers] encrypted result:', result);
    expect(result).toMatch(/^error: /);
    expect(result).not.toMatch(/PDFDocument\.load|ignoreEncryption/);
    await s.close();
  });
});
