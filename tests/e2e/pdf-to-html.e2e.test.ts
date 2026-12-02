import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser } from 'playwright-core';
import { launchBrowser } from '../helpers/browser';
import { makePdf } from '../helpers/fixtures';
import { openTool, uploadFile, pdfUpload, convert, chromePrintedPdf, inspectHtml, REPORT_HTML, REPORT_PHRASES } from './convert-b.session';
import {
  htmlVisibleLines,
  htmlTagBalanceErrors,
  orderedOwnLineProblems,
  specialCharsPdf,
  SPECIAL_LINES,
  unicodeTextPdf,
  CYRILLIC_LINES,
  encryptedPdf,
} from '../unit/convert-b.fixtures';

let browser: Browser;
beforeAll(async () => { browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); });

const decode = (bytes: Uint8Array) => new TextDecoder('utf-8', { fatal: true }).decode(bytes);

describe('pdf-to-html tool page', () => {
  it('happy path: upload -> Convert to HTML -> download <name>.html, a balanced document that a browser renders page by page', async () => {
    const s = await openTool(browser, 'pdf-to-html');
    const files = await convert(s, pdfUpload('Annual Report.pdf', await makePdf({ pages: 3 })));
    expect(files).toHaveLength(1);
    expect(files[0].filename).toBe('Annual Report.html');
    const html = decode(files[0].bytes);
    expect(html.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(htmlTagBalanceErrors(html)).toEqual([]);
    const seen = await inspectHtml(browser, html);
    expect(seen.text.split('\n').map((l) => l.trim()).filter(Boolean)).toEqual(['Page 1', 'Page 2', 'Page 3']);
    expect(s.pageErrors).toEqual([]);
    await s.close();
  });

  it('SECURITY: markup inside the PDF text is inert in the produced file (no script/img elements, no dialogs) and shown literally', async () => {
    const s = await openTool(browser, 'pdf-to-html');
    const files = await convert(s, pdfUpload('xss.pdf', await specialCharsPdf()));
    const html = decode(files[0].bytes);
    const seen = await inspectHtml(browser, html);
    expect(seen.dialogs).toEqual([]);
    expect(seen.scripts).toBe(0);
    expect(seen.imgs).toBe(0);
    expect(seen.handlers).toBe(0);
    for (const l of SPECIAL_LINES) expect(seen.text).toContain(l);
    await s.close();
  });

  it('Cyrillic text survives (UTF-8 + meta charset)', async () => {
    const s = await openTool(browser, 'pdf-to-html');
    const files = await convert(s, pdfUpload('ukr.pdf', await unicodeTextPdf(CYRILLIC_LINES)));
    const html = decode(files[0].bytes);
    expect(html).toMatch(/<meta charset="UTF-8">/i);
    const seen = await inspectHtml(browser, html);
    for (const l of CYRILLIC_LINES) expect(seen.text).toContain(l);
    await s.close();
  });

  it('password-protected and corrupt PDFs end in a visible error', async () => {
    for (const [name, bytes] of [['locked.pdf', encryptedPdf('secret')], ['broken.pdf', new TextEncoder().encode('%PDF-1.4 broken')]] as const) {
      const s = await openTool(browser, 'pdf-to-html');
      await uploadFile(s, pdfUpload(name, bytes));
      await s.run();
      const res = await s.waitForResult(60_000);
      expect(res.status, name).toBe('error');
      expect(s.pageErrors, name).toEqual([]);
      await s.close();
    }
  });

  it('a real-world PDF (printed by Chrome) comes out in reading order, one block per PDF line', async () => {
    const s = await openTool(browser, 'pdf-to-html');
    const files = await convert(s, pdfUpload('report.pdf', await chromePrintedPdf(browser, REPORT_HTML)));
    const lines = htmlVisibleLines(decode(files[0].bytes));
    expect(orderedOwnLineProblems(lines, REPORT_PHRASES), `output was:\n${lines.join('\n')}`).toEqual([]);
    await s.close();
  });

  it('a real-world PDF: the bold word is marked up as <strong>first</strong>', async () => {
    const s = await openTool(browser, 'pdf-to-html');
    const files = await convert(s, pdfUpload('report.pdf', await chromePrintedPdf(browser, REPORT_HTML)));
    expect(decode(files[0].bytes)).toMatch(/<(strong|b)>\s*first\s*<\/\1>/);
    await s.close();
  });
});
