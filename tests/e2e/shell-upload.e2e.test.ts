/**
 * SHELL AUDIT - generic ToolView mechanics shared by every tool:
 *   handleFiles (type validation, drag & drop, unreadable PDFs), handleRemoveFile, handleReset ("Start Over"),
 *   error banner lifetime, state that leaks from one file / run into the next, download naming.
 *
 * Individual tool logic is NOT re-tested here - simple tools (reverse-order, compress, delete-pages,
 * rotate, split-by-size) are only used as vehicles for the shared code paths.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { PDFDocument, PDFName, PDFHexString } from 'pdf-lib';
import { launchBrowser, ToolSession, type UploadFile } from '../helpers/browser';
import { makePdf, loadPdf, pageTexts } from '../helpers/fixtures';

let browser: Browser;
let tmpDir: string;
beforeAll(async () => {
  browser = await launchBrowser();
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shell-upload-'));
});
afterAll(async () => {
  await browser?.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

// ───────────────────────────────────────────── helpers ─────────────────────────────────────────────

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

/** A structurally valid PDF whose trailer carries /Encrypt - pdf-lib refuses it exactly like a real protected PDF. */
async function makeEncryptedPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage([300, 300]);
  const enc = doc.context.obj({ Filter: 'Standard', V: 1, R: 2, Length: 40, P: -44 });
  enc.set(PDFName.of('O'), PDFHexString.of('00'.repeat(32)));
  enc.set(PDFName.of('U'), PDFHexString.of('11'.repeat(32)));
  doc.context.trailerInfo.Encrypt = doc.context.register(enc);
  return doc.save({ useObjectStreams: false });
}

const CORRUPT = new TextEncoder().encode('%PDF-1.7\nthis is not really a pdf\n%%EOF');
const DOCX: UploadFile = {
  name: 'notes.docx',
  mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  bytes: new TextEncoder().encode('PK definitely not a pdf'),
};

/** Real drag & drop: the <input accept> filter does not apply on this path. */
async function dropFiles(page: Page, files: UploadFile[]) {
  await page.evaluate((list) => {
    const dt = new DataTransfer();
    for (const f of list) {
      const bytes = Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0));
      dt.items.add(new File([bytes], f.name, { type: f.mimeType }));
    }
    const zone = document.querySelector('.upload-zone')!;
    zone.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
    zone.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
  }, files.map((f) => ({ name: f.name, mimeType: f.mimeType, b64: Buffer.from(f.bytes).toString('base64') })));
  await page.waitForTimeout(300);
}

/** Names shown in the "N file(s) selected" list. */
const listedFiles = (page: Page) => page.locator('p.text-sm.font-medium.text-surface-200.truncate').allTextContents();

async function removeFile(page: Page, name: string) {
  const row = page.locator('div.group', { hasText: name }).first();
  await row.hover();
  await row.locator('button[title="Remove file"]').click();
  await page.waitForTimeout(200);
}

/** Any user-visible problem report: the red error banner or a yellow warning box. */
async function visibleProblemText(s: ToolSession): Promise<string | null> {
  const err = await s.errorText();
  if (err) return err;
  // only message paragraphs - the coloured "related tools" cards (<a>) of ToolInfo are not messages
  const warn = s.page.locator('p[class*="text-warning-"], p[class*="text-error-4"]').filter({ hasText: /\S/ });
  const texts = (await warn.allTextContents()).map((t) => t.trim()).filter(Boolean);
  // static notes that are always on the page do not count
  const dynamic = texts.filter((t) => !/cannot delete all pages|permanent and cannot be undone/i.test(t));
  return dynamic.length ? dynamic.join(' | ') : null;
}

const pageGrid = (page: Page) => page.locator('div.grid.grid-cols-5 > button');
const waitForGrid = (page: Page, n: number) =>
  page.waitForFunction((count) => document.querySelectorAll('div.grid.grid-cols-5 > button').length === count, n, { timeout: 20_000 });

/** Picks files through Chrome's own file-input code path (no synthetic change event like setInputFiles()). */
async function chooseLikeAUser(s: ToolSession, files: string[]) {
  const cdp = await s.context.newCDPSession(s.page);
  const { root } = await cdp.send('DOM.getDocument');
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: `#tool-file-input-${s.toolId}` });
  await cdp.send('DOM.setFileInputFiles', { nodeId, files });
  await cdp.detach();
  await s.page.waitForTimeout(500);
}

const appErrors = (s: ToolSession) => s.pageErrors.filter((e) => e.trim() !== 'undefined' && !/Uncaught \(in promise\) undefined/.test(e));

// ───────────────────────────────────── smoke: every tool page ─────────────────────────────────────

const panelSrc = fs.readFileSync(path.resolve(import.meta.dirname, '../../app/components/ToolsPanel.tsx'), 'utf8');
const IDS = [...panelSrc.matchAll(/id: '([a-z0-9-]+)', title: '/g)].map((m) => m[1]);
const EXPECTED_ACCEPT: Record<string, string> = {
  'images-to-pdf': '.png,.jpg,.jpeg,.webp,.gif,.bmp,image/*',
  'html-to-pdf': '.html,.htm,text/html',
  'word-to-pdf': '.doc,.docx',
  'excel-to-pdf': '.xls,.xlsx',
};
const MULTI = ['merge', 'images-to-pdf'];

describe('smoke: every tool page renders its upload zone', () => {
  for (const id of IDS) {
    it(`${id}: upload input present, accept/multiple match the tool, no runtime exception`, async () => {
      const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
      const page = await ctx.newPage();
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(String(e)));
      const res = await page.goto(`${process.env.E2E_BASE_URL ?? 'http://localhost:3100'}/en/tools/${id}`, { waitUntil: 'domcontentloaded' });
      try {
        expect(res?.status(), `HTTP status of /en/tools/${id}`).toBe(200);
        const input = page.locator(`#tool-file-input-${id}`);
        await input.waitFor({ state: 'attached', timeout: 15_000 });
        expect(await input.getAttribute('accept')).toBe(EXPECTED_ACCEPT[id] ?? '.pdf,application/pdf');
        expect(await input.evaluate((el) => (el as HTMLInputElement).multiple)).toBe(MULTI.includes(id));
        // the three "How it works" steps + the title are rendered
        expect(await page.locator('ol > li').count()).toBeGreaterThanOrEqual(3);
        expect(((await page.locator('h1').first().textContent()) ?? '').length).toBeGreaterThan(2);
        expect(errors.filter((e) => e.trim() !== 'undefined' && !/in promise\) undefined/.test(e))).toEqual([]);
      } finally {
        await ctx.close();
      }
    });
  }
});

// ─────────────────────────────────────── handleFiles validation ───────────────────────────────────────

describe('handleFiles: what is accepted', () => {
  it('drag & drop of a valid PDF behaves like the picker (reverse-order: run, download, name, content)', async () => {
    const s = await open('reverse-order');
    await dropFiles(s.page, [pdf('Report.Final.PDF', await makePdf({ pages: 3 }))]);
    expect(await listedFiles(s.page)).toEqual(['Report.Final.PDF']);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(files.map((f) => f.filename)).toEqual(['Report.Final_reversed.pdf']);
    expect(await pageTexts(files[0].bytes)).toEqual(['Page 3', 'Page 2', 'Page 1']);
    expect(appErrors(s)).toEqual([]);
    await s.close();
  });

  it('dropping two PDFs on a single-file tool keeps exactly one (the first)', async () => {
    const s = await open('compress');
    await dropFiles(s.page, [pdf('first.pdf', await makePdf({ pages: 1 })), pdf('second.pdf', await makePdf({ pages: 2 }))]);
    expect(await listedFiles(s.page)).toEqual(['first.pdf']);
    await s.close();
  });

  it('a valid .pdf whose File.type is not "application/pdf" (empty / application/octet-stream, as some Android and Linux pickers report) still gets its pages loaded', async () => {
    const s = await open('rotate');
    await s.upload([{ name: 'scan.pdf', mimeType: 'application/octet-stream', bytes: await makePdf({ pages: 3 }) }]);
    expect(await listedFiles(s.page)).toEqual(['scan.pdf']);
    const cards = await expect
      .poll(() => s.page.locator('span:text-matches("^Page \\\\d+$")').count(), { timeout: 8_000 })
      .toBe(3)
      .then(() => 3, async () => s.page.locator('span:text-matches("^Page \\\\d+$")').count());
    expect({ pageCards: cards, problem: await visibleProblemText(s) }).toEqual({ pageCards: 3, problem: null });
    await s.close();
  });

  it('a .docx dropped on a PDF-only tool is rejected up-front with a message', async () => {
    const s = await open('compress');
    await dropFiles(s.page, [DOCX]);
    const listed = await listedFiles(s.page);
    const problem = await visibleProblemText(s);
    expect({ listed, problem }).toEqual({ listed: [], problem: expect.stringMatching(/pdf/i) });
    await s.close();
  });

  it('a .docx renamed to .pdf (ZIP magic bytes, correct extension and MIME) is rejected - File.type and the name are not trusted', async () => {
    const s = await open('compress');
    await dropFiles(s.page, [{ name: 'renamed.pdf', mimeType: 'application/pdf', bytes: new TextEncoder().encode('PK\u0003\u0004 this is a docx really') }]);
    expect({ listed: await listedFiles(s.page), problem: await visibleProblemText(s) }).toEqual({ listed: [], problem: expect.stringMatching(/pdf/i) });
    await s.close();
  });

  it('a PDF dropped next to the drop zone (anywhere on the page) is picked up by the tool', async () => {
    const s = await open('reverse-order');
    const bytes = await makePdf({ pages: 2 });
    await s.page.evaluate((b64) => {
      const dt = new DataTransfer();
      dt.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], 'missed.pdf', { type: 'application/pdf' }));
      const target = document.querySelector('header') ?? document.body;
      target.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
      target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    }, Buffer.from(bytes).toString('base64'));
    await expect.poll(() => listedFiles(s.page), { timeout: 5_000 }).toEqual(['missed.pdf']);
    await s.close();
  });

  it('a .png dropped on merge (PDF-only, multi-file) is not added to the merge list', async () => {
    const s = await open('merge');
    await dropFiles(s.page, [
      pdf('a.pdf', await makePdf({ pages: 1 })),
      { name: 'photo.png', mimeType: 'image/png', bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]) },
      pdf('b.pdf', await makePdf({ pages: 1 })),
    ]);
    expect(await listedFiles(s.page)).toEqual(['a.pdf', 'b.pdf']);
    await s.close();
  });
});

describe('handleFiles: PDFs that cannot be opened (tools that need the page count before anything can be done)', () => {
  const cases: Array<[string, () => Promise<Uint8Array>]> = [
    ['corrupt', async () => CORRUPT],
    ['zero-byte', async () => new Uint8Array(0)],
    ['password-protected', makeEncryptedPdf],
  ];
  for (const tool of ['rotate', 'reorder', 'delete-pages']) {
    for (const [kind, make] of cases) {
      it(`${tool} + ${kind} PDF -> the user is told what is wrong`, async () => {
        const s = await open(tool);
        await s.upload([pdf(`${kind}.pdf`, await make())]);
        await s.page.waitForTimeout(2500);
        const state = {
          listed: await listedFiles(s.page),
          problem: await visibleProblemText(s),
          actionDisabled: await s.actionButton().isDisabled().catch(() => null),
        };
        expect(state.problem, JSON.stringify(state)).not.toBeNull();
        await s.close();
      });
    }
  }
});

describe('handleProcess: error reporting', () => {
  it('a failing run ends the spinner, shows an error and leaves the button usable (no endless "Processing...")', async () => {
    const s = await open('reverse-order');
    await s.upload([pdf('empty.pdf', new Uint8Array(0))]);
    await s.run();
    const r = await s.waitForResult(30_000);
    expect(r.status).toBe('error');
    expect(await s.actionButton().isDisabled()).toBe(false);
    expect((await s.actionButton().textContent())?.trim()).toBe('Reverse Order');
    await s.close();
  });

  for (const tool of ['reverse-order', 'remove-annotations', 'flatten']) {
    it(`${tool} + password-protected PDF -> a message for end users, not pdf-lib's developer text`, async () => {
      const s = await open(tool);
      await s.upload([pdf('locked.pdf', await makeEncryptedPdf())]);
      await s.run();
      const r = await s.waitForResult(30_000);
      expect(r.status).toBe('error');
      const message = (r as { message: string }).message;
      expect(message).not.toMatch(/PDFDocument\.load|ignoreEncryption/);
      expect(message).toMatch(/password|protected|encrypted/i);
      await s.close();
    });
  }

  it('reverse-order + corrupt PDF -> a readable message, not a raw JS exception ("Cannot read properties of undefined (reading \'Pages\')")', async () => {
    const s = await open('reverse-order');
    await s.upload([pdf('corrupt.pdf', CORRUPT)]);
    await s.run();
    const r = await s.waitForResult(30_000);
    expect(r.status).toBe('error');
    expect((r as { message: string }).message).not.toMatch(/Cannot read properties|undefined/);
    await s.close();
  });
});

// ───────────────────────────────────────── error banner lifetime ─────────────────────────────────────────

describe('error banner lifetime', () => {
  it('choosing another file clears the error that belonged to the previous file', async () => {
    const s = await open('reverse-order');
    await s.upload([pdf('empty.pdf', new Uint8Array(0))]);
    await s.run();
    expect((await s.waitForResult(30_000)).status).toBe('error');
    await s.upload([pdf('good.pdf', await makePdf({ pages: 2 }))]);
    await s.page.waitForTimeout(800);
    expect(await listedFiles(s.page)).toEqual(['good.pdf']);
    expect(await s.errorText()).toBeNull();
    await s.close();
  });

  it('removing the file clears its error', async () => {
    const s = await open('reverse-order');
    await s.upload([pdf('empty.pdf', new Uint8Array(0))]);
    await s.run();
    expect((await s.waitForResult(30_000)).status).toBe('error');
    await removeFile(s.page, 'empty.pdf');
    expect(await listedFiles(s.page)).toEqual([]);
    expect(await s.errorText()).toBeNull();
    await s.close();
  });

  it('the dismiss (x) button hides the banner', async () => {
    const s = await open('reverse-order');
    await s.upload([pdf('empty.pdf', new Uint8Array(0))]);
    await s.run();
    expect((await s.waitForResult(30_000)).status).toBe('error');
    await s.page.getByRole('button', { name: 'Dismiss error' }).click();
    expect(await s.errorText()).toBeNull();
    await s.close();
  });
});

// ─────────────────────────────── state leaking from one file into the next ───────────────────────────────

describe('replacing the uploaded file (drop zone stays active while a file is selected)', () => {
  it('delete-pages - the page selection made for the old file must not be applied to the new file', async () => {
    const s = await open('delete-pages');
    await s.upload([pdf('a.pdf', await makePdf({ pages: 5, label: (n) => `A${n}` }))]);
    await waitForGrid(s.page, 5);
    await pageGrid(s.page).nth(0).click(); // "delete page 1" of a.pdf

    await s.upload([pdf('b.pdf', await makePdf({ pages: 5, label: (n) => `B${n}` }))]);
    await s.page.waitForTimeout(1200);
    expect(await listedFiles(s.page)).toEqual(['b.pdf']);

    // Nothing was selected for b.pdf, so nothing may be deletable yet.
    const disabled = await s.actionButton().isDisabled();
    let deletedFromB: string[] | null = null;
    if (!disabled) {
      await s.run();
      if ((await s.waitForResult(30_000)).status === 'complete') {
        const out = (await s.download())[0];
        const left = await pageTexts(out.bytes);
        deletedFromB = ['B1', 'B2', 'B3', 'B4', 'B5'].filter((p) => !left.includes(p));
      }
    }
    expect({ actionDisabledForNewFile: disabled, deletedFromB }).toEqual({ actionDisabledForNewFile: true, deletedFromB: null });
    await s.close();
  });

  it('rotate - when the replacement cannot be read, the page cards of the PREVIOUS file must not stay on screen', async () => {
    const s = await open('rotate');
    await s.upload([pdf('good.pdf', await makePdf({ pages: 3 }))]);
    await expect.poll(() => s.page.locator('span:text-matches("^Page \\\\d+$")').count(), { timeout: 20_000 }).toBe(3);
    await s.upload([pdf('broken.pdf', CORRUPT)]);
    await s.page.waitForTimeout(2500);
    expect(await listedFiles(s.page)).toEqual(['broken.pdf']);
    const staleCards = await s.page.locator('span:text-matches("^Page \\\\d+$")').count();
    expect(staleCards).toBe(0);
    await s.close();
  });
});

describe('file <input> value is never cleared', () => {
  it('after removing the file, picking the SAME file again must work (Chrome fires no change event while input.value is unchanged)', async () => {
    const p = path.join(tmpDir, 'contract.pdf');
    fs.writeFileSync(p, await makePdf({ pages: 2 }));
    const s = await open('compress');
    await chooseLikeAUser(s, [p]);
    expect(await listedFiles(s.page)).toEqual(['contract.pdf']);
    await removeFile(s.page, 'contract.pdf');
    expect(await listedFiles(s.page)).toEqual([]);
    await chooseLikeAUser(s, [p]);
    expect(await listedFiles(s.page)).toEqual(['contract.pdf']);
    await s.close();
  });

  it('after "Start Over" the same file can be picked again (the input is re-mounted)', async () => {
    const p = path.join(tmpDir, 'again.pdf');
    fs.writeFileSync(p, await makePdf({ pages: 2 }));
    const s = await open('reverse-order');
    await chooseLikeAUser(s, [p]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    await s.page.getByRole('button', { name: 'Start Over' }).click();
    await chooseLikeAUser(s, [p]);
    expect(await listedFiles(s.page)).toEqual(['again.pdf']);
    await s.close();
  });
});

// ───────────────────────────────────────────── Start Over ─────────────────────────────────────────────

describe('handleReset ("Start Over")', () => {
  it('returns to the empty state and the next run uses only the new file (no stale bytes / file name)', async () => {
    const s = await open('reverse-order');
    await s.upload([pdf('first.pdf', await makePdf({ pages: 2, label: (n) => `F${n}` }))]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const one = await s.download();
    expect(one[0].filename).toBe('first_reversed.pdf');

    await s.page.getByRole('button', { name: 'Start Over' }).click();
    expect(await listedFiles(s.page)).toEqual([]);
    expect(await s.errorText()).toBeNull();
    expect(await s.page.locator('div[class*="border-success-500"] h3').count()).toBe(0);
    expect(await s.actionButton().count()).toBe(0);

    await s.upload([pdf('second.pdf', await makePdf({ pages: 3, label: (n) => `S${n}` }))]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const two = await s.download();
    expect(two.map((f) => f.filename)).toEqual(['second_reversed.pdf']);
    expect(await pageTexts(two[0].bytes)).toEqual(['S3', 'S2', 'S1']);
    expect((await loadPdf(two[0].bytes)).getPageCount()).toBe(3);
    await s.close();
  });

  it('rotate - "Start Over" forgets the rotations chosen for the previous file', async () => {
    const s = await open('rotate');
    await s.upload([pdf('one.pdf', await makePdf({ pages: 2 }))]);
    await expect.poll(() => s.page.locator('span:text-matches("^Page \\d+$")').count(), { timeout: 20_000 }).toBe(2);
    await s.page.getByRole('button', { name: 'Select All' }).click();
    await s.page.getByRole('button', { name: /90° Clockwise/ }).first().click();
    await expect.poll(() => s.actionButton().isDisabled()).toBe(false);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    await s.page.getByRole('button', { name: 'Start Over' }).click();

    await s.upload([pdf('two.pdf', await makePdf({ pages: 3 }))]);
    await expect.poll(() => s.page.locator('span:text-matches("^Page \\d+$")').count(), { timeout: 20_000 }).toBe(3);
    // nothing rotated for the new file -> the action button must be disabled again
    expect(await s.actionButton().isDisabled()).toBe(true);
    await s.close();
  });

  it('delete-pages - "Start Over" forgets the page selection of the previous file', async () => {
    const s = await open('delete-pages');
    await s.upload([pdf('one.pdf', await makePdf({ pages: 4 }))]);
    await waitForGrid(s.page, 4);
    await pageGrid(s.page).nth(1).click();
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    await s.page.getByRole('button', { name: 'Start Over' }).click();
    await s.upload([pdf('two.pdf', await makePdf({ pages: 3 }))]);
    await waitForGrid(s.page, 3);
    expect(await s.actionButton().isDisabled()).toBe(true);
    await s.close();
  });

  it('split-by-size - "Start Over" also resets the custom-size mode/value', async () => {
    const s = await open('split-by-size');
    await s.upload([pdf('doc.pdf', await makePdf({ pages: 4 }))]);
    const toggle = s.page.getByRole('button', { name: /^(Custom size|Using custom)$/i });
    await toggle.waitFor({ state: 'visible', timeout: 20_000 });
    await toggle.click();
    const number = s.page.locator('input[type="number"]').first();
    await number.fill('250');
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    await s.page.getByRole('button', { name: 'Start Over' }).click();

    await s.upload([pdf('other.pdf', await makePdf({ pages: 2 }))]);
    await toggle.waitFor({ state: 'visible', timeout: 20_000 });
    const after = {
      toggleLabel: ((await toggle.textContent()) ?? '').trim(),
      customInputs: await s.page.locator('input[type="number"]').count(),
    };
    expect(after).toEqual({ toggleLabel: 'Custom size', customInputs: 0 });
    await s.close();
  });
});

// ───────────────────────────────────── navigation between tools ─────────────────────────────────────

describe('switching tools', () => {
  it('client-side navigation to another tool starts from a clean ToolView (no files / result of the previous tool)', async () => {
    const s = await open('reverse-order');
    await s.upload([pdf('keepme.pdf', await makePdf({ pages: 2 }))]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    await s.page.getByRole('button', { name: /Search tools and articles/ }).click();
    await s.page.locator('div[role="dialog"] input').fill('rotate');
    await s.page.locator('div[role="dialog"] a[href="/en/tools/rotate"]').click();
    await s.page.waitForURL('**/en/tools/rotate');
    await s.page.locator('#tool-file-input-rotate').waitFor({ state: 'attached', timeout: 20_000 });
    expect(await s.page.locator('div[class*="border-success-500"] h3').count()).toBe(0);
    expect(await listedFiles(s.page)).toEqual([]);
    await s.close();
  });
});

// ───────────────────────────────────────────── i18n of the shell ─────────────────────────────────────────────

describe('localized shell (uk)', () => {
  it('the "Done" card and the Download button are fully Ukrainian', async () => {
    const s = await open('reverse-order', 'uk');
    await s.upload([pdf('doc.pdf', await makePdf({ pages: 2 }))]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const card = s.page.locator('div[class*="border-success-500"]').first();
    const sentence = ((await card.locator('p').first().textContent()) ?? '').replace(/\s+/g, ' ').trim();
    const button = ((await card.locator('button.btn-primary').first().textContent()) ?? '').replace(/\s+/g, ' ').trim();
    expect(sentence).toMatch(/^Ваш/); // sanity: the rest of the sentence IS translated
    expect({ sentence, button }).toEqual({
      sentence: expect.not.stringMatching(/reversed pdf/i),
      button: expect.not.stringMatching(/Reversed PDF/i),
    });
    await s.close();
  });

  it('validation errors raised by handleProcess are translated (e.g. sign without a signature)', async () => {
    const s = await open('sign', 'uk');
    await s.upload([pdf('contract.pdf', await makePdf({ pages: 1 }))]);
    await s.run();
    const r = await s.waitForResult(30_000);
    expect(r.status).toBe('error');
    expect((r as { message: string }).message).not.toMatch(/^Please (create|enter|select)/);
    await s.close();
  });
});
