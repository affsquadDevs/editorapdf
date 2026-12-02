import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser } from 'playwright-core';
import { launchBrowser } from '../helpers/browser';
import { makePdf } from '../helpers/fixtures';
import { openTool, uploadFile, pdfUpload, convert, chromePrintedPdf, REPORT_HTML, REPORT_PHRASES } from './convert-b.session';
import { textLines, orderedOwnLineProblems, scannedPdf, encryptedPdf, unicodeTextPdf, CYRILLIC_LINES } from '../unit/convert-b.fixtures';

let browser: Browser;
beforeAll(async () => { browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); });

const decode = (bytes: Uint8Array) => new TextDecoder('utf-8', { fatal: true }).decode(bytes);

describe('pdf-to-text tool page', () => {
  it('happy path: upload -> Extract Text -> download <name>.txt with the text of every page, in page order', async () => {
    const s = await openTool(browser, 'pdf-to-text');
    const files = await convert(s, pdfUpload('My.Report v2.PDF', await makePdf({ pages: 3 })));
    expect(files).toHaveLength(1);
    expect(files[0].filename).toBe('My.Report v2.txt');
    expect(textLines(decode(files[0].bytes))).toEqual(['Page 1', 'Page 2', 'Page 3']);
    expect(s.pageErrors).toEqual([]);
    await s.close();
  });

  it('Cyrillic text arrives as valid UTF-8', async () => {
    const s = await openTool(browser, 'pdf-to-text');
    const files = await convert(s, pdfUpload('ukr.pdf', await unicodeTextPdf(CYRILLIC_LINES)));
    const text = decode(files[0].bytes);
    for (const l of CYRILLIC_LINES) expect(text).toContain(l);
    await s.close();
  });

  it('scanned PDF: a clear "no extractable text (scanned?)" error instead of "Done!" with an empty file', async () => {
    const s = await openTool(browser, 'pdf-to-text');
    await uploadFile(s, pdfUpload('scan.pdf', await scannedPdf()));
    await s.run();
    const res = await s.waitForResult(60_000);
    expect(res.status).toBe('error');
    if (res.status === 'error') expect(res.message).toMatch(/no extractable text.*scanned.*OCR/i);
    expect(s.pageErrors).toEqual([]);
    await s.close();
  });

  it('bad uploads end in a visible error (no endless spinner, no "Done!"): password-protected, zero-byte, not-a-PDF', async () => {
    const cases: Array<[string, Uint8Array, RegExp]> = [
      ['locked.pdf', encryptedPdf('secret'), /password/i],
      ['zero.pdf', new Uint8Array(0), /empty|zero/i],
      ['notes.pdf', new TextEncoder().encode('plain text pretending to be a pdf'), /invalid|pdf/i],
    ];
    for (const [name, bytes, expected] of cases) {
      const s = await openTool(browser, 'pdf-to-text');
      await uploadFile(s, pdfUpload(name, bytes));
      await s.run();
      const res = await s.waitForResult(60_000);
      expect(res.status, name).toBe('error');
      if (res.status === 'error') expect(res.message, name).toMatch(expected);
      // the action button is usable again
      await expect.poll(() => s.actionButton().isEnabled(), { timeout: 10_000 }).toBe(true);
      expect(s.pageErrors, name).toEqual([]);
      await s.close();
    }
  });

  it('Start Over then a different file: second download belongs to the second file (no stale result)', async () => {
    const s = await openTool(browser, 'pdf-to-text');
    const first = await convert(s, pdfUpload('first.pdf', await makePdf({ pages: 1, label: () => 'FIRST DOCUMENT' })));
    expect(decode(first[0].bytes)).toContain('FIRST DOCUMENT');
    await s.page.getByRole('button', { name: 'Start Over' }).click();
    const second = await convert(s, pdfUpload('second.pdf', await makePdf({ pages: 1, label: () => 'SECOND DOCUMENT' })));
    expect(second).toHaveLength(1);
    expect(second[0].filename).toBe('second.txt');
    const text = decode(second[0].bytes);
    expect(text).toContain('SECOND DOCUMENT');
    expect(text).not.toContain('FIRST DOCUMENT');
    await s.close();
  });

  it('a real-world PDF (printed by Chrome) comes out in reading order, one output line per PDF line', async () => {
    const s = await openTool(browser, 'pdf-to-text');
    const files = await convert(s, pdfUpload('report.pdf', await chromePrintedPdf(browser, REPORT_HTML)));
    const lines = textLines(decode(files[0].bytes));
    expect(orderedOwnLineProblems(lines, REPORT_PHRASES), `output was:\n${lines.join('\n')}`).toEqual([]);
    await s.close();
  });

  it('step 2 promises "Choose pages to extract from" and the page offers a page-range input', async () => {
    const s = await openTool(browser, 'pdf-to-text');
    await expect(s.page.getByText(/pages to extract/i).first().isVisible()).resolves.toBe(true); // the promise
    await uploadFile(s, pdfUpload('three.pdf', await makePdf({ pages: 3 })));
    await s.page.waitForTimeout(1500); // give async page counting time to finish
    const inputs = await s.page.locator('input[type="text"]:visible').count();
    expect(inputs, 'visible text inputs after upload (page range expected)').toBeGreaterThan(0);
    await s.close();
  });
});
