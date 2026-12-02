import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser } from 'playwright-core';
import { marked } from 'marked';
import { launchBrowser } from '../helpers/browser';
import { makePdf } from '../helpers/fixtures';
import { openTool, uploadFile, pdfUpload, convert, chromePrintedPdf, inspectHtml, REPORT_HTML, REPORT_PHRASES } from './convert-b.session';
import {
  textLines,
  orderedOwnLineProblems,
  specialCharsPdf,
  SPECIAL_LINES,
  unicodeTextPdf,
  CYRILLIC_LINES,
  scannedPdf,
  encryptedPdf,
} from '../unit/convert-b.fixtures';

let browser: Browser;
beforeAll(async () => { browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); });

const decode = (bytes: Uint8Array) => new TextDecoder('utf-8', { fatal: true }).decode(bytes);
const renderDoc = (md: string) => `<!doctype html><html><head><meta charset="utf-8"></head><body>${marked.parse(md, { async: false })}</body></html>`;

describe('pdf-to-markdown tool page', () => {
  it('happy path: upload -> Convert to Markdown -> download <name>.md with a heading per title and page markers', async () => {
    const s = await openTool(browser, 'pdf-to-markdown');
    const files = await convert(s, pdfUpload('Release Notes.pdf', await makePdf({ pages: 2 })));
    expect(files).toHaveLength(1);
    expect(files[0].filename).toBe('Release Notes.md');
    const md = decode(files[0].bytes);
    expect(textLines(md)).toEqual(['## Page 1', '# Page 1', '---', '## Page 2', '# Page 2']);
    expect(s.pageErrors).toEqual([]);
    await s.close();
  });

  it('Cyrillic text survives as UTF-8', async () => {
    const s = await openTool(browser, 'pdf-to-markdown');
    const files = await convert(s, pdfUpload('ukr.pdf', await unicodeTextPdf(CYRILLIC_LINES)));
    const md = decode(files[0].bytes);
    for (const l of CYRILLIC_LINES) expect(md).toContain(l);
    await s.close();
  });

  it('scanned PDF: a clear "no extractable text (scanned?)" error instead of "Done!" with an empty file', async () => {
    const s = await openTool(browser, 'pdf-to-markdown');
    await uploadFile(s, pdfUpload('scan.pdf', await scannedPdf(1)));
    await s.run();
    const res = await s.waitForResult(60_000);
    expect(res.status).toBe('error');
    if (res.status === 'error') expect(res.message).toMatch(/no extractable text.*scanned.*OCR/i);
    expect(s.pageErrors).toEqual([]);
    await s.close();
  });

  it('password-protected PDF ends in a visible error', async () => {
    const s = await openTool(browser, 'pdf-to-markdown');
    await uploadFile(s, pdfUpload('locked.pdf', encryptedPdf('secret')));
    await s.run();
    const res = await s.waitForResult(60_000);
    expect(res.status).toBe('error');
    expect(s.pageErrors).toEqual([]);
    await s.close();
  });

  it('a real-world PDF (printed by Chrome) comes out in reading order, one markdown line per PDF line', async () => {
    const s = await openTool(browser, 'pdf-to-markdown');
    const files = await convert(s, pdfUpload('report.pdf', await chromePrintedPdf(browser, REPORT_HTML)));
    const lines = textLines(decode(files[0].bytes));
    expect(orderedOwnLineProblems(lines, REPORT_PHRASES), `output was:\n${lines.join('\n')}`).toEqual([]);
    await s.close();
  });

  it('SECURITY text from the PDF is escaped: rendering the .md never runs <script>/<img onerror> taken from the document text', async () => {
    const s = await openTool(browser, 'pdf-to-markdown');
    const files = await convert(s, pdfUpload('xss.pdf', await specialCharsPdf()));
    const md = decode(files[0].bytes);
    const seen = await inspectHtml(browser, renderDoc(md));
    expect(seen.dialogs, 'alert() dialogs fired while viewing the rendered markdown').toEqual([]);
    expect(seen.scripts).toBe(0);
    expect(seen.imgs).toBe(0);
    await s.close();
  });

  it('markdown-special characters in body text are escaped: the rendered text equals the PDF text', async () => {
    const s = await openTool(browser, 'pdf-to-markdown');
    const files = await convert(s, pdfUpload('special.pdf', await specialCharsPdf()));
    const seen = await inspectHtml(browser, renderDoc(decode(files[0].bytes)));
    for (const l of SPECIAL_LINES) expect(seen.text, `rendered text:\n${seen.text}`).toContain(l);
    await s.close();
  });
});
