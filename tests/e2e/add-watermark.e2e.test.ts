import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser } from 'playwright-core';
import type { ToolSession } from '../helpers/browser';
import { makePdf, makePng, loadPdf, pageTexts } from '../helpers/fixtures';
import { findText, findImages, lastContentStream } from '../unit/enhance-b.helpers';
import { launchQuietBrowser, openTool, pdfUpload, makeEncryptedLookingPdf, realPageErrors, settle } from './enhance-b.e2e-helpers';

const TOOL = 'add-watermark';
const LS_KEY = 'pdfeditor_watermarks';

let browser: Browser;
beforeAll(async () => { browser = await launchQuietBrowser(); });
afterAll(async () => { await browser?.close(); });

/* ---------- page-object helpers (settings card + preview modal) ---------- */

const modal = (s: ToolSession) => s.page.locator('div.fixed.inset-0').filter({ hasText: 'Watermark Preview' });

/** Clicks the settings-card "Add Watermark" button (NOT the full-width action button); locale independent. */
async function addWatermarkCard(s: ToolSession, { expectPreview = true } = {}) {
  await s.page.locator('[data-testid="watermark-add-button"]').first().click();
  if (expectPreview) {
    // ToolView opens the preview automatically 100ms after adding a watermark
    await modal(s).waitFor({ state: 'visible', timeout: 15_000 });
    await s.page.locator('img[alt^="Page "]').waitFor({ state: 'visible', timeout: 30_000 });
    await s.page.waitForFunction(() => {
      const img = document.querySelector('img[alt^="Page "]') as HTMLImageElement | null;
      return !!img && img.complete && img.naturalWidth > 0;
    });
    await s.page.waitForTimeout(400);
  }
}

async function closePreview(s: ToolSession) {
  await modal(s).locator('button', { hasText: /^Done$/ }).click();
  await modal(s).waitFor({ state: 'hidden' });
}

/** Any state change re-renders the preview; bump opacity 30 -> 31 through the modal number input. */
async function forcePreviewRerender(s: ToolSession) {
  await modal(s).locator('input[type="number"][min="10"][max="100"]').last().fill('31');
  await s.page.waitForTimeout(400);
}

interface PreviewMeasure {
  norm: { x: number; y: number };
  cssAngle: number;
  left: string;
  top: string;
  innerFontPx: number;
  imgDisplayWidth: number;
}

/** Where the first watermark overlay is drawn relative to the page image, as the user sees it. */
async function measurePreview(s: ToolSession): Promise<PreviewMeasure> {
  return s.page.evaluate(() => {
    const img = document.querySelector('img[alt^="Page "]') as HTMLImageElement;
    const wm = document.querySelector('div[title^="Click to select"]') as HTMLElement;
    const ir = img.getBoundingClientRect();
    const wr = wm.getBoundingClientRect();
    const m = getComputedStyle(wm).transform.match(/matrix\(([^)]+)\)/);
    const [a, b] = m ? m[1].split(',').map(Number) : [1, 0];
    const inner = wm.firstElementChild as HTMLElement | null;
    return {
      norm: {
        x: (wr.left + wr.width / 2 - ir.left) / ir.width,
        y: (wr.top + wr.height / 2 - ir.top) / ir.height,
      },
      cssAngle: (Math.atan2(b, a) * 180) / Math.PI,
      left: wm.style.left,
      top: wm.style.top,
      innerFontPx: inner ? parseFloat(getComputedStyle(inner).fontSize) : 0,
      imgDisplayWidth: ir.width,
    };
  });
}

async function runAndDownload(s: ToolSession) {
  await s.run();
  expect(await settle(s)).toBe('complete');
  const files = await s.download();
  expect(files).toHaveLength(1);
  return files[0];
}

async function seedLocalStorage(s: ToolSession, value: string) {
  await s.page.evaluate(([k, v]) => localStorage.setItem(k, v), [LS_KEY, value]);
  await s.page.reload({ waitUntil: 'networkidle' });
}

/* ------------------------------ working paths ------------------------------ */

describe('add-watermark page - working behaviour', () => {
  it('happy path: default text watermark on every page, file is named <name>_watermarked.pdf', async () => {
    const s = await openTool(browser, TOOL);
    await s.upload([pdfUpload(await makePdf({ pages: 3 }), 'Report.Final.PDF')]);
    await addWatermarkCard(s);
    await closePreview(s);
    const file = await runAndDownload(s);
    expect(file.filename).toBe('Report.Final_watermarked.pdf');
    const doc = await loadPdf(file.bytes);
    expect(doc.getPageCount()).toBe(3);
    const texts = await pageTexts(file.bytes);
    texts.forEach((t, i) => {
      expect(t).toContain('WATERMARK');
      expect(t).toContain(`Page ${i + 1}`);
    });
    expect(realPageErrors(s)).toEqual([]);
    await s.close();
  });

  it('inline editor options reach the PDF: text, font size, position, opacity, angle 0', async () => {
    const s = await openTool(browser, TOOL);
    await s.upload([pdfUpload(await makePdf({ pages: 2 }))]);
    await addWatermarkCard(s);
    await closePreview(s);
    await s.page.locator('input[placeholder="e.g. CONFIDENTIAL, DRAFT"]').fill('DRAFT');
    await s.page.locator('input[type="range"][min="12"][max="120"]').fill('30');
    await s.page.locator('button', { hasText: /^Top Right$/ }).click();
    await s.page.locator('input[type="range"][min="10"][max="100"]').fill('80');
    await s.page.locator('input[type="range"][min="-90"][max="90"]').fill('0');
    const file = await runAndDownload(s);
    for (const pageIndex of [0, 1]) {
      const [hit] = await findText(file.bytes, pageIndex, (t) => t.includes('DRAFT'));
      expect(hit).toBeDefined();
      expect(hit.fontSize).toBeCloseTo(30, 0);
      expect(Math.abs(hit.cssAngle)).toBeLessThan(0.5);
      expect(hit.normCenter.x).toBeCloseTo(0.9, 1);
      expect(hit.normCenter.y).toBeCloseTo(0.1, 1);
    }
    const doc = await loadPdf(file.bytes);
    const stream = await lastContentStream(file.bytes, 0);
    expect(stream).toMatch(/\/GS-?\d* gs|gs/);
    expect(doc.getPageCount()).toBe(2);
    await s.close();
  });

  it('dragging an unrotated watermark in the preview puts it at the drop point in the PDF', async () => {
    const s = await openTool(browser, TOOL);
    await s.upload([pdfUpload(await makePdf({ pages: 1 }))]);
    await addWatermarkCard(s);
    await modal(s).locator('input[type="number"][min="-90"][max="90"]').fill('0');
    await modal(s).locator('input[type="number"][min="12"][max="120"]').fill('20');
    await s.page.waitForTimeout(400);
    const box = await s.page.evaluate(() => {
      const img = (document.querySelector('img[alt^="Page "]') as HTMLElement).getBoundingClientRect();
      const wm = (document.querySelector('div[title^="Click to select"]') as HTMLElement).getBoundingClientRect();
      return { img: { l: img.left, t: img.top, w: img.width, h: img.height }, wm: { cx: wm.left + wm.width / 2, cy: wm.top + wm.height / 2 } };
    });
    const target = { x: box.img.l + box.img.w * 0.3, y: box.img.t + box.img.h * 0.6 };
    await s.page.mouse.move(box.wm.cx, box.wm.cy);
    await s.page.mouse.down();
    await s.page.mouse.move((box.wm.cx + target.x) / 2, (box.wm.cy + target.y) / 2, { steps: 5 });
    await s.page.waitForTimeout(80);
    await s.page.mouse.move(target.x, target.y, { steps: 5 });
    await s.page.waitForTimeout(80);
    await s.page.mouse.up();
    await s.page.waitForTimeout(300);
    const preview = await measurePreview(s);
    expect(preview.norm.x).toBeCloseTo(0.3, 1);
    expect(preview.norm.y).toBeCloseTo(0.6, 1);
    await closePreview(s);
    const file = await runAndDownload(s);
    const [hit] = await findText(file.bytes, 0, (t) => t.includes('WATERMARK'));
    expect(hit.normCenter.x).toBeCloseTo(preview.norm.x, 1);
    expect(hit.normCenter.y).toBeCloseTo(preview.norm.y, 1);
    await s.close();
  });

  it('image watermark picked from disk is embedded on every page', async () => {
    const s = await openTool(browser, TOOL);
    await s.upload([pdfUpload(await makePdf({ pages: 2 }))]);
    await addWatermarkCard(s);
    await closePreview(s);
    await s.page.locator('button', { hasText: /^Image$/ }).click();
    await s.page
      .locator('input[type="file"][accept="image/png,image/jpeg,image/jpg"]')
      .setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: Buffer.from(await makePng(200, 100)) });
    await s.page.locator('img[alt="Watermark preview"]').waitFor();
    const file = await runAndDownload(s);
    expect(await findImages(file.bytes, 0)).toHaveLength(1);
    expect(await findImages(file.bytes, 1)).toHaveLength(1);
    await s.close();
  });

  it('image watermark restored from localStorage (imageDataUrl, no File) is applied after a reload', async () => {
    const s = await openTool(browser, TOOL);
    const dataUrl = `data:image/png;base64,${Buffer.from(await makePng(200, 100)).toString('base64')}`;
    await seedLocalStorage(
      s,
      JSON.stringify([{ id: 'watermark-1', type: 'image', position: 'center', opacity: 50, rotation: 0, scale: 0.5, imageDataUrl: dataUrl }]),
    );
    await s.upload([pdfUpload(await makePdf({ pages: 1 }))]);
    await s.page.getByText('Watermark 1').waitFor();
    const file = await runAndDownload(s);
    const imgs = await findImages(file.bytes, 0);
    expect(imgs).toHaveLength(1);
    expect(imgs[0].normCenter.x).toBeCloseTo(0.5, 2);
    expect(imgs[0].normCenter.y).toBeCloseTo(0.5, 2);
    await s.close();
  });

  it('"Current" page button restricts a watermark to that page', async () => {
    const s = await openTool(browser, TOOL);
    await s.upload([pdfUpload(await makePdf({ pages: 3 }))]);
    await addWatermarkCard(s);
    await modal(s).locator('button', { hasText: /^Next$/ }).click();
    await modal(s).getByText('Page 2 of 3').waitFor();
    await modal(s).locator('button', { hasText: /^Current$/ }).click();
    await modal(s).getByText('Applied to pages: 2').waitFor();
    await closePreview(s);
    const file = await runAndDownload(s);
    const texts = await pageTexts(file.bytes);
    expect(texts.map((t) => t.includes('WATERMARK'))).toEqual([false, true, false]);
    await s.close();
  });

  it('two watermarks (second one via "Duplicate" in the preview) are both stamped', async () => {
    const s = await openTool(browser, TOOL);
    await s.upload([pdfUpload(await makePdf({ pages: 2 }))]);
    await addWatermarkCard(s);
    await modal(s).locator('input[placeholder="Watermark text"]').fill('ALPHA');
    await modal(s).locator('button', { hasText: 'Duplicate' }).click();
    await modal(s).getByText('2 watermarks').waitFor();
    // the duplicate is selected now
    await modal(s).locator('input[placeholder="Watermark text"]').fill('BRAVO');
    await closePreview(s);
    const file = await runAndDownload(s);
    for (const t of await pageTexts(file.bytes)) {
      expect(t).toContain('ALPHA');
      expect(t).toContain('BRAVO');
    }
    await s.close();
  });

  it('unparseable localStorage JSON is ignored (page works, no runtime error)', async () => {
    const s = await openTool(browser, TOOL);
    await seedLocalStorage(s, '{not json');
    await s.upload([pdfUpload(await makePdf({ pages: 1 }))]);
    await s.page.getByText('No watermarks added').waitFor();
    expect(realPageErrors(s)).toEqual([]);
    await s.close();
  });

  it('running without any watermark shows a clear error', async () => {
    const s = await openTool(browser, TOOL);
    await s.upload([pdfUpload(await makePdf({ pages: 1 }))]);
    await s.run();
    expect(await settle(s)).toBe('error: Please add at least one watermark');
    await s.close();
  });

  it('Start Over + second file: no stale watermarks, second output comes from the second file', async () => {
    const s = await openTool(browser, TOOL);
    await s.upload([pdfUpload(await makePdf({ pages: 3, label: (n) => `First ${n}` }), 'first.pdf')]);
    await addWatermarkCard(s);
    await closePreview(s);
    const first = await runAndDownload(s);
    expect(first.filename).toBe('first_watermarked.pdf');
    await s.page.locator('button', { hasText: 'Start Over' }).click();
    await s.upload([pdfUpload(await makePdf({ pages: 2, label: (n) => `Second ${n}` }), 'second.pdf')]);
    await s.page.getByText('No watermarks added').waitFor();
    expect(await s.page.evaluate((k) => localStorage.getItem(k), LS_KEY)).toBe('[]');
    await addWatermarkCard(s);
    await closePreview(s);
    await s.page.locator('input[placeholder="e.g. CONFIDENTIAL, DRAFT"]').fill('SECOND RUN');
    const second = await runAndDownload(s);
    expect(second.filename).toBe('second_watermarked.pdf');
    const texts = await pageTexts(second.bytes);
    expect(texts).toHaveLength(2);
    expect(texts[0]).toContain('Second 1');
    expect(texts[0]).toContain('SECOND RUN');
    expect(texts[0]).not.toContain('WATERMARK');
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
      await addWatermarkCard(s, { expectPreview: false });
      // the preview opens and reports its own load error; close it
      await modal(s).waitFor({ state: 'visible' });
      await closePreview(s);
      await s.run();
      const result = await settle(s);
      expect(result, name).toMatch(/^error: .+/);
      expect(realPageErrors(s), name).toEqual([]);
      await s.close();
    }
  });
});

/* ---------------------------------- bugs ---------------------------------- */

describe('add-watermark page - fixed defects (regression)', () => {
  it('preview first paint: a freshly opened preview must show the watermark ON the page, not parked at the image origin', async () => {
    const s = await openTool(browser, TOOL);
    await s.upload([pdfUpload(await makePdf({ pages: 1 }))]);
    await addWatermarkCard(s);
    await s.page.waitForTimeout(1500); // give it every chance to settle on its own
    const m = await measurePreview(s);
    // default watermark is "diagonal" => centre of the page
    expect({ left: m.left, top: m.top }).not.toEqual({ left: '0px', top: '0px' });
    expect(m.norm.x).toBeCloseTo(0.5, 1);
    expect(m.norm.y).toBeCloseTo(0.5, 1);
    // 48pt text on a 595pt wide page shown `imgDisplayWidth` px wide
    expect(m.innerFontPx).toBeCloseTo((48 * m.imgDisplayWidth) / 595.28, 0);
    await s.close();
  });

  it('preview page change: after "Next" the watermark must stay on the page (it is re-parked at the image origin)', async () => {
    const s = await openTool(browser, TOOL);
    await s.upload([pdfUpload(await makePdf({ pages: 2 }))]);
    await addWatermarkCard(s);
    await forcePreviewRerender(s);
    const before = await measurePreview(s);
    expect(before.norm.x).toBeCloseTo(0.5, 1); // sanity: correct once a re-render happened
    await modal(s).locator('button', { hasText: /^Next$/ }).click();
    await modal(s).getByText('Page 2 of 2').waitFor();
    await s.page.locator('img[alt="Page 2"]').waitFor();
    await s.page.waitForTimeout(1200);
    const after = await measurePreview(s);
    console.log('[add-watermark] preview after Next', JSON.stringify({ left: after.left, top: after.top, norm: after.norm }));
    expect(after.norm.x).toBeCloseTo(0.5, 1);
    expect(after.norm.y).toBeCloseTo(0.5, 1);
    await s.close();
  });

  it('preview != result: default diagonal watermark - centre and reading direction of the PDF must match the preview', async () => {
    const s = await openTool(browser, TOOL);
    await s.upload([pdfUpload(await makePdf({ pages: 1 }))]);
    await addWatermarkCard(s);
    await forcePreviewRerender(s);
    const preview = await measurePreview(s);
    expect(preview.norm.x).toBeCloseTo(0.5, 1); // sanity: preview itself is centred, rising to the right
    expect(preview.cssAngle).toBeCloseTo(-45, 0);
    await closePreview(s);
    const file = await runAndDownload(s);
    const [hit] = await findText(file.bytes, 0, (t) => t.includes('WATERMARK'));
    const report = {
      previewCentre: preview.norm,
      pdfCentre: hit.normCenter,
      previewAngle: Math.round(preview.cssAngle),
      pdfAngle: Math.round(hit.cssAngle),
    };
    console.log('[add-watermark] preview vs pdf', JSON.stringify(report));
    expect(hit.cssAngle).toBeCloseTo(preview.cssAngle, 0);
    expect(Math.abs(hit.normCenter.x - preview.norm.x)).toBeLessThan(0.03);
    expect(Math.abs(hit.normCenter.y - preview.norm.y)).toBeLessThan(0.03);
    await s.close();
  });

  it('preview != result on a /Rotate 90 page: upright "Top Left" watermark', async () => {
    const s = await openTool(browser, TOOL);
    await s.upload([pdfUpload(await makePdf({ pages: 1, rotations: [90] }))]);
    await addWatermarkCard(s);
    await closePreview(s);
    await s.page.locator('button', { hasText: /^Top Left$/ }).click();
    await s.page.locator('input[type="range"][min="-90"][max="90"]').fill('0');
    await s.page.locator('input[type="range"][min="12"][max="120"]').fill('20');
    await s.page.locator('button', { hasText: 'Preview Watermarks' }).click();
    await modal(s).waitFor();
    await s.page.locator('img[alt^="Page "]').waitFor();
    await s.page.waitForTimeout(600);
    await forcePreviewRerender(s);
    const preview = await measurePreview(s);
    await closePreview(s);
    const file = await runAndDownload(s);
    const [hit] = await findText(file.bytes, 0, (t) => t.includes('WATERMARK'));
    console.log('[add-watermark] rotate-90 preview vs pdf', JSON.stringify({ preview: preview.norm, pdf: hit.normCenter, pdfAngle: hit.cssAngle }));
    expect(Math.abs(hit.cssAngle - preview.cssAngle)).toBeLessThan(1);
    expect(Math.abs(hit.normCenter.x - preview.norm.x)).toBeLessThan(0.05);
    expect(Math.abs(hit.normCenter.y - preview.norm.y)).toBeLessThan(0.05);
    await s.close();
  });

  it('colour: choosing the "Black" quick colour must produce black text in the PDF', async () => {
    const s = await openTool(browser, TOOL);
    await s.upload([pdfUpload(await makePdf({ pages: 1 }))]);
    await addWatermarkCard(s);
    await modal(s).locator('button[title="Black"]').click();
    await s.page.waitForTimeout(200);
    const previewColour = await s.page.evaluate(() => {
      const wm = document.querySelector('div[title^="Click to select"]') as HTMLElement;
      return getComputedStyle(wm.firstElementChild as HTMLElement).color;
    });
    expect(previewColour).toBe('rgb(0, 0, 0)'); // the preview does show black
    await closePreview(s);
    const file = await runAndDownload(s);
    const rg = (await lastContentStream(file.bytes, 0)).match(/([\d.]+) ([\d.]+) ([\d.]+) rg/);
    expect(rg?.slice(1, 4).map(Number)).toEqual([0, 0, 0]);
    await s.close();
  });

  it('colour: choosing "Red" must not come out pink (1, 0.7, 0.7)', async () => {
    const s = await openTool(browser, TOOL);
    await s.upload([pdfUpload(await makePdf({ pages: 1 }))]);
    await addWatermarkCard(s);
    await modal(s).locator('button[title="Red"]').click();
    await closePreview(s);
    const file = await runAndDownload(s);
    const rg = (await lastContentStream(file.bytes, 0)).match(/([\d.]+) ([\d.]+) ([\d.]+) rg/);
    expect(rg?.slice(1, 4).map(Number)).toEqual([1, 0, 0]);
    await s.close();
  });

  it('non-Latin text: a Ukrainian watermark ("КОНФІДЕНЦІЙНО") must work', async () => {
    const s = await openTool(browser, TOOL, 'uk');
    await s.upload([pdfUpload(await makePdf({ pages: 1 }))]);
    await addWatermarkCard(s);
    await closePreview(s);
    await s.page.locator('[data-testid="watermark-text-input"]').fill('КОНФІДЕНЦІЙНО');
    await s.run();
    const result = await settle(s);
    console.log('[add-watermark] cyrillic result:', result);
    expect(result).toBe('complete');
    // "complete" alone is not enough (the tool has a silent no-op failure mode): something must be
    // stamped - either real text (embedded Unicode font) or a rasterised image (canvas fallback)
    const [file] = await s.download();
    const stampedText = (await pageTexts(file.bytes))[0].includes('КОНФІДЕНЦІЙНО');
    const stampedImages = (await findImages(file.bytes, 0)).length;
    expect(stampedText || stampedImages > 0, 'Cyrillic watermark must actually be drawn').toBe(true);
    if (stampedImages > 0) {
      // rasterised fallback must follow the same geometry as text: default = centred on the page
      const [img] = await findImages(file.bytes, 0);
      expect(Math.abs(img.normCenter.x - 0.5)).toBeLessThan(0.03);
      expect(Math.abs(img.normCenter.y - 0.5)).toBeLessThan(0.03);
    }
    await s.close();
  });

  it('page chips: deselecting pages 1 and 2 of 3 must leave the watermark on page 3 only (not flip back to "all pages")', async () => {
    const s = await openTool(browser, TOOL);
    await s.upload([pdfUpload(await makePdf({ pages: 3 }))]);
    await addWatermarkCard(s);
    await modal(s).locator('button[title^="Page 1"]').click();
    await modal(s).getByText('Applied to pages: 2, 3').waitFor();
    await modal(s).locator('button[title^="Page 2"]').click();
    await s.page.waitForTimeout(300);
    const caption = await modal(s).locator('p', { hasText: /^Applied to/ }).textContent();
    await closePreview(s);
    const file = await runAndDownload(s);
    const texts = await pageTexts(file.bytes);
    console.log('[add-watermark] page chips caption:', caption, 'pages with watermark:', texts.map((t) => t.includes('WATERMARK')));
    expect(caption).toBe('Applied to pages: 3');
    expect(texts.map((t) => t.includes('WATERMARK'))).toEqual([false, false, true]);
    await s.close();
  });

  it('preview layout: the top of the page must be reachable in the preview (visible or scrollable) at 1366x900', async () => {
    const s = await openTool(browser, TOOL);
    await s.upload([pdfUpload(await makePdf({ pages: 1 }))]);
    await addWatermarkCard(s);
    const r = await s.page.evaluate(() => {
      const img = document.querySelector('img[alt^="Page "]') as HTMLElement;
      // nearest scrollable ancestor (robust against extra wrappers added by a fix);
      // falls back to the original grand-parent when nothing scrolls (= image fits completely)
      let container = img.parentElement as HTMLElement;
      while (container && !/(auto|scroll)/.test(getComputedStyle(container).overflowY)) {
        container = container.parentElement as HTMLElement;
      }
      if (!container) container = img.parentElement!.parentElement as HTMLElement;
      container.scrollTop = 0;
      const c = container.getBoundingClientRect();
      const top = img.getBoundingClientRect();
      container.scrollTop = container.scrollHeight;
      const bottom = img.getBoundingClientRect();
      return {
        containerTop: c.top,
        imgTopAtScroll0: top.top,
        hiddenPx: Math.round(c.top - top.top),
        hiddenBottomPx: Math.round(bottom.bottom - c.bottom),
      };
    });
    console.log('[add-watermark] preview clipping', JSON.stringify(r));
    expect(r.hiddenPx).toBeLessThanOrEqual(0);
    // ...and the bottom edge must be reachable by scrolling
    expect(r.hiddenBottomPx).toBeLessThanOrEqual(0);
    await s.close();
  });

  it('silent no-op: "Image" watermark without a chosen image must not end in "Done!" with an unchanged PDF', async () => {
    const s = await openTool(browser, TOOL);
    await s.upload([pdfUpload(await makePdf({ pages: 1 }))]);
    await addWatermarkCard(s);
    await closePreview(s);
    await s.page.locator('button', { hasText: /^Image$/ }).click();
    await s.run();
    const result = await settle(s, 8000);
    if (result === 'complete') {
      const [file] = await s.download();
      const imgs = await findImages(file.bytes, 0);
      const texts = await pageTexts(file.bytes);
      console.log('[add-watermark] image-without-file result: complete; images:', imgs.length, 'text:', texts[0]);
      expect(imgs.length + (texts[0].includes('WATERMARK') ? 1 : 0), 'something must have been stamped').toBeGreaterThan(0);
    } else {
      expect(result).toMatch(/^error: /);
    }
    await s.close();
  });

  it('stale page filter: watermark persisted with pages:[3] from an earlier PDF silently does nothing on a 1-page PDF', async () => {
    const s = await openTool(browser, TOOL);
    await seedLocalStorage(
      s,
      JSON.stringify([{ id: 'watermark-1', type: 'text', text: 'STALE', position: 'center', opacity: 30, rotation: 0, fontSize: 48, color: { r: 0.7, g: 0.7, b: 0.7 }, scale: 0.5, pages: [3] }]),
    );
    await s.upload([pdfUpload(await makePdf({ pages: 1 }))]);
    await s.page.getByText('Watermark 1').waitFor();
    await s.run();
    const result = await settle(s, 8000);
    if (result === 'complete') {
      const [file] = await s.download();
      const texts = await pageTexts(file.bytes);
      console.log('[add-watermark] stale pages result: complete; page text:', texts[0]);
      expect(texts[0]).toContain('STALE');
    } else {
      expect(result).toMatch(/^error: /);
    }
    await s.close();
  });

  it('localStorage holding valid JSON of the wrong shape must not crash the tool page', async () => {
    const s = await openTool(browser, TOOL);
    await seedLocalStorage(s, JSON.stringify({ version: 2, items: [] }));
    await s.upload([pdfUpload(await makePdf({ pages: 1 }))]);
    await s.page.waitForTimeout(1000);
    const bodyText = (await s.page.locator('body').innerText()).slice(0, 300);
    console.log('[add-watermark] wrong-shape storage -> pageErrors:', s.pageErrors.slice(0, 2), '| body:', bodyText.replace(/\s+/g, ' ').slice(0, 160));
    expect(realPageErrors(s)).toEqual([]);
    await expect(s.actionButton().isVisible()).resolves.toBe(true);
    await s.close();
  });

  it('CJK text (not in the bundled font) is rasterised in the browser and stamped where the preview shows it', async () => {
    const s = await openTool(browser, TOOL);
    await s.upload([pdfUpload(await makePdf({ pages: 1 }))]);
    await addWatermarkCard(s);
    await modal(s).locator('input[type="number"][min="-90"][max="90"]').last().fill('0');
    await closePreview(s);
    await s.page.locator('input[placeholder="e.g. CONFIDENTIAL, DRAFT"]').fill('機密文件');
    const file = await runAndDownload(s);
    const imgs = await findImages(file.bytes, 0);
    expect(imgs, 'rasterised text stamped as an image').toHaveLength(1);
    expect(Math.abs(imgs[0].normCenter.x - 0.5)).toBeLessThan(0.03);
    expect(Math.abs(imgs[0].normCenter.y - 0.5)).toBeLessThan(0.03);
    expect(realPageErrors(s)).toEqual([]);
    await s.close();
  });

  it('corner preset with the default 48pt text: preview and PDF agree and nothing is cut off (clamp)', async () => {
    const s = await openTool(browser, TOOL);
    await s.upload([pdfUpload(await makePdf({ pages: 1 }))]);
    await addWatermarkCard(s);
    await modal(s).locator('input[type="number"][min="-90"][max="90"]').last().fill('0');
    await closePreview(s);
    await s.page.locator('button', { hasText: /^Top Left$/ }).click();
    await s.page.locator('button', { hasText: 'Preview Watermarks' }).click();
    await modal(s).waitFor();
    await s.page.locator('img[alt^="Page "]').waitFor();
    await s.page.waitForTimeout(800);
    const preview = await measurePreview(s);
    const inside = await s.page.evaluate(() => {
      const img = (document.querySelector('img[alt^="Page "]') as HTMLElement).getBoundingClientRect();
      const wm = (document.querySelector('div[title^="Click to select"]') as HTMLElement).getBoundingClientRect();
      return wm.left >= img.left - 1 && wm.top >= img.top - 1 && wm.right <= img.right + 1 && wm.bottom <= img.bottom + 1;
    });
    expect(inside, 'overlay inside the page in the preview').toBe(true);
    await closePreview(s);
    const file = await runAndDownload(s);
    const visible = (await findText(file.bytes, 0, () => true)).map((r) => r.text).join('|');
    expect(visible).toContain('WATERMARK');
    const [hit] = await findText(file.bytes, 0, (t) => t.includes('WATERMARK'));
    expect(Math.abs(hit.normCenter.x - preview.norm.x)).toBeLessThan(0.03);
    expect(Math.abs(hit.normCenter.y - preview.norm.y)).toBeLessThan(0.03);
    await s.close();
  });

  it('preview keeps the watermark in place after a window resize (sizes follow the image)', async () => {
    const s = await openTool(browser, TOOL);
    await s.upload([pdfUpload(await makePdf({ pages: 1 }))]);
    await addWatermarkCard(s);
    const before = await measurePreview(s);
    await s.page.setViewportSize({ width: 1100, height: 760 });
    await s.page.waitForTimeout(500);
    const after = await measurePreview(s);
    expect(Math.abs(after.imgDisplayWidth - before.imgDisplayWidth)).toBeGreaterThan(5);
    expect(after.norm.x).toBeCloseTo(0.5, 1);
    expect(after.norm.y).toBeCloseTo(0.5, 1);
    expect(after.innerFontPx).toBeCloseTo((48 * after.imgDisplayWidth) / 595.28, 0);
    await s.close();
  });

  it('on /uk the settings card and the preview are translated (no hard-coded English)', async () => {
    const s = await openTool(browser, TOOL, 'uk');
    await s.upload([pdfUpload(await makePdf({ pages: 2 }))]);
    expect(await s.page.getByText('No watermarks added').count()).toBe(0);
    await addWatermarkCard(s);
    const modalText = (await modal(s).innerText()).replace(/\s+/g, ' ');
    expect(modalText).not.toMatch(/Watermark Preview|Drag watermarks|Apply to Pages|Quick Colors/);
    expect(modalText).toMatch(/Попередній перегляд водяного знака/);
    await closePreview(s);
    await s.page.locator('[data-testid="watermark-text-input"]').fill('');
    await s.run();
    const result = await settle(s);
    expect(result).toMatch(/^error: /);
    expect(result).not.toMatch(/has no text/); // validation error is translated too
    await s.close();
  });

  it('encrypted PDF: the error must be user-facing, not pdf-lib developer advice', async () => {
    const s = await openTool(browser, TOOL);
    await s.upload([pdfUpload(await makeEncryptedLookingPdf(), 'locked.pdf')]);
    await addWatermarkCard(s, { expectPreview: false });
    await modal(s).waitFor({ state: 'visible' });
    await closePreview(s);
    await s.run();
    const result = await settle(s);
    console.log('[add-watermark] encrypted result:', result);
    expect(result).toMatch(/^error: /);
    expect(result).not.toMatch(/PDFDocument\.load|ignoreEncryption/);
    await s.close();
  });
});
