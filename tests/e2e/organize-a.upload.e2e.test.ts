import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launchBrowser, type ToolSession } from '../helpers/browser';
import { makePdf } from '../helpers/fixtures';
import { openSession, listedFiles } from './organize-a.helpers';

/**
 * Playwright's setInputFiles() always dispatches a synthetic "change" event, which hides a real-browser
 * behaviour: Chrome does NOT fire "change" when the user picks exactly the same file again. These
 * tests therefore set the files through CDP (DOM.setFileInputFiles), which goes through Chrome's own
 * file-chooser code path and only fires the events a real user would get.
 */
let browser: Browser;
let tmpDir: string;
let pdfPath: string;

beforeAll(async () => {
  browser = await launchBrowser();
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'organize-a-'));
  pdfPath = path.join(tmpDir, 'invoice.pdf');
  fs.writeFileSync(pdfPath, await makePdf({ pages: 3 }));
});
afterAll(async () => {
  await browser?.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

async function chooseFileLikeAUser(s: ToolSession, toolId: string, files: string[]) {
  const cdp = await s.context.newCDPSession(s.page);
  const { root } = await cdp.send('DOM.getDocument');
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: `#tool-file-input-${toolId}` });
  await cdp.send('DOM.setFileInputFiles', { nodeId, files });
  await cdp.detach();
  await s.page.waitForTimeout(500);
}

describe('upload zone shared by merge / split / delete-pages / extract-pages', () => {
  it('sanity: choosing a file through the native code path uploads it', async () => {
    const s = await openSession(browser, 'delete-pages');
    await chooseFileLikeAUser(s, 'delete-pages', [pdfPath]);
    expect(await listedFiles(s.page)).toEqual(['invoice.pdf']);
    await s.close();
  });

  it('after removing a file, choosing the SAME file again uploads it (the <input> value is cleared)', async () => {
    const s = await openSession(browser, 'delete-pages');
    await chooseFileLikeAUser(s, 'delete-pages', [pdfPath]);
    expect(await listedFiles(s.page)).toEqual(['invoice.pdf']);
    const row = s.page.locator('div.group', { hasText: 'invoice.pdf' });
    await row.hover();
    await row.locator('button[title="Remove file"]').click();
    expect(await listedFiles(s.page)).toEqual([]);
    await chooseFileLikeAUser(s, 'delete-pages', [pdfPath]);
    expect(await listedFiles(s.page)).toEqual(['invoice.pdf']);
    await s.close();
  });

  it('merge - the same document can be added a second time through the file picker', async () => {
    const s = await openSession(browser, 'merge');
    await chooseFileLikeAUser(s, 'merge', [pdfPath]);
    await chooseFileLikeAUser(s, 'merge', [pdfPath]);
    expect(await listedFiles(s.page)).toEqual(['invoice.pdf', 'invoice.pdf']);
    await s.close();
  });
});
