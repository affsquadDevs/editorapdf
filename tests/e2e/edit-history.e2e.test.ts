/**
 * Full-page editor (/en/edit): undo/redo, keyboard shortcuts, clipboard, autosave.
 * Tests whose name starts with "BUG:" encode the expected behaviour and FAIL on the current code.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser } from 'playwright-core';
import { launchBrowser } from '../helpers/browser';
import { makePdf, pageTexts } from '../helpers/fixtures';
import { EditorSession } from './edit-session';

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
});
afterAll(async () => {
  await browser?.close();
});

const texts = (s: EditorSession) => s.overlayItems().evaluateAll((els) => els.map((e) => (e.querySelector('.relative') as HTMLElement)?.innerText ?? ''));

/** Click an overlay in Select mode so that it becomes the selected item, then give the keyboard back to the window. */
async function select(s: EditorSession, index: number) {
  await s.tool('select');
  const item = s.overlayItems().nth(index);
  await item.scrollIntoViewIfNeeded();
  await item.click();
  await s.blur();
}

describe('editor - undo / redo', () => {
  it('Undo / Redo buttons and Ctrl+Z / Ctrl+Shift+Z work for added items; Ctrl+S exports', async () => {
    const s = await EditorSession.open(browser);
    await s.load(await makePdf({ pages: 1 }));
    expect(await s.undoButton().isDisabled()).toBe(true);
    await s.addText(0.2, 0.2);
    await s.addText(0.2, 0.4);
    await expect(s.overlayItems().count()).resolves.toBe(2);
    await s.undoButton().click();
    await expect(s.overlayItems().count()).resolves.toBe(1);
    await s.redoButton().click();
    await expect(s.overlayItems().count()).resolves.toBe(2);
    await s.blur();
    await s.page.keyboard.press('Control+z');
    await s.page.keyboard.press('Control+z');
    await expect(s.overlayItems().count()).resolves.toBe(0);
    await s.page.keyboard.press('Control+Shift+z');
    await expect(s.overlayItems().count()).resolves.toBe(1);

    const download = s.page.waitForEvent('download', { timeout: 30_000 });
    await s.page.keyboard.press('Control+s');
    expect((await download).suggestedFilename()).toBe('doc_edited.pdf');
    await s.close();
  });

  it('BUG: "Delete page?" says "This action can be undone" - Undo must bring the page back', async () => {
    const s = await EditorSession.open(browser);
    await s.load(await makePdf({ pages: 3 }));
    await s.page.locator('button[title="Delete page"]').click();
    const dialogText = await s.page.locator('text=This action can be undone').count();
    expect(dialogText).toBe(1);
    await s.confirmDialog(/^Delete Page$/);
    await expect(s.thumbnails().count()).resolves.toBe(2);
    expect(await s.undoButton().isDisabled(), 'Undo button is disabled right after deleting a page').toBe(false);
    await s.undoButton().click();
    await expect(s.thumbnails().count()).resolves.toBe(3);
    await s.close();
  });

  it('BUG: Undo after rotating a page undoes the rotation only (it silently removes the previous edit instead)', async () => {
    const s = await EditorSession.open(browser);
    await s.load(await makePdf({ pages: 1 }));
    await s.addText(0.2, 0.2);
    await s.rotatePage();
    await s.undoButton().click();
    await s.settle();
    const c = await s.canvasBox();
    expect(c.height, 'page should be portrait again').toBeGreaterThan(c.width);
    await expect(s.overlayItems().count(), 'the text added before rotating must survive').resolves.toBe(1);
    await s.close();
  });

  it('Undo after editing a text box restores the previous text', async () => {
    const s = await EditorSession.open(browser);
    await s.load(await makePdf({ pages: 1 }));
    await s.addText(0.2, 0.2, 'Invoice 42');
    expect(await texts(s)).toEqual(['Invoice 42']);
    await s.blur();
    await s.page.keyboard.press('Control+z');
    expect(await texts(s)).toEqual(['New Text']);
    await s.close();
  });

  it('Delete key removes the selected item', async () => {
    const s = await EditorSession.open(browser);
    await s.load(await makePdf({ pages: 1 }));
    await s.addText(0.2, 0.2);
    await s.addText(0.2, 0.4);
    await select(s, 1);
    await s.page.keyboard.press('Delete');
    await expect(s.overlayItems().count()).resolves.toBe(1);
    await s.close();
  });

  it('Undo after a Delete-key removal brings that item back', async () => {
    const s = await EditorSession.open(browser);
    await s.load(await makePdf({ pages: 1 }));
    await s.addText(0.2, 0.2);
    await s.addText(0.2, 0.4);
    await select(s, 1);
    await s.page.keyboard.press('Delete');
    await expect(s.overlayItems().count()).resolves.toBe(1);
    await s.page.keyboard.press('Control+z');
    await expect(s.overlayItems().count()).resolves.toBe(2);
    await s.close();
  });
});

describe('editor - clipboard shortcuts', () => {
  it('BUG: Ctrl+C then Ctrl+V pastes a copy of the selected text box', async () => {
    const s = await EditorSession.open(browser);
    await s.load(await makePdf({ pages: 1 }));
    await s.addText(0.2, 0.2, 'Stamp');
    await select(s, 0);
    await s.page.keyboard.press('Control+c');
    await s.page.keyboard.press('Control+v');
    await s.page.waitForTimeout(300);
    expect(await texts(s)).toEqual(['Stamp', 'Stamp']);
    const bytes = await s.exportBytes();
    expect((await pageTexts(bytes))[0].match(/Stamp/g)?.length).toBe(2);
    await s.close();
  });

  it('BUG: Ctrl+D duplicates the selected item', async () => {
    const s = await EditorSession.open(browser);
    await s.load(await makePdf({ pages: 1 }));
    await s.addText(0.2, 0.2, 'Dup');
    await select(s, 0);
    await s.page.keyboard.press('Control+d');
    await s.page.waitForTimeout(300);
    expect(await texts(s)).toEqual(['Dup', 'Dup']);
    await s.close();
  });

  it('BUG: Ctrl+F (browser find) is not blocked while the editor has no search of its own', async () => {
    const s = await EditorSession.open(browser);
    const prevented = await s.page.evaluate(() => {
      const e = new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true, cancelable: true });
      window.dispatchEvent(e);
      return e.defaultPrevented;
    });
    expect(prevented).toBe(false);
    await s.close();
  });
});

describe('editor - autosave', () => {
  it('writes the edit state to localStorage["pdf-editor-autosave"] 30s after the last change', async () => {
    const s = await EditorSession.open(browser, { installClock: true });
    await s.load(await makePdf({ pages: 1 }));
    await s.addText(0.2, 0.2, 'Confidential note');
    await s.page.clock.fastForward(31_000);
    await s.page.waitForFunction(() => !!localStorage.getItem('pdf-editor-autosave'), null, { timeout: 10_000 });
    const saved = JSON.parse((await s.page.evaluate(() => localStorage.getItem('pdf-editor-autosave')))!);
    expect(saved.fileName).toBe('doc.pdf');
    expect(JSON.stringify(saved.pages)).toContain('Confidential note');
    await s.close();
  });

  it('BUG: closing the document removes the autosaved content (it is never read back NOR cleared - stays in localStorage forever)', async () => {
    const s = await EditorSession.open(browser, { installClock: true });
    await s.load(await makePdf({ pages: 1 }));
    await s.addText(0.2, 0.2, 'Confidential note');
    await s.page.clock.fastForward(31_000);
    await s.page.waitForFunction(() => !!localStorage.getItem('pdf-editor-autosave'), null, { timeout: 10_000 });
    await s.page.locator('button', { hasText: 'Close PDF' }).first().click();
    await Promise.all([s.page.waitForURL(/\/en\/?$/, { timeout: 20_000 }), s.page.locator('button', { hasText: 'Close Document' }).click()]);
    const leftover = await s.page.evaluate(() => localStorage.getItem('pdf-editor-autosave'));
    expect(leftover ?? '', 'typed text is still readable in localStorage after "Close Document"').not.toContain('Confidential note');
    await s.close();
  });
});
