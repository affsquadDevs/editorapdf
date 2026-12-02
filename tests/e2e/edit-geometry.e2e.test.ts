/**
 * Full-page editor (/en/edit): does "what I see is what I export" hold when the page is zoomed,
 * rotated, shown on a phone, or has an unusual page geometry?
 *
 * Each test clicks at a point given RELATIVE TO THE RENDERED PAGE (the canvas the user looks at)
 * and checks that the exported text sits at the same relative point of the exported page
 * (pdf.js viewport space, see tests/unit/edit-helpers.ts).
 * Tests whose name starts with "BUG:" encode the expected behaviour and FAIL on the current code.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser } from 'playwright-core';
import { launchBrowser } from '../helpers/browser';
import { makePdf, makeOffsetBoxPdf } from '../helpers/fixtures';
import { placedTexts, type PlacedText } from '../unit/edit-helpers';
import { EditorSession } from './edit-session';

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
});
afterAll(async () => {
  await browser?.close();
});

/** The exported baseline starts just right of / below the clicked point (box padding + one font size). */
function expectNear(t: PlacedText | undefined, nx: number, ny: number) {
  expect(t, 'added text missing from the export').toBeDefined();
  const x = t!.vx / t!.viewport.width;
  const y = t!.vy / t!.viewport.height;
  expect(x, `x: clicked ${nx}, exported ${x.toFixed(3)}`).toBeGreaterThan(nx - 0.01);
  expect(x, `x: clicked ${nx}, exported ${x.toFixed(3)}`).toBeLessThan(nx + 0.03);
  expect(y, `y: clicked ${ny}, exported ${y.toFixed(3)}`).toBeGreaterThan(ny - 0.005);
  expect(y, `y: clicked ${ny}, exported ${y.toFixed(3)}`).toBeLessThan(ny + 0.05);
  expect(t!.dirX, 'text must be upright in the exported view').toBeCloseTo(1, 1);
}

async function layerMatchesCanvas(s: EditorSession) {
  const c = await s.canvasBox();
  const l = await s.layerBox();
  return { canvas: [Math.round(c.width), Math.round(c.height)], layer: [Math.round(l.width), Math.round(l.height)] };
}

/** The overlay layer must cover exactly the rendered page (2px rounding tolerance). */
function expectGlued(g: { canvas: number[]; layer: number[] }) {
  const msg = `canvas ${g.canvas.join('x')} vs overlay layer ${g.layer.join('x')}`;
  expect(Math.abs(g.layer[0] - g.canvas[0]), msg).toBeLessThanOrEqual(2);
  expect(Math.abs(g.layer[1] - g.canvas[1]), msg).toBeLessThanOrEqual(2);
}

describe('editor - overlay geometry', () => {
  it('zoom 150% (page still fits the viewer): position and font size are zoom independent', async () => {
    const s = await EditorSession.open(browser);
    await s.load(await makePdf({ pages: 1 }));
    await s.zoomIn(2);
    await s.addText(0.6, 0.3, 'Zoomed');
    const t = (await placedTexts(await s.exportBytes())).find((i) => i.str === 'Zoomed');
    expectNear(t, 0.6, 0.3);
    expect(Math.abs(t!.size - 16)).toBeLessThanOrEqual(1); // (exporter may shave 0.5pt to fit the auto-sized box)
    await s.close();
  });

  it('BUG: zoom 200% on a 1366px screen - the overlay layer must stay glued to the (CSS-shrunk) canvas', async () => {
    const s = await EditorSession.open(browser);
    await s.load(await makePdf({ pages: 1 }));
    await s.zoomIn(4);
    const g = await layerMatchesCanvas(s);
    expectGlued(g);
    await s.close();
  });

  it('BUG: zoom 200% on a 1366px screen - text lands where the user clicked', async () => {
    const s = await EditorSession.open(browser);
    await s.load(await makePdf({ pages: 1 }));
    await s.zoomIn(4);
    await s.addText(0.7, 0.3, 'Far right');
    expectNear((await placedTexts(await s.exportBytes())).find((i) => i.str === 'Far right'), 0.7, 0.3);
    await s.close();
  });

  it('BUG: phone viewport (390px) at the default 100% zoom - overlay layer matches the page', async () => {
    const s = await EditorSession.open(browser, { viewport: { width: 390, height: 844 } });
    await s.load(await makePdf({ pages: 1 }));
    // close the page sidebar that covers the screen on mobile
    await s.page.locator('div.fixed.inset-0.bg-black\\/50').click({ position: { x: 360, y: 400 } });
    await s.page.waitForTimeout(400);
    const g = await layerMatchesCanvas(s);
    expectGlued(g);
    await s.close();
  });

  it('BUG: phone viewport (390px) - text lands where the user tapped', async () => {
    const s = await EditorSession.open(browser, { viewport: { width: 390, height: 844 } });
    await s.load(await makePdf({ pages: 1 }));
    await s.page.locator('div.fixed.inset-0.bg-black\\/50').click({ position: { x: 360, y: 400 } });
    await s.page.waitForTimeout(400);
    await s.tool('text');
    await s.clickPage(0.5, 0.5);
    await s.page.waitForFunction(() => document.querySelectorAll('.overlay-item').length === 1, null, { timeout: 5_000 });
    expectNear((await placedTexts(await s.exportBytes())).find((i) => i.str === 'New Text'), 0.5, 0.5);
    await s.close();
  });

  it('BUG: after "Rotate" the overlay layer has the rotated page size', async () => {
    const s = await EditorSession.open(browser);
    await s.load(await makePdf({ pages: 1 }));
    await s.rotatePage();
    const g = await layerMatchesCanvas(s);
    expect(g.canvas[0]).toBeGreaterThan(g.canvas[1]); // landscape now
    expectGlued(g);
    await s.close();
  });

  it('BUG: text added to a page the user rotated lands where he clicked, upright', async () => {
    const s = await EditorSession.open(browser);
    await s.load(await makePdf({ pages: 1 }));
    await s.rotatePage();
    await s.addText(0.3, 0.3, 'On rotated');
    expectNear((await placedTexts(await s.exportBytes())).find((i) => i.str === 'On rotated'), 0.3, 0.3);
    await s.close();
  });

  it('BUG: text added BEFORE rotating stays on the same spot of the page content after rotating', async () => {
    const s = await EditorSession.open(browser);
    await s.load(await makePdf({ pages: 1 }));
    // put the box right under the "Page 1" label (label baseline is at x=50pt, y=80pt from the top)
    const item = await s.addText(50 / 595.28, 100 / 841.89, 'Under label');
    await s.rotatePage();
    // In the rotated view (90deg clockwise) the label now runs top->bottom along the right edge.
    // The overlay must have moved with the page content: it should now be near the top-right corner.
    const b = (await item.boundingBox())!;
    const c = await s.canvasBox();
    const nx = (b.x + b.width / 2 - c.x) / c.width;
    expect(nx, 'overlay should follow the page content to the right side of the rotated view').toBeGreaterThan(0.75);
    await s.close();
  });

  it('BUG: source page with /Rotate 90 (typical scanner output) - text lands where the user clicked, upright', async () => {
    const s = await EditorSession.open(browser);
    await s.load(await makePdf({ pages: 1, rotations: [90] }));
    const g = await layerMatchesCanvas(s);
    expectGlued(g); // the editor itself is consistent here...
    await s.addText(0.2, 0.3, 'Scanned');
    // ...but the export is not
    expectNear((await placedTexts(await s.exportBytes())).find((i) => i.str === 'Scanned'), 0.2, 0.3);
    await s.close();
  });

  it('BUG: page with an offset MediaBox + CropBox - text lands where the user clicked', async () => {
    const s = await EditorSession.open(browser);
    await s.load(await makeOffsetBoxPdf());
    await s.addText(0.5, 0.5, 'Centre');
    expectNear((await placedTexts(await s.exportBytes())).find((i) => i.str === 'Centre'), 0.5, 0.5);
    await s.close();
  });

  it('second page with a different size: text lands where the user clicked', async () => {
    const s = await EditorSession.open(browser);
    await s.load(await makePdf({ pages: 2, sizes: [[595.28, 841.89], [792, 612]] }));
    await s.page.locator('button[title="Next page"]').click();
    await s.settle();
    await s.addText(0.6, 0.4, 'Landscape');
    const bytes = await s.exportBytes();
    expectNear((await placedTexts(bytes, 2)).find((i) => i.str === 'Landscape'), 0.6, 0.4);
    await s.close();
  });
});
