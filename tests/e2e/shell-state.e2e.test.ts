/**
 * SHELL AUDIT (part 3) - generic ToolView mechanics that are NOT covered by shell-upload / shell-routing:
 *   - stray debug output in handleFiles
 *   - the upload zone / remove buttons stay live while a run is in flight (result <-> file mismatch)
 *   - errors raised while the "Done" card is shown (handleDownload) are never rendered
 *   - files dropped outside the drop zone
 *   - touch devices: the remove-file control
 *   - Header / MobileMenu links to the tool index
 *
 * Simple tools (merge, reverse-order) are only vehicles for the shared code paths.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser, Page } from 'playwright-core';
import { launchBrowser, ToolSession, BASE_URL, type UploadFile } from '../helpers/browser';
import { makePdf, pageTexts } from '../helpers/fixtures';

let browser: Browser;
beforeAll(async () => { browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); });

const pdf = (name: string, bytes: Uint8Array): UploadFile => ({ name, mimeType: 'application/pdf', bytes });

/** ToolSession.open waits for networkidle; the ad scripts on the page sometimes stall that - retry. */
async function open(toolId: string, locale = 'en'): Promise<ToolSession> {
  let last: unknown;
  for (let i = 0; i < 3; i++) {
    try {
      return await ToolSession.open(browser, toolId, locale);
    } catch (e) {
      last = e;
      if (!/Timeout/i.test(String(e))) throw e;
    }
  }
  throw last;
}

const listedFiles = (page: Page) => page.locator('p.text-sm.font-medium.text-surface-200.truncate').allTextContents();

// ───────────────────────────────────────── debug output ─────────────────────────────────────────

describe('handleFiles: debug output', () => {
  it('no stray "1" is logged when files are added to a multi-file tool', async () => {
    const s = await open('merge');
    const logs: string[] = [];
    s.page.on('console', (m) => { if (m.type() === 'log') logs.push(m.text()); });
    await s.upload([pdf('a.pdf', await makePdf({ pages: 1 })), pdf('b.pdf', await makePdf({ pages: 1 }))]);
    await s.page.waitForTimeout(500);
    expect(await listedFiles(s.page)).toEqual(['a.pdf', 'b.pdf']);
    expect(logs.filter((l) => l.trim() === '1')).toEqual([]);
    await s.close();
  });
});

// ─────────────────────────────── the shell stays interactive during a run ───────────────────────────────

/** Makes every File/Blob read take `ms` longer - the same effect a large document has. */
async function slowDownFileReads(page: Page, ms: number) {
  await page.evaluate((delay) => {
    const orig = Blob.prototype.arrayBuffer;
    Blob.prototype.arrayBuffer = function (this: Blob) {
      return new Promise<ArrayBuffer>((resolve, reject) => {
        setTimeout(() => orig.call(this).then(resolve, reject), delay);
      });
    };
  }, ms);
}

describe('a run is in flight (isProcessing)', () => {
  it('a file picked while the previous one is still being processed must not be paired with the old result', async () => {
    const s = await open('reverse-order');
    await slowDownFileReads(s.page, 4000);
    await s.upload([pdf('A.pdf', await makePdf({ pages: 2, label: (n) => `A${n}` }))]);
    await s.run();
    await s.page.getByText('Processing...').waitFor({ state: 'visible', timeout: 10_000 });

    // The drop zone / "Choose File" is still live while the spinner runs.
    await s.upload([pdf('B.pdf', await makePdf({ pages: 3, label: (n) => `B${n}` }))]);

    const r = await s.waitForResult(60_000);
    if (r.status === 'complete') {
      const out = (await s.download())[0];
      const texts = await pageTexts(out.bytes);
      const contentFrom = texts.some((t) => t.startsWith('A')) ? 'A' : 'B';
      // Whatever the shell decides to do (block the picker, cancel the run, re-run for B):
      // the downloaded name and the downloaded pages must belong to the same document.
      expect({ filename: out.filename, contentFrom }).toEqual({ filename: `${contentFrom}_reversed.pdf`, contentFrom });
    } else {
      // An explicit error is an acceptable outcome too.
      expect(r.status).toBe('error');
    }
    await s.close();
  });

  it('removing the file during the run must not end in a "Done" card for a file that is no longer selected', async () => {
    const s = await open('reverse-order');
    await slowDownFileReads(s.page, 4000);
    await s.upload([pdf('Contract.pdf', await makePdf({ pages: 2 }))]);
    await s.run();
    await s.page.getByText('Processing...').waitFor({ state: 'visible', timeout: 10_000 });

    const row = s.page.locator('div.group', { hasText: 'Contract.pdf' }).first();
    await row.hover();
    const removeBtn = row.locator('button[title="Remove file"]');
    const removable = (await removeBtn.count()) > 0 && (await removeBtn.isEnabled());
    if (removable) await removeBtn.click();

    const done = s.page.locator('div[class*="border-success-500"] h3').first();
    const appeared = await done.waitFor({ state: 'visible', timeout: 15_000 }).then(() => true, () => false);
    let filename: string | null = null;
    if (appeared) filename = (await s.download())[0]?.filename ?? null;
    // Correct: either the file cannot be removed mid-run (then its name is kept), or the run is dropped.
    const expected = removable
      ? { removedDuringRun: true, doneCard: false, filename: null }
      : { removedDuringRun: false, doneCard: true, filename: 'Contract_reversed.pdf' };
    expect({ removedDuringRun: removable, doneCard: appeared, filename }).toEqual(expected);
    await s.close();
  });
});

// ─────────────────────────────── errors raised while the Done card is shown ───────────────────────────────

describe('errors in the "Done" state', () => {
  it('a failing download is reported to the user', async () => {
    const s = await open('merge');
    await s.upload([pdf('a.pdf', await makePdf({ pages: 1 })), pdf('b.pdf', await makePdf({ pages: 1 }))]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });

    // Simulate the browser refusing the blob (quota / memory pressure on large outputs).
    await s.page.evaluate(() => {
      URL.createObjectURL = () => { throw new Error('simulated: out of memory'); };
    });
    await s.page.locator('div[class*="border-success-500"] button.btn-primary').first().click();
    await s.page.waitForTimeout(800);

    const visibleError = await s.page
      .locator('p[class*="text-error-"], [role="alert"]')
      .filter({ hasText: /fail|error|try again/i })
      .allTextContents();
    expect(visibleError.length, 'some visible failure message after the download threw').toBeGreaterThan(0);
    await s.close();
  });
});

// ─────────────────────────────────────── dropping next to the zone ───────────────────────────────────────

describe('drag & drop outside the upload zone', () => {
  it('a PDF dropped next to the drop zone is not handed to the browser (page-level dragover/drop guard)', async () => {
    const s = await open('merge');
    await s.upload([pdf('a.pdf', await makePdf({ pages: 1 })), pdf('b.pdf', await makePdf({ pages: 1 }))]);
    const prevented = await s.page.evaluate(() => {
      const dt = new DataTransfer();
      dt.items.add(new File([new Uint8Array([37, 80, 68, 70])], 'c.pdf', { type: 'application/pdf' }));
      const target = document.querySelector('header') ?? document.body; // anywhere that is not .upload-zone
      const over = new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt });
      const drop = new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt });
      target.dispatchEvent(over);
      target.dispatchEvent(drop);
      return { dragover: over.defaultPrevented, drop: drop.defaultPrevented };
    });
    // Without preventDefault() a real browser performs its default action: open c.pdf in this tab.
    expect(prevented).toEqual({ dragover: true, drop: true });
    await s.close();
  });
});

// ─────────────────────────────────────────── touch devices ───────────────────────────────────────────

describe('touch devices (no hover)', () => {
  async function mobilePage() {
    const ctx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
      userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36',
    });
    const page = await ctx.newPage();
    return { ctx, page };
  }

  it('the "Remove file" control is visible without hovering (touch devices have no hover)', async () => {
    const { ctx, page } = await mobilePage();
    await page.goto(`${BASE_URL}/en/tools/merge`, { waitUntil: 'domcontentloaded' });
    await page.locator('#tool-file-input-merge').waitFor({ state: 'attached', timeout: 30_000 });
    await page.waitForTimeout(1500); // hydration
    await page.setInputFiles('#tool-file-input-merge', [
      { name: 'a.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await makePdf({ pages: 1 })) },
      { name: 'wrong.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await makePdf({ pages: 1 })) },
    ]);
    const btn = page.locator('button[title="Remove file"]').first();
    await btn.waitFor({ state: 'attached', timeout: 15_000 });
    const opacity = await btn.evaluate((el) => getComputedStyle(el).opacity);
    expect(Number(opacity)).toBeGreaterThan(0);
    await ctx.close();
  });

  it('MobileMenu: the hamburger opens and "PDF Tools" leads to the localized tool index', async () => {
    const { ctx, page } = await mobilePage();
    await page.goto(`${BASE_URL}/uk/tools/merge`, { waitUntil: 'domcontentloaded' });
    await page.locator('#tool-file-input-merge').waitFor({ state: 'attached', timeout: 30_000 });
    await page.waitForTimeout(1500);
    await page.locator('button[aria-expanded]').first().click();
    const link = page.locator('aside[role="navigation"] a[href="/uk/tools"]');
    await link.waitFor({ state: 'visible', timeout: 10_000 });
    await link.click();
    await page.waitForURL('**/uk/tools', { timeout: 30_000 });
    await ctx.close();
  });

  it('a tool works end-to-end on a phone-sized touch viewport (reverse-order)', async () => {
    const { ctx, page } = await mobilePage();
    const downloads: import('playwright-core').Download[] = [];
    page.on('download', (d) => downloads.push(d));
    await page.goto(`${BASE_URL}/en/tools/reverse-order`, { waitUntil: 'domcontentloaded' });
    await page.locator('#tool-file-input-reverse-order').waitFor({ state: 'attached', timeout: 30_000 });
    await page.waitForTimeout(1500);
    await page.setInputFiles('#tool-file-input-reverse-order', [
      { name: 'm.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await makePdf({ pages: 2 })) },
    ]);
    await page.locator('button.btn-primary.btn-lg.w-full').last().click();
    await page.locator('div[class*="border-success-500"] h3').first().waitFor({ state: 'visible', timeout: 60_000 });
    // Both buttons of the Done card fit into the 390px viewport
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(1);
    await ctx.close();
  });
});

// ─────────────────────────────────────── multi-file list mechanics ───────────────────────────────────────

describe('multi-file tools (acceptMultiple)', () => {
  it('"Add More Files" appends; the same file can be listed twice and each row is removed individually', async () => {
    const s = await open('merge');
    const a = pdf('a.pdf', await makePdf({ pages: 1, label: () => 'A' }));
    const b = pdf('b.pdf', await makePdf({ pages: 1, label: () => 'B' }));
    await s.upload([a]);
    expect(await s.actionButton().isDisabled()).toBe(true); // needs 2 files
    await s.upload([b]);
    await s.upload([a]);
    expect(await listedFiles(s.page)).toEqual(['a.pdf', 'b.pdf', 'a.pdf']);

    const firstRow = s.page.locator('div.group', { hasText: 'a.pdf' }).first();
    await firstRow.hover();
    await firstRow.locator('button[title="Remove file"]').click();
    expect(await listedFiles(s.page)).toEqual(['b.pdf', 'a.pdf']);

    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const out = (await s.download())[0];
    expect(out.filename).toBe('b_merged.pdf');
    expect(await pageTexts(out.bytes)).toEqual(['B', 'A']);
    await s.close();
  });
});

// ───────────────────────────────────────── language switcher ─────────────────────────────────────────

describe('LanguageSwitcher on a tool page', () => {
  it('keeps the visitor on the same tool (/en/tools/rotate -> /uk/tools/rotate) and stores NEXT_LOCALE for legacy URLs', async () => {
    const s = await open('rotate');
    await s.page.locator('header button[aria-label]').filter({ hasText: 'English' }).first().click();
    await s.page.getByRole('button', { name: /Українська/ }).click();
    await s.page.waitForURL('**/uk/tools/rotate', { timeout: 30_000 });
    await s.page.locator('#tool-file-input-rotate').waitFor({ state: 'attached', timeout: 20_000 });
    const cookies = await s.context.cookies();
    expect(cookies.find((c) => c.name === 'NEXT_LOCALE')?.value).toBe('uk');
    const res = await s.page.goto(`${BASE_URL}/tools/compress`, { waitUntil: 'domcontentloaded' });
    expect(res?.status()).toBe(200);
    expect(new URL(s.page.url()).pathname).toBe('/uk/tools/compress');
    await s.close();
  });
});

// ───────────────────────────────────────── header navigation ─────────────────────────────────────────

describe('Header', () => {
  it('"PDF Tools" in the desktop header opens /<locale>/tools from a tool page', async () => {
    const s = await open('compress', 'de');
    await s.page.locator('header a.nav-link[href="/de/tools"]').first().click();
    await s.page.waitForURL('**/de/tools', { timeout: 30_000 });
    expect(await s.page.locator('a[href^="/de/tools/"]').count()).toBeGreaterThanOrEqual(40);
    await s.close();
  });
});
