/**
 * Adversarial-verifier browser probes for the convert-b group. All of these PASS today:
 * they document the present (defective) behaviour that the auditor's findings describe,
 * checked through the real UI.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser } from 'playwright-core';
import { launchBrowser, type ToolSession } from '../helpers/browser';
import { makePdf } from '../helpers/fixtures';
import { openTool, uploadFile, pdfUpload, convert, chromePrintedPdf, REPORT_HTML } from './convert-b.session';
import { docxPages, textLines } from '../unit/convert-b.fixtures';

let browser: Browser;
beforeAll(async () => { browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); });

const decode = (bytes: Uint8Array) => new TextDecoder('utf-8', { fatal: true }).decode(bytes);
const rangeInput = (s: ToolSession) => s.page.locator('input[type="text"]:visible').first();

describe('convert-b verifier (browser)', () => {
  it('chrome-printed report through pdf-to-text: title is LAST line of page 1 and the two bullets share a line', async () => {
    const s = await openTool(browser, 'pdf-to-text');
    const files = await convert(s, pdfUpload('report.pdf', await chromePrintedPdf(browser, REPORT_HTML)));
    const text = decode(files[0].bytes);
    console.log('--- pdf-to-text output ---\n' + text + '\n--- end ---');
    const page1 = textLines(text.split('\n\n')[0]);
    expect(page1[page1.length - 1]).toBe('Quarterly Report'); // reversed reading order
    expect(page1.some((l) => l.includes('First bullet') && l.includes('Second bullet'))).toBe(true); // merged lines
    await s.close();
  });

  it('chrome-printed CJK / mixed-font line through pdf-to-text: spaces are inserted inside words at every font switch', async () => {
    const pdf = await chromePrintedPdf(browser, '<p style="font-size:14pt">\u65e5\u672c\u8a9e\u306e\u30c6\u30ad\u30b9\u30c8</p><p>Un<b>believ</b>able H<sub>2</sub>O</p>');
    const s = await openTool(browser, 'pdf-to-text');
    const files = await convert(s, pdfUpload('cjk.pdf', pdf));
    const text = decode(files[0].bytes);
    console.log('--- cjk output ---\n' + text + '\n--- end ---');
    expect(text).not.toContain('Unbelievable'); // comes out as "Un believ able"
    expect(text).toMatch(/Un believ able/);
    await s.close();
  });

  it('stale page range consequence: range typed for file A is silently applied (clamped) to file B', async () => {
    const s = await openTool(browser, 'pdf-to-word');
    await uploadFile(s, pdfUpload('first.pdf', await makePdf({ pages: 6 })));
    await rangeInput(s).waitFor({ state: 'visible', timeout: 15_000 });
    await rangeInput(s).fill('4-6');
    await s.page.locator('button[title="Remove file"]').first().click({ force: true });
    await expect.poll(() => s.page.getByText('first.pdf', { exact: true }).count(), { timeout: 5_000 }).toBe(0);
    await uploadFile(s, pdfUpload('second.pdf', await makePdf({ pages: 2, label: (n) => `SECOND ${n}` })));
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    // pages 4-6 do not exist in second.pdf; the clamp turns that into "page 2 only"
    expect(await docxPages(files[0].bytes)).toEqual([['SECOND 2']]);
    await s.close();
  });

  it('pdf-to-word: a PDF whose File.type is not application/pdf gets NO page-range input (handleFiles gates on the MIME type)', async () => {
    const s = await openTool(browser, 'pdf-to-word');
    // Chrome derives File.type from the extension, so use a PDF without the .pdf extension
    await uploadFile(s, { name: 'scan-2024', mimeType: 'application/octet-stream', bytes: await makePdf({ pages: 3 }) });
    await s.page.waitForTimeout(2000);
    const type = await s.page.evaluate((id) => (document.getElementById(id) as HTMLInputElement).files?.[0]?.type, 'tool-file-input-pdf-to-word');
    expect(type).not.toBe('application/pdf');
    expect(await s.page.locator('input[type="text"]:visible').count()).toBe(0);
    // ...yet the conversion itself works, so the option is simply withheld
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    await s.close();
  });
});
