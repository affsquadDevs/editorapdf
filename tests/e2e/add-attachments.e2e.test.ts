import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser } from 'playwright-core';
import { launchBrowser, ToolSession } from '../helpers/browser';
import { makePdf, makePng, pageTexts } from '../helpers/fixtures';

let browser: Browser;
beforeAll(async () => { browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); });

/* ------------------------------------------------------------------ helpers */

async function readAttachments(bytes: Uint8Array): Promise<Record<string, Uint8Array>> {
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.js');
  const lib = pdfjs.getDocument ? pdfjs : pdfjs.default;
  const doc = await lib.getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
  const raw = (await doc.getAttachments()) ?? {};
  const out: Record<string, Uint8Array> = {};
  for (const key of Object.keys(raw)) out[raw[key].filename ?? key] = new Uint8Array(raw[key].content);
  await doc.destroy();
  return out;
}

const text = (s: string) => new TextEncoder().encode(s);

/**
 * The tool needs a SECOND file input (the files to embed) next to the main PDF drop zone.
 * Contract for the fix: any <input type="file"> other than #tool-file-input-add-attachments,
 * accepting multiple files of any type.
 */
const attachmentInput = (s: ToolSession) =>
  s.page.locator('input[type="file"]:not(#tool-file-input-add-attachments)').first();

/* -------------------------------------------------------------------- tests */

describe('add-attachments tool page', () => {
  it('BUG (critical): the page offers a way to pick the files to embed (step 2 "Add files to embed")', async () => {
    const s = await ToolSession.open(browser, 'add-attachments');
    await s.upload([{ name: 'report.pdf', mimeType: 'application/pdf', bytes: await makePdf({ pages: 2 }) }]);
    await s.actionButton().waitFor({ state: 'visible', timeout: 15_000 });
    expect(await s.page.locator('input[type="file"]:not(#tool-file-input-add-attachments)').count()).toBeGreaterThan(0);
    await s.close();
  });

  it('BUG (critical): happy path – PDF + 3 attachments -> downloaded PDF really contains the files', async () => {
    const png = await makePng(40, 30);
    const csv = text('id,name\n1,Alice\n2,Bob\n');
    const s = await ToolSession.open(browser, 'add-attachments');
    await s.upload([{ name: 'report.pdf', mimeType: 'application/pdf', bytes: await makePdf({ pages: 2 }) }]);
    await s.actionButton().waitFor({ state: 'visible', timeout: 15_000 });

    const extra = attachmentInput(s);
    expect(await extra.count(), 'no input for the files to embed exists on the page').toBe(1);
    await extra.setInputFiles([
      { name: 'data.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) },
      { name: 'chart.png', mimeType: 'image/png', buffer: Buffer.from(png) },
      { name: 'Нотатки.txt', mimeType: 'text/plain', buffer: Buffer.from(text('привіт')) },
    ]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(files).toHaveLength(1);
    expect(files[0].filename).toBe('report_attached.pdf');
    const att = await readAttachments(files[0].bytes);
    expect(Object.keys(att).sort()).toEqual(['chart.png', 'data.csv', 'Нотатки.txt'].sort());
    expect(Buffer.from(att['data.csv']).equals(Buffer.from(csv))).toBe(true);
    expect(Buffer.from(att['chart.png']).equals(Buffer.from(png))).toBe(true);
    expect(await pageTexts(files[0].bytes)).toEqual(['Page 1', 'Page 2']);
    expect(s.pageErrors).toEqual([]);
    await s.close();
  });

  it('with only the PDF uploaded (no files to embed) the tool never reports success: the button is disabled or a clear error is shown', async () => {
    const s = await ToolSession.open(browser, 'add-attachments');
    await s.upload([{ name: 'report.pdf', mimeType: 'application/pdf', bytes: await makePdf({ pages: 1 }) }]);
    const btn = s.actionButton();
    await btn.waitFor({ state: 'visible', timeout: 15_000 });
    // Fix-agnostic: a fix may disable "Embed Files" until at least one attachment is picked (then there is nothing to click),
    // or keep it enabled and answer with an error. What must never happen is a green "Done!" card.
    if (await btn.isDisabled()) {
      expect(await s.page.locator('div[class*="border-success-500"] h3').count()).toBe(0);
    } else {
      await btn.click();
      const r = await s.waitForResult(20_000);
      expect(r.status).toBe('error');
      if (r.status === 'error') expect(r.message).toMatch(/attach|file/i);
    }
    await s.close();
  });
});
