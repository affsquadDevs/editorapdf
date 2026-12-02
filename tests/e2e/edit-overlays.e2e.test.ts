/**
 * Full-page editor (/en/edit): adding text / shapes / images / signature and what ends up in the export.
 * Positions are compared in pdf.js viewport space (see tests/unit/edit-helpers.ts).
 * Tests whose name starts with "BUG:" encode the expected behaviour and FAIL on the current code.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser } from 'playwright-core';
import { PDFName } from 'pdf-lib';
import { launchBrowser } from '../helpers/browser';
import { makePdf, makePng, makeJpeg, makeWebp, loadPdf, pageTexts } from '../helpers/fixtures';
import { placedTexts, placedBoxes, pageContent, imageXObjectCount } from '../unit/edit-helpers';
import { EditorSession } from './edit-session';

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
});
afterAll(async () => {
  await browser?.close();
});

describe('editor - text', () => {
  it('adds a text box where the user clicked, lets him edit it, and exports it at that spot', async () => {
    const s = await EditorSession.open(browser);
    await s.load(await makePdf({ pages: 2 }));
    await s.addText(0.3, 0.4, 'Invoice 42');
    const bytes = await s.exportBytes();
    const t = (await placedTexts(bytes, 1)).find((i) => i.str === 'Invoice 42')!;
    expect(t, 'text missing from export').toBeDefined();
    expect(t.vx / t.viewport.width).toBeGreaterThan(0.295);
    expect(t.vx / t.viewport.width).toBeLessThan(0.315);
    expect(t.vy / t.viewport.height).toBeGreaterThan(0.4);
    expect(t.vy / t.viewport.height).toBeLessThan(0.43);
    expect(t.size).toBeCloseTo(16, 0);
    expect((await pageTexts(bytes))[1]).toBe('Page 2');
    expect(s.pageErrors).toEqual([]);
    await s.close();
  });

  it('font, size, bold and colour from the edit panel reach the export', async () => {
    const s = await EditorSession.open(browser);
    await s.load(await makePdf({ pages: 1 }));
    const item = await s.addText(0.2, 0.3, 'Styled');
    await s.openPanel(item);
    await s.page.locator('.edit-panel select').selectOption('Times');
    await s.page.locator('.edit-panel input[type="number"]').fill('24');
    await s.page.locator('.edit-panel button[title="Bold"]').click();
    await s.page.locator('.edit-panel input[type="color"]').first().fill('#ff0000');
    await s.closePanel();
    const bytes = await s.exportBytes();
    const doc = await loadPdf(bytes);
    const t = (await placedTexts(bytes)).find((i) => i.str === 'Styled')!;
    // (the exporter may shave 0.5pt off to fit the auto-sized box - browser vs AFM metrics)
    expect(Math.abs(t.size - 24)).toBeLessThanOrEqual(1);
    const content = pageContent(doc, 0);
    expect(content).toMatch(/\/Times-Bold-\d+ 2[34](\.5)? Tf/);
    expect(content).toMatch(/1 0 0 rg/);
    await s.close();
  });

  it('BUG: Cyrillic text typed into a text box exports (currently: "Export failed. Please try again." and no file at all)', async () => {
    const s = await EditorSession.open(browser);
    await s.load(await makePdf({ pages: 1 }));
    await s.addText(0.2, 0.3, 'Привіт, світе');
    const r = await s.export();
    expect(r.status === 'failed' ? `failed: ${r.message} | ${s.consoleErrors.join(' | ')}` : r.status).toBe('downloaded');
    if (r.status === 'downloaded') expect((await pageTexts(r.bytes))[0]).toContain('Привіт');
    await s.close();
  });

  it('BUG: three lines of text stay inside the white box the editor shows (export uses 1.4 line spacing, editor 1.0)', async () => {
    const s = await EditorSession.open(browser);
    await s.load(await makePdf({ pages: 1 }));
    const item = await s.addText(0.2, 0.3, 'first line\nsecond line\nthird line');
    const box = (await item.boundingBox())!;
    const canvas = await s.canvasBox();
    const boxBottomNorm = (box.y + box.height - canvas.y) / canvas.height;
    const bytes = await s.exportBytes();
    const texts = await placedTexts(bytes);
    const third = texts.find((i) => i.str === 'third line')!;
    expect(third).toBeDefined();
    // the baseline of the last line must not be below the bottom edge of the box the user saw
    expect(third.vy / third.viewport.height).toBeLessThanOrEqual(boxBottomNorm + 0.002);
    // and the exported white background must be the box the user saw
    const bg = (await placedBoxes(bytes)).find((b) => b.kind === 'path')!;
    expect(bg.bottom / bg.viewport.height).toBeCloseTo(boxBottomNorm, 2);
    await s.close();
  });

  it('a text box can be dragged; the export follows', async () => {
    const s = await EditorSession.open(browser);
    await s.load(await makePdf({ pages: 1 }));
    const item = await s.addText(0.2, 0.2, 'Move me');
    await s.pagePoint(0.3, 0.25); // closing the edit panel can leave the box scrolled out of view
    const b = (await item.boundingBox())!;
    const c = await s.canvasBox();
    await s.page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await s.page.mouse.down();
    await s.page.mouse.move(b.x + b.width / 2 + 0.2 * c.width, b.y + b.height / 2 + 0.1 * c.height, { steps: 6 });
    await s.page.mouse.up();
    const bytes = await s.exportBytes();
    const t = (await placedTexts(bytes)).find((i) => i.str === 'Move me')!;
    expect(t.vx / t.viewport.width).toBeGreaterThan(0.39);
    expect(t.vx / t.viewport.width).toBeLessThan(0.42);
    expect(t.vy / t.viewport.height).toBeGreaterThan(0.3);
    expect(t.vy / t.viewport.height).toBeLessThan(0.34);
    await s.close();
  });

  it('BUG: every font offered in the Font picker is honoured by the export (Impact / Comic Sans / Verdana... silently become Helvetica)', async () => {
    const s = await EditorSession.open(browser);
    await s.load(await makePdf({ pages: 1 }));
    const item = await s.addText(0.2, 0.3, 'Headline');
    await s.openPanel(item);
    const offered = await s.page.locator('.edit-panel select option').evaluateAll((els) => els.map((e) => (e as HTMLOptionElement).value));
    const impactOffered = offered.includes('Impact');
    if (impactOffered) await s.page.locator('.edit-panel select').selectOption('Impact');
    await s.closePanel();
    const doc = await loadPdf(await s.exportBytes());
    const baseFonts = new Set<string>();
    for (const [, obj] of doc.context.enumerateIndirectObjects()) {
      const base = (obj as any).get?.(PDFName.of('BaseFont'));
      if (base) baseFonts.add(String(base));
    }
    const content = pageContent(doc, 0);
    const usedFont = /\/([A-Za-z-]+)-\d+ [\d.]+ Tf\s+[\d.]+ TL\s+[^\n]+Tm\s+<48/.exec(content)?.[1] ?? '';
    // Either Impact is not offered at all, or the exported text is not plain Helvetica.
    expect(!impactOffered || !/^Helvetica/.test(usedFont), `offered: ${offered.join(', ')} | exported font: ${usedFont}`).toBe(true);
    await s.close();
  });

  it('Delete in the edit panel (after confirmation) removes the text from the export', async () => {
    const s = await EditorSession.open(browser);
    await s.load(await makePdf({ pages: 1 }));
    const item = await s.addText(0.2, 0.2, 'Temporary');
    await s.openPanel(item);
    await s.page.locator('.edit-panel button', { hasText: /^Delete$/ }).click();
    await s.confirmDialog(/^Delete$/);
    await expect(s.overlayItems().count()).resolves.toBe(0);
    const bytes = await s.exportBytes();
    expect((await pageTexts(bytes))[0]).toBe('Page 1');
    await s.close();
  });
});

describe('editor - shapes', () => {
  it('rectangle (outline), filled circle and highlight are exported where they were drawn', async () => {
    const s = await EditorSession.open(browser);
    await s.load(await makePdf({ pages: 1 }));
    await s.shapeType('Rectangle');
    await s.dragPage([0.1, 0.2], [0.4, 0.3]);
    await s.shapeType('Circle');
    await s.page.locator('button[title="Filled shape"]').click();
    await s.dragPage([0.5, 0.2], [0.7, 0.3]);
    await s.shapeType('Highlight');
    await s.dragPage([0.1, 0.5], [0.6, 0.53]);
    await expect(s.overlayItems().count()).resolves.toBe(3);

    const bytes = await s.exportBytes();
    const boxes = (await placedBoxes(bytes)).filter((b) => b.kind === 'path');
    expect(boxes).toHaveLength(3);
    const norm = boxes.map((b) => [b.left / b.viewport.width, b.top / b.viewport.height, b.right / b.viewport.width, b.bottom / b.viewport.height]);
    const expectBox = (got: number[], want: number[]) => want.forEach((w, i) => expect(got[i]).toBeCloseTo(w, 2));
    expectBox(norm[0], [0.1, 0.2, 0.4, 0.3]);
    expectBox(norm[1], [0.5, 0.2, 0.7, 0.3]);
    expectBox(norm[2], [0.1, 0.5, 0.6, 0.53]);
    const content = pageContent(await loadPdf(bytes), 0);
    expect(content).toMatch(/1 1 0 rg/); // yellow highlight fill
    await s.close();
  });

  it('BUG: a line/arrow dragged from bottom-left to top-right keeps that direction (it is always drawn top-left -> bottom-right)', async () => {
    const s = await EditorSession.open(browser);
    await s.load(await makePdf({ pages: 1 }));
    await s.shapeType('Arrow');
    await s.dragPage([0.2, 0.5], [0.6, 0.3]); // start low-left, end high-right: arrow must point up-right
    await expect(s.overlayItems().count()).resolves.toBe(1);
    const bytes = await s.exportBytes();
    const shaft = (await placedBoxes(bytes)).filter((b) => b.kind === 'path')[0];
    const [start, end] = [shaft.points[0], shaft.points[shaft.points.length - 1]];
    expect(start[0] / shaft.viewport.width).toBeCloseTo(0.2, 2);
    expect(start[1] / shaft.viewport.height).toBeCloseTo(0.5, 2);
    expect(end[0] / shaft.viewport.width).toBeCloseTo(0.6, 2);
    expect(end[1] / shaft.viewport.height).toBeCloseTo(0.3, 2);
    await s.close();
  });

  it('BUG: a horizontal line (underline / strike-through) can be drawn (drags with <1% height are silently discarded)', async () => {
    const s = await EditorSession.open(browser);
    await s.load(await makePdf({ pages: 1 }));
    await s.shapeType('Line');
    await s.dragPage([0.2, 0.4], [0.6, 0.4]);
    await expect(s.overlayItems().count()).resolves.toBe(1);
    await s.close();
  });

  it('BUG: "Dashed" line style from Shape Settings is exported', async () => {
    const s = await EditorSession.open(browser);
    await s.load(await makePdf({ pages: 1 }));
    await s.shapeType('Rectangle');
    await s.dragPage([0.1, 0.2], [0.4, 0.3]);
    await s.tool('select');
    await s.overlayItems().first().click({ position: { x: 5, y: 5 } });
    await s.page.locator('.edit-panel').waitFor({ state: 'visible' });
    await s.page.locator('.edit-panel button', { hasText: /^Dashed$/ }).click();
    // the editor preview shows the dash
    expect(await s.page.locator('.overlay-item svg rect').first().getAttribute('stroke-dasharray')).toBe('5 5');
    await s.page.locator('.edit-panel button', { hasText: /^Done$/ }).click();
    const content = pageContent(await loadPdf(await s.exportBytes()), 0);
    expect(content).toMatch(/\[\s*5 5\s*\]\s*0 d/);
    await s.close();
  });

  it('BUG: the "Color" picker of a highlight changes the highlight (it edits shape.color, but rendering + export use shape.fillColor)', async () => {
    const s = await EditorSession.open(browser);
    await s.load(await makePdf({ pages: 1 }));
    await s.shapeType('Highlight');
    await s.dragPage([0.1, 0.5], [0.6, 0.55]);
    await s.tool('select');
    await s.overlayItems().first().click({ position: { x: 5, y: 5 } });
    await s.page.locator('.edit-panel').waitFor({ state: 'visible' });
    await s.page.locator('.edit-panel input[type="text"]').first().fill('#00ff00');
    const previewFill = await s.page.locator('.overlay-item svg rect').first().getAttribute('fill');
    await s.page.locator('.edit-panel button', { hasText: /^Done$/ }).click();
    const content = pageContent(await loadPdf(await s.exportBytes()), 0);
    expect(previewFill?.toLowerCase()).toBe('#00ff00');
    expect(content).toMatch(/0 1 0 rg/);
    await s.close();
  });
});

describe('editor - images & signature', () => {
  it('a PNG placed on the page is embedded at the clicked position', async () => {
    const s = await EditorSession.open(browser);
    await s.load(await makePdf({ pages: 1 }));
    await s.addImage(0.3, 0.3, await makePng(200, 100), 'logo.png', 'image/png');
    const bytes = await s.exportBytes();
    expect(imageXObjectCount(await loadPdf(bytes))).toBe(1);
    const img = (await placedBoxes(bytes)).find((b) => b.kind === 'image')!;
    expect(img.left / img.viewport.width).toBeCloseTo(0.3, 2);
    expect(img.top / img.viewport.height).toBeCloseTo(0.3, 2);
    expect(img.width / img.viewport.width).toBeCloseTo(0.2, 2);
    await s.close();
  });

  it('BUG: an inserted image keeps its aspect ratio in the export (the editor letterboxes it with object-contain, the export stretches it to the box)', async () => {
    const s = await EditorSession.open(browser);
    await s.load(await makePdf({ pages: 1 }));
    await s.addImage(0.3, 0.3, await makePng(200, 100), 'logo.png', 'image/png');
    const bytes = await s.exportBytes();
    const img = (await placedBoxes(bytes)).find((b) => b.kind === 'image')!;
    expect(img.width / img.height).toBeCloseTo(2, 1);
    await s.close();
  });

  it('a JPEG is embedded too', async () => {
    const s = await EditorSession.open(browser);
    await s.load(await makePdf({ pages: 1 }));
    await s.addImage(0.3, 0.3, await makeJpeg(200, 100), 'photo.jpg', 'image/jpeg');
    expect(imageXObjectCount(await loadPdf(await s.exportBytes()))).toBe(1);
    await s.close();
  });

  it('BUG: a WebP image that the picker accepts and the editor displays is in the export (silently dropped, "Export complete!")', async () => {
    const s = await EditorSession.open(browser);
    await s.load(await makePdf({ pages: 1 }));
    await s.addImage(0.3, 0.3, await makeWebp(200, 100), 'pic.webp', 'image/webp');
    await expect(s.overlayItems().count()).resolves.toBe(1); // visible in the editor
    const r = await s.export();
    expect(r.status).toBe('downloaded');
    if (r.status === 'downloaded') expect((await placedBoxes(r.bytes)).filter((b) => b.kind === 'image')).toHaveLength(1);
    await s.close();
  });

  it('BUG: an image rotated with "↻ 90°" in Image Settings is in the export (TypeError page.pushGraphicsState -> image dropped)', async () => {
    const s = await EditorSession.open(browser);
    await s.load(await makePdf({ pages: 1 }));
    const item = await s.addImage(0.3, 0.3, await makePng(200, 100), 'logo.png', 'image/png');
    await item.click({ position: { x: 10, y: 10 } });
    await s.page.locator('.edit-panel').waitFor({ state: 'visible' });
    await s.page.locator('.edit-panel button[title="Rotate 90°"]').click();
    await s.page.locator('.edit-panel button', { hasText: /^Done$/ }).click();
    const r = await s.export();
    expect(r.status).toBe('downloaded');
    if (r.status === 'downloaded') {
      const painted = (await placedBoxes(r.bytes)).filter((b) => b.kind === 'image');
      expect(painted.length, `console: ${s.consoleErrors.join(' | ')}`).toBe(1);
      // 200x100 image in a (0.2 W x 0.1 H) box turned by 90deg: the painted bbox is now taller than wide
      expect(painted[0].height).toBeGreaterThan(painted[0].width);
    }
    await s.close();
  });

  it('a drawn signature is embedded as a transparent PNG', async () => {
    const s = await EditorSession.open(browser);
    await s.load(await makePdf({ pages: 1 }));
    await s.tool('signature');
    await s.clickPage(0.5, 0.6);
    const pad = s.page.locator('div.fixed canvas');
    await pad.waitFor({ state: 'visible' });
    const b = (await pad.boundingBox())!;
    await s.page.mouse.move(b.x + 40, b.y + 60);
    await s.page.mouse.down();
    await s.page.mouse.move(b.x + 140, b.y + 100, { steps: 5 });
    await s.page.mouse.move(b.x + 260, b.y + 50, { steps: 5 });
    await s.page.mouse.up();
    await s.page.locator('div.fixed button.btn-primary').click();
    await s.page.waitForFunction(() => document.querySelectorAll('.overlay-item').length === 1, null, { timeout: 5_000 });
    const bytes = await s.exportBytes();
    const doc = await loadPdf(bytes);
    expect(imageXObjectCount(doc)).toBeGreaterThanOrEqual(1); // image (+ its SMask)
    const img = (await placedBoxes(bytes)).find((x) => x.kind === 'image')!;
    expect(img.left / img.viewport.width).toBeCloseTo(0.5, 2);
    expect(img.top / img.viewport.height).toBeCloseTo(0.6, 2);
    let hasSMask = false;
    for (const [, obj] of doc.context.enumerateIndirectObjects()) if ((obj as any).dict?.get?.(PDFName.of('SMask'))) hasSMask = true;
    expect(hasSMask).toBe(true);
    await s.close();
  });
});
