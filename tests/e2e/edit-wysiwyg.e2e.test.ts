/**
 * Full-page editor (/en/edit): remaining "what you see is what you export" checks, touch input, i18n.
 * Tests whose name starts with "BUG:" encode the expected behaviour and FAIL on the current code.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser } from 'playwright-core';
import { launchBrowser } from '../helpers/browser';
import { makePdf } from '../helpers/fixtures';
import { placedTexts, placedBoxes } from '../unit/edit-helpers';
import { EditorSession } from './edit-session';

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
});
afterAll(async () => {
  await browser?.close();
});

/** Vertical centre of the rendered glyphs of an overlay, normalised to the page canvas. */
async function renderedTextCentreY(s: EditorSession, index = 0): Promise<number> {
  const c = await s.canvasBox();
  const rect = await s.overlayItems().nth(index).evaluate((el) => {
    const textDiv = el.querySelector('.relative') as HTMLElement;
    const range = document.createRange();
    range.selectNodeContents(textDiv);
    const r = range.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom };
  });
  return ((rect.top + rect.bottom) / 2 - c.y) / c.height;
}

describe('editor - WYSIWYG details', () => {
  it('BUG: a drawn signature keeps its proportions in the export (box height is normalised to the page HEIGHT, so it is stretched ~41% on A4)', async () => {
    const s = await EditorSession.open(browser);
    await s.load(await makePdf({ pages: 1 }));
    await s.tool('signature');
    await s.clickPage(0.4, 0.6);
    const pad = s.page.locator('div.fixed canvas');
    await pad.waitFor({ state: 'visible' });
    const b = (await pad.boundingBox())!;
    await s.page.mouse.move(b.x + 40, b.y + 60);
    await s.page.mouse.down();
    await s.page.mouse.move(b.x + 200, b.y + 120, { steps: 5 });
    await s.page.mouse.up();
    await s.page.locator('div.fixed button.btn-primary').click();
    await s.page.waitForFunction(() => document.querySelectorAll('.overlay-item').length === 1, null, { timeout: 5_000 });
    const img = (await placedBoxes(await s.exportBytes())).find((x) => x.kind === 'image')!;
    // SignaturePad canvas is 800 x 300
    expect(img.width / img.height).toBeCloseTo(800 / 300, 1);
    await s.close();
  });

  it('BUG: text in a box that was made taller stays vertically where the editor shows it (editor centres it, export pins it to the top)', async () => {
    const s = await EditorSession.open(browser);
    await s.load(await makePdf({ pages: 1 }));
    const item = await s.addText(0.2, 0.3, 'Centred label');
    await s.pagePoint(0.3, 0.35);
    const handle = item.locator('.resize-handle.cursor-s-resize');
    const h = (await handle.boundingBox())!;
    await s.page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
    await s.page.mouse.down();
    // the resize listeners are attached in a useEffect AFTER the mousedown re-render; on a loaded machine
    // the first moves can arrive before that (verifier: this made the test fail at its own precondition)
    await s.page.waitForTimeout(200);
    await s.page.mouse.move(h.x + h.width / 2, h.y + 60, { steps: 4 });
    await s.page.waitForTimeout(100);
    await s.page.mouse.move(h.x + h.width / 2, h.y + 120, { steps: 4 });
    await s.page.waitForTimeout(100);
    await s.page.mouse.up();
    const boxHeight = (await item.boundingBox())!.height;
    expect(boxHeight).toBeGreaterThan(100); // the resize itself works
    const seenCentre = await renderedTextCentreY(s);
    const t = (await placedTexts(await s.exportBytes())).find((i) => i.str === 'Centred label')!;
    const exportedCentre = (t.vy - 0.35 * t.size) / t.viewport.height;
    expect(Math.abs(exportedCentre - seenCentre), `editor shows the text centre at y=${seenCentre.toFixed(3)}, export has it at y=${exportedCentre.toFixed(3)}`).toBeLessThan(0.012);
    await s.close();
  });

  it('BUG: a long sentence keeps the chosen font size (editor wraps it at 16px, export squeezes it into one line down to 6pt)', async () => {
    const s = await EditorSession.open(browser);
    await s.load(await makePdf({ pages: 1 }));
    const sentence = 'This paragraph is intentionally long so that it is wider than the page and the editor has to wrap it over several lines for the user. '.repeat(2).trim();
    await s.addText(0.05, 0.3, sentence);
    const items = (await placedTexts(await s.exportBytes())).filter((i) => i.str.startsWith('This paragraph') || i.str.includes('intentionally'));
    expect(items.length).toBeGreaterThan(0);
    expect(items[0].size, 'exported font size').toBeGreaterThanOrEqual(15);
    await s.close();
  });
});

describe('editor - touch devices', () => {
  it('BUG: touch-dragging a text box from its centre MOVES it (on phones the enlarged resize handles cover the box, so it gets resized instead)', async () => {
    const s = await EditorSession.open(browser, { viewport: { width: 390, height: 844 }, touch: true });
    await s.load(await makePdf({ pages: 1 }));
    await s.closeMobileSidebar();
    await s.tool('text');
    const c = await s.canvasBox();
    await s.page.touchscreen.tap(c.x + c.width * 0.2, c.y + c.height * 0.2);
    await s.page.waitForFunction(() => document.querySelectorAll('.overlay-item').length === 1, null, { timeout: 5_000 });
    const item = s.overlayItems().first();
    const before = (await item.boundingBox())!;
    await s.touchDrag({ x: before.x + before.width / 2, y: before.y + before.height / 2 }, { x: before.x + before.width / 2 + 60, y: before.y + before.height / 2 + 80 });
    const after = (await item.boundingBox())!;
    // control for the touch simulation itself: the gesture reached the overlay and changed SOMETHING
    expect(JSON.stringify(after), 'touch gesture had no effect at all').not.toBe(JSON.stringify(before));
    // expected: moved by (60, 80) with unchanged size
    expect(Math.round(after.height), 'box was resized instead of moved').toBe(Math.round(before.height));
    expect(after.x - before.x).toBeGreaterThan(40);
    expect(after.y - before.y).toBeGreaterThan(60);
    await s.close();
  });

  it('BUG: a shape / highlight can be drawn with a finger (the drawing layer only has mouse handlers and no touch-action, so the page just scrolls)', async () => {
    const s = await EditorSession.open(browser, { viewport: { width: 390, height: 844 }, touch: true });
    await s.load(await makePdf({ pages: 1 }));
    await s.closeMobileSidebar();
    await s.tool('shape');
    const c = await s.canvasBox();
    await s.touchDrag({ x: c.x + c.width * 0.2, y: c.y + c.height * 0.3 }, { x: c.x + c.width * 0.7, y: c.y + c.height * 0.5 });
    await expect(s.overlayItems().count()).resolves.toBe(1);
    await s.close();
  });
});

describe('editor - i18n', () => {
  it('BUG: the item edit panels are translated (hard-coded English in AdvancedOverlayLayer while the rest of /uk/edit is Ukrainian)', async () => {
    const s = await EditorSession.open(browser, { path: '/uk/edit' });
    await s.load(await makePdf({ pages: 1 }));
    // toolbar IS localised:
    const textTool = s.page.locator('button', { hasText: 'Текст' });
    expect(await textTool.count()).toBeGreaterThan(0);
    await textTool.first().click();
    await s.clickPage(0.3, 0.3);
    await s.page.waitForFunction(() => document.querySelectorAll('.overlay-item').length === 1, null, { timeout: 5_000 });
    const item = s.overlayItems().first();
    await item.dblclick();
    await s.page.locator('.edit-panel').waitFor({ state: 'visible' });
    const labels = await s.page.locator('.edit-panel label, .edit-panel button').allInnerTexts();
    const english = labels.map((l) => l.trim()).filter((l) => /^(Text|Font|Size|Text Color|Background|Remove|Delete|Done)$/i.test(l));
    expect(english, `English strings in the Ukrainian editor: ${english.join(', ')}`).toEqual([]);
    await s.close();
  });
});
