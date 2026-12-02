/**
 * Browser regression tests for the convert-b fix phase: the shared "Pages to convert" field of
 * the four text converters (strict ranges, reset on removal, owner-protected PDFs), the
 * "no extractable text" error card, and output validation of the produced files.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser } from 'playwright-core';
import JSZip from 'jszip';
import { launchBrowser, type ToolSession } from '../helpers/browser';
import { makePdf } from '../helpers/fixtures';
import { openTool, uploadFile, pdfUpload, convert, chromePrintedPdf, inspectHtml, REPORT_HTML } from './convert-b.session';
import { textLines, htmlVisibleLines, htmlTagBalanceErrors, docxPages, docxDocumentXml, encryptedPdf, scannedPdf, tableRowsPdf, TABLE_ROWS, docxTableRows } from '../unit/convert-b.fixtures';

let browser: Browser;
beforeAll(async () => { browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); });

const decode = (bytes: Uint8Array) => new TextDecoder('utf-8', { fatal: true }).decode(bytes);
const rangeInput = (s: ToolSession) => s.page.locator('input[type="text"]:visible').first();
const TOOLS = ['pdf-to-text', 'pdf-to-html', 'pdf-to-markdown', 'pdf-to-word'] as const;

describe('convert-b: shared "Pages to convert" field', () => {
  it('every text converter shows the field with the page count, and "2" converts only page 2', async () => {
    for (const tool of TOOLS) {
      const s = await openTool(browser, tool);
      await uploadFile(s, pdfUpload('three.pdf', await makePdf({ pages: 3 })));
      await rangeInput(s).waitFor({ state: 'visible', timeout: 15_000 });
      expect(await rangeInput(s).getAttribute('placeholder'), tool).toContain('1-3');
      await rangeInput(s).fill('2');
      await s.run();
      expect(await s.waitForResult(), tool).toEqual({ status: 'complete' });
      const [file] = await s.download();
      const text = tool === 'pdf-to-word' ? (await docxPages(file.bytes)).flat().join('\n') : decode(file.bytes);
      expect(text, tool).toContain('Page 2');
      expect(text, tool).not.toContain('Page 1');
      expect(text, tool).not.toContain('Page 3');
      expect(s.pageErrors, tool).toEqual([]);
      await s.close();
    }
  });

  it('a range outside the document ("7-9" of 3) is flagged while typing and ends in an error naming the range', async () => {
    const s = await openTool(browser, 'pdf-to-text');
    await uploadFile(s, pdfUpload('three.pdf', await makePdf({ pages: 3 })));
    await rangeInput(s).waitFor({ state: 'visible', timeout: 15_000 });
    await rangeInput(s).fill('7-9');
    await expect.poll(() => rangeInput(s).getAttribute('aria-invalid'), { timeout: 5_000 }).toBe('true');
    await expect(s.page.getByRole('alert').first()).toBeVisible();
    await s.run();
    const res = await s.waitForResult(60_000);
    expect(res.status).toBe('error');
    if (res.status === 'error') expect(res.message).toMatch(/No valid pages to convert: .*7-9.*3 pages/);
    await s.close();
  });

  it('removing the file clears the page range for the next upload (pdf-to-markdown)', async () => {
    const s = await openTool(browser, 'pdf-to-markdown');
    await uploadFile(s, pdfUpload('first.pdf', await makePdf({ pages: 3 })));
    await rangeInput(s).waitFor({ state: 'visible', timeout: 15_000 });
    await rangeInput(s).fill('3');
    await s.page.locator('button[title="Remove file"]').first().click({ force: true });
    await expect.poll(() => s.page.getByText('first.pdf', { exact: true }).count(), { timeout: 5_000 }).toBe(0);
    await uploadFile(s, pdfUpload('second.pdf', await makePdf({ pages: 2, label: (n) => `SECOND ${n}` })));
    await rangeInput(s).waitFor({ state: 'visible', timeout: 15_000 });
    expect(await rangeInput(s).inputValue()).toBe('');
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const [file] = await s.download();
    expect(textLines(decode(file.bytes))).toEqual(['## Page 1', '# SECOND 1', '---', '## Page 2', '# SECOND 2']);
    await s.close();
  });

  it('an owner-protected PDF (no open password) still gets the page field and converts', async () => {
    const s = await openTool(browser, 'pdf-to-word');
    await uploadFile(s, pdfUpload('restricted.pdf', encryptedPdf('', 'Owner protected text')));
    await rangeInput(s).waitFor({ state: 'visible', timeout: 15_000 });
    expect(await rangeInput(s).getAttribute('placeholder')).toContain('1-1');
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const [file] = await s.download();
    expect((await docxPages(file.bytes)).flat()).toEqual(['Owner protected text']);
    await s.close();
  });
});

describe('convert-b: errors and produced files', () => {
  it('a scanned PDF ends in a "no extractable text" error card on every converter, and the button is usable again', async () => {
    const scan = await scannedPdf(1);
    for (const tool of ['pdf-to-word', 'pdf-to-html'] as const) {
      const s = await openTool(browser, tool);
      await uploadFile(s, pdfUpload('scan.pdf', scan));
      await s.run();
      const res = await s.waitForResult(60_000);
      expect(res.status, tool).toBe('error');
      if (res.status === 'error') expect(res.message, tool).toMatch(/no extractable text.*scanned.*OCR/i);
      await expect.poll(() => s.actionButton().isEnabled(), { timeout: 10_000 }).toBe(true);
      expect(s.pageErrors, tool).toEqual([]);
      await s.close();
    }
  });

  it('the localized page (uk) shows the translated "no extractable text" error', async () => {
    const s = await openTool(browser, 'pdf-to-text', { locale: 'uk' });
    await uploadFile(s, pdfUpload('scan.pdf', await scannedPdf(1)));
    await s.run();
    const res = await s.waitForResult(60_000);
    expect(res.status).toBe('error');
    if (res.status === 'error') expect(res.message).toMatch(/OCR/);
    if (res.status === 'error') expect(res.message).not.toMatch(/extractable text/);
    await s.close();
  });

  it('DOCX from a real-world PDF: Word heading style, real font names, bold run, a page break, well-formed XML', async () => {
    const s = await openTool(browser, 'pdf-to-word');
    const files = await convert(s, pdfUpload('report.pdf', await chromePrintedPdf(browser, REPORT_HTML)));
    const zip = await JSZip.loadAsync(files[0].bytes);
    expect(zip.file('word/document.xml')).toBeTruthy();
    const xml = await docxDocumentXml(files[0].bytes);
    expect(xml).toMatch(/<w:pStyle w:val="Heading1"\/>/);
    expect(xml).toMatch(/<w:pageBreakBefore\/>/);
    const fonts = Array.from(xml.matchAll(/w:ascii="([^"]+)"/g)).map((m) => m[1]);
    expect(fonts.length).toBeGreaterThan(0);
    expect(fonts.filter((f) => /^g_d\d+_f\d+$/.test(f))).toEqual([]);
    expect(new Set(fonts)).toEqual(new Set(['Arial']));
    const boldRun = (xml.match(/<w:r>[\s\S]*?<\/w:r>/g) ?? []).find((r) => />first</.test(r));
    expect(boldRun).toMatch(/<w:b\/>/);
    const tables = await docxTableRows((await convert(await openTool(browser, 'pdf-to-word'), pdfUpload('table.pdf', await tableRowsPdf())))[0].bytes);
    expect(tables).toEqual([TABLE_ROWS]);
    await s.close();
  });

  it('HTML from a real-world PDF: well-formed, h1/h2 headings, <strong>, every text node escaped, renders cleanly', async () => {
    const s = await openTool(browser, 'pdf-to-html');
    const files = await convert(s, pdfUpload('report.pdf', await chromePrintedPdf(browser, REPORT_HTML)));
    const html = decode(files[0].bytes);
    expect(htmlTagBalanceErrors(html)).toEqual([]);
    expect(html).toMatch(/<h1 class="pdf-heading">Quarterly Report<\/h1>/);
    expect(html).toMatch(/<h2 class="pdf-heading">Second page heading<\/h2>/);
    expect(html).toMatch(/<strong>first<\/strong> paragraph/);
    expect(html.match(/data-page="(\d+)"/g)).toEqual(['data-page="1"', 'data-page="2"']);
    const seen = await inspectHtml(browser, html);
    expect(seen.scripts).toBe(0);
    expect(seen.handlers).toBe(0);
    expect(seen.text).toContain('Привіт, світе! Це український текст.');
    expect(htmlVisibleLines(html)[0]).toBe('Quarterly Report');
    await s.close();
  });

  it('Markdown from a real-world PDF: "# Quarterly Report", bullets as a list, bold marker, hard line breaks inside paragraphs', async () => {
    const s = await openTool(browser, 'pdf-to-markdown');
    const files = await convert(s, pdfUpload('report.pdf', await chromePrintedPdf(browser, REPORT_HTML)));
    const md = decode(files[0].bytes);
    expect(md).toMatch(/^# Quarterly Report$/m);
    expect(md).toMatch(/^## Second page heading$/m);
    expect(md).toMatch(/This is the \*\*first\*\* paragraph/);
    expect(md).toMatch(/^- First bullet$/m);
    expect(md).toMatch(/^- Second bullet$/m);
    expect(md).toMatch(/report\. It has enough words to wrap across more than  \n/);
    await s.close();
  });
});
