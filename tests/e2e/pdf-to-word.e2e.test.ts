import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser } from 'playwright-core';
import JSZip from 'jszip';
import { launchBrowser, type ToolSession } from '../helpers/browser';
import { makePdf } from '../helpers/fixtures';
import { openTool, uploadFile, pdfUpload, convert, chromePrintedPdf, REPORT_HTML, REPORT_PHRASES } from './convert-b.session';
import { docxPages, docxParagraphs, docxTableRows, orderedOwnLineProblems, encryptedPdf, unicodeTextPdf, CYRILLIC_LINES, tableRowsPdf, TABLE_ROWS } from '../unit/convert-b.fixtures';

let browser: Browser;
beforeAll(async () => { browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); });

const rangeInput = (s: ToolSession) => s.page.locator('input[type="text"]:visible').first();

describe('pdf-to-word tool page', () => {
  it('happy path: upload -> Convert to Word -> download <name>.docx that unzips, one Word page per PDF page', async () => {
    const s = await openTool(browser, 'pdf-to-word');
    const files = await convert(s, pdfUpload('Contract Draft.pdf', await makePdf({ pages: 3 })));
    expect(files).toHaveLength(1);
    expect(files[0].filename).toBe('Contract Draft.docx');
    const zip = await JSZip.loadAsync(files[0].bytes);
    expect(zip.file('[Content_Types].xml')).toBeTruthy();
    expect(zip.file('word/document.xml')).toBeTruthy();
    expect(await docxPages(files[0].bytes)).toEqual([['Page 1'], ['Page 2'], ['Page 3']]);
    expect(s.pageErrors).toEqual([]);
    await s.close();
  });

  it('page range option: shows the page count, "2" converts only page 2', async () => {
    const s = await openTool(browser, 'pdf-to-word');
    await uploadFile(s, pdfUpload('three.pdf', await makePdf({ pages: 3 })));
    await rangeInput(s).waitFor({ state: 'visible', timeout: 15_000 });
    expect(await rangeInput(s).getAttribute('placeholder')).toContain('1-3');
    await rangeInput(s).fill('2');
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(await docxPages(files[0].bytes)).toEqual([['Page 2']]);
    await s.close();
  });

  it('page range "0" / garbage gives a visible error instead of a document', async () => {
    const s = await openTool(browser, 'pdf-to-word');
    await uploadFile(s, pdfUpload('three.pdf', await makePdf({ pages: 3 })));
    await rangeInput(s).waitFor({ state: 'visible', timeout: 15_000 });
    await rangeInput(s).fill('abc');
    await s.run();
    const res = await s.waitForResult(60_000);
    // The historical wording is kept as the prefix; the parser's explanation follows it.
    expect(res.status).toBe('error');
    if (res.status === 'error') expect(res.message).toMatch(/^No valid pages to convert: .*"abc"/);
    await s.close();
  });

  it('Cyrillic text survives into document.xml', async () => {
    const s = await openTool(browser, 'pdf-to-word');
    const files = await convert(s, pdfUpload('ukr.pdf', await unicodeTextPdf(CYRILLIC_LINES)));
    const paras = (await docxParagraphs(files[0].bytes)).map((p) => p.text);
    for (const l of CYRILLIC_LINES) expect(paras).toContain(l);
    await s.close();
  });

  it('password-protected PDF ends in a visible error mentioning the password', async () => {
    const s = await openTool(browser, 'pdf-to-word');
    await uploadFile(s, pdfUpload('locked.pdf', encryptedPdf('secret')));
    await s.run();
    const res = await s.waitForResult(60_000);
    expect(res.status).toBe('error');
    if (res.status === 'error') expect(res.message).toMatch(/password/i);
    expect(s.pageErrors).toEqual([]);
    await s.close();
  });

  it('Start Over clears the page range and the previous result', async () => {
    const s = await openTool(browser, 'pdf-to-word');
    await uploadFile(s, pdfUpload('first.pdf', await makePdf({ pages: 3, label: (n) => `FIRST ${n}` })));
    await rangeInput(s).waitFor({ state: 'visible', timeout: 15_000 });
    await rangeInput(s).fill('3');
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    await s.page.getByRole('button', { name: 'Start Over' }).click();
    await uploadFile(s, pdfUpload('second.pdf', await makePdf({ pages: 2, label: (n) => `SECOND ${n}` })));
    await rangeInput(s).waitFor({ state: 'visible', timeout: 15_000 });
    expect(await rangeInput(s).inputValue()).toBe('');
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(files[0].filename).toBe('second.docx');
    expect(await docxPages(files[0].bytes)).toEqual([['SECOND 1'], ['SECOND 2']]);
    await s.close();
  });

  it('a real-world PDF (printed by Chrome): paragraphs in reading order, one per PDF line, page 2 after a page break', async () => {
    const s = await openTool(browser, 'pdf-to-word');
    const files = await convert(s, pdfUpload('report.pdf', await chromePrintedPdf(browser, REPORT_HTML)));
    const pages = await docxPages(files[0].bytes);
    const lines = pages.flat();
    expect(orderedOwnLineProblems(lines, REPORT_PHRASES), `paragraphs were:\n${lines.join('\n')}`).toEqual([]);
    expect(pages).toHaveLength(2);
    expect(pages[1]).toEqual(['Second page heading', 'Second page body.']);
    await s.close();
  });

  it('a real-world PDF: words next to a bold word keep their spaces ("This is the first paragraph")', async () => {
    const s = await openTool(browser, 'pdf-to-word');
    const files = await convert(s, pdfUpload('report.pdf', await chromePrintedPdf(browser, REPORT_HTML)));
    const all = (await docxPages(files[0].bytes)).flat().join('\n');
    expect(all).toContain('This is the first paragraph of the report.');
    await s.close();
  });

  it('a table in the PDF becomes a real Word table with one cell per column', async () => {
    const s = await openTool(browser, 'pdf-to-word');
    const files = await convert(s, pdfUpload('table.pdf', await tableRowsPdf()));
    const tables = await docxTableRows(files[0].bytes);
    expect(tables).toEqual([TABLE_ROWS]);
    await s.close();
  });

  it('page range "7-9" on a 3-page PDF reports an invalid range instead of silently converting page 3', async () => {
    const s = await openTool(browser, 'pdf-to-word');
    await uploadFile(s, pdfUpload('three.pdf', await makePdf({ pages: 3 })));
    await rangeInput(s).waitFor({ state: 'visible', timeout: 15_000 });
    await rangeInput(s).fill('7-9');
    await s.run();
    const res = await s.waitForResult(60_000);
    expect(res.status, 'pages 7-9 do not exist in a 3-page PDF').toBe('error');
    await s.close();
  });

  it('removing the file clears the page range so it is not applied to the next file', async () => {
    const s = await openTool(browser, 'pdf-to-word');
    await uploadFile(s, pdfUpload('first.pdf', await makePdf({ pages: 3 })));
    await rangeInput(s).waitFor({ state: 'visible', timeout: 15_000 });
    await rangeInput(s).fill('3');
    // remove the file with the (hover-only) X button
    await s.page.locator('button[title="Remove file"]').first().click({ force: true });
    await expect.poll(() => s.page.getByText('first.pdf', { exact: true }).count(), { timeout: 5_000 }).toBe(0);
    await uploadFile(s, pdfUpload('second.pdf', await makePdf({ pages: 2, label: (n) => `SECOND ${n}` })));
    await rangeInput(s).waitFor({ state: 'visible', timeout: 15_000 });
    expect(await rangeInput(s).inputValue(), 'page range after remove + new upload').toBe('');
    await s.close();
  });
});
