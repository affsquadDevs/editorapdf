/**
 * Verifier probes for the editor audit (adversarial verification pass).
 * Regression tests for defects the first audit did not file.
 * Tests whose name starts with "BUG:" encode the expected behaviour and FAIL on the current code.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser } from 'playwright-core';
import { launchBrowser } from '../helpers/browser';
import sharp from 'sharp';
import { PDFName, PDFRawStream } from 'pdf-lib';
import { makePdf, loadPdf } from '../helpers/fixtures';
import { placedBoxes } from '../unit/edit-helpers';
import { EditorSession } from './edit-session';

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
});
afterAll(async () => {
  await browser?.close();
});

const texts = (s: EditorSession) => s.overlayItems().evaluateAll((els) => els.map((e) => (e.querySelector('.relative') as HTMLElement)?.innerText ?? ''));

describe('verifier - missed defects', () => {
  it('BUG: Undo followed by Redo restores the text the user typed (panel edits are never pushed to history, so Redo returns "New Text")', async () => {
    const s = await EditorSession.open(browser);
    await s.load(await makePdf({ pages: 1 }));
    await s.addText(0.2, 0.2, 'Invoice 42');
    expect(await texts(s)).toEqual(['Invoice 42']);
    await s.blur();
    await s.page.keyboard.press('Control+z');
    await s.page.keyboard.press('Control+Shift+z');
    await s.page.waitForTimeout(200);
    expect(await texts(s)).toEqual(['Invoice 42']);
    await s.close();
  });

  it('BUG: Backspace on another page must not delete an (invisibly) still-selected item of a page the user is no longer looking at', async () => {
    const s = await EditorSession.open(browser);
    await s.load(await makePdf({ pages: 2 }));
    await s.addText(0.2, 0.2, 'Keep me');
    await s.tool('select');
    await s.overlayItems().first().click(); // selects it (no visible selection state exists)
    await s.blur();
    await s.page.locator('button[title="Next page"]').click();
    await s.settle();
    await expect(s.overlayItems().count()).resolves.toBe(0); // page 2 has no items
    await s.blur();
    await s.page.keyboard.press('Backspace');
    await s.page.locator('button[title="Previous page"]').click();
    await s.settle();
    expect(await texts(s), 'item on page 1 was deleted by a Backspace pressed on page 2').toEqual(['Keep me']);
    await s.close();
  });

  it('BUG: clicking an empty spot of the page deselects - a later Backspace must not delete the item clicked earlier', async () => {
    const s = await EditorSession.open(browser);
    await s.load(await makePdf({ pages: 1 }));
    await s.addText(0.2, 0.2, 'Keep me');
    await s.tool('select');
    await s.overlayItems().first().click();
    await s.clickPage(0.7, 0.7); // empty area
    await s.blur();
    await s.page.keyboard.press('Backspace');
    await s.page.waitForTimeout(200);
    expect(await texts(s)).toEqual(['Keep me']);
    await s.close();
  });

  it('BUG: a phone photo (JPEG with EXIF orientation 6) is exported the way the editor shows it (the browser auto-rotates it, pdf-lib embeds the raw sideways pixels and stretches them into the portrait box)', async () => {
    // raw pixels 200x100 (landscape), EXIF orientation 6 => every browser displays it as 100x200 (portrait)
    const jpeg = new Uint8Array(
      await sharp({ create: { width: 200, height: 100, channels: 3, background: { r: 30, g: 30, b: 220 } } }).withMetadata({ orientation: 6 }).jpeg().toBuffer(),
    );
    const s = await EditorSession.open(browser);
    await s.load(await makePdf({ pages: 1 }));
    const item = await s.addImage(0.3, 0.3, jpeg, 'IMG_0001.jpg', 'image/jpeg');
    const natural = await item.locator('img').evaluate((el) => [(el as HTMLImageElement).naturalWidth, (el as HTMLImageElement).naturalHeight]);
    expect(natural, 'control: the editor preview shows the photo auto-rotated to portrait').toEqual([100, 200]);

    const bytes = await s.exportBytes();
    const painted = (await placedBoxes(bytes)).find((b) => b.kind === 'image')!;
    expect(painted).toBeDefined();
    const doc = await loadPdf(bytes);
    let xobj: [number, number] | null = null;
    for (const [, obj] of doc.context.enumerateIndirectObjects()) {
      if (obj instanceof PDFRawStream && obj.dict.get(PDFName.of('Subtype')) === PDFName.of('Image')) {
        xobj = [(obj.dict.get(PDFName.of('Width')) as any).asNumber(), (obj.dict.get(PDFName.of('Height')) as any).asNumber()];
      }
    }
    expect(xobj).not.toBeNull();
    // Upright in the export = either the pixels were re-encoded in display orientation (portrait XObject),
    // or the raw landscape XObject is painted with a 90deg rotated matrix (its x-axis runs vertically on the page).
    const [bl, br] = painted.points;
    const paintedRotated = Math.abs(br[1] - bl[1]) > Math.abs(br[0] - bl[0]);
    const reencodedPortrait = xobj![0] < xobj![1];
    expect(reencodedPortrait || paintedRotated, `XObject ${xobj!.join('x')} painted unrotated into a ${Math.round(painted.width)}x${Math.round(painted.height)}pt box`).toBe(true);
    await s.close();
  });
});
