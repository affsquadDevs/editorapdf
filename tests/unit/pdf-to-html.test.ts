import { describe, it, expect } from 'vitest';
import { pdfToHtml } from '@/app/lib/pdf/pdfToHtml';
import { makePdf, toFile } from '../helpers/fixtures';
import {
  bodyTextPdf,
  bodyTextExpected,
  tableRowsPdf,
  TABLE_ROWS,
  inlineBoldPdf,
  splitWordPdf,
  rotatedUprightPdf,
  ROTATED_LINES,
  twoColumnPdf,
  scannedPdf,
  blankMiddlePdf,
  specialCharsPdf,
  SPECIAL_LINES,
  largePrintPdf,
  LARGE_PRINT_BODY,
  unicodeTextPdf,
  CYRILLIC_LINES,
  encryptedPdf,
  htmlVisibleLines,
  htmlTagBalanceErrors,
} from './convert-b.fixtures';

const file = (bytes: Uint8Array, name = 'in.pdf') => toFile(bytes, name);
const headings = (html: string) =>
  Array.from(html.matchAll(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/g)).map((m) => m[2].replace(/<[^>]+>/g, '').trim());

describe('pdfToHtml - working behaviour', () => {
  it('produces a complete, balanced HTML5 document with a UTF-8 charset', async () => {
    const html = await pdfToHtml(file(await makePdf({ pages: 2 })));
    expect(html.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(html).toMatch(/<meta charset="UTF-8">/i);
    expect(html).toMatch(/<title>[^<]+<\/title>/);
    expect(htmlTagBalanceErrors(html)).toEqual([]);
  });

  it('one container per PDF page, in page order', async () => {
    const html = await pdfToHtml(file(await makePdf({ pages: 3 })));
    const pages = Array.from(html.matchAll(/data-page="(\d+)"/g)).map((m) => Number(m[1]));
    expect(pages).toEqual([1, 2, 3]);
    expect(htmlVisibleLines(html)).toEqual(['Page 1', 'Page 2', 'Page 3']);
  });

  it('SECURITY: <, >, &, quotes coming from the PDF text are escaped - no live markup from document text', async () => {
    const html = await pdfToHtml(file(await specialCharsPdf()));
    const body = html.slice(html.indexOf('<body'));
    expect(body).not.toMatch(/<script/i);
    expect(body).not.toMatch(/<img/i);
    expect(body).not.toMatch(/<[^>]*onerror/i); // no tag carries an event handler
    expect(body).toContain('&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;double&quot;');
    expect(htmlTagBalanceErrors(html)).toEqual([]);
    // and the text itself is intact once entities are decoded
    const lines = htmlVisibleLines(html);
    for (const l of SPECIAL_LINES) expect(lines).toContain(l);
  });

  it('cells of a table row stay on one line separated by whitespace', async () => {
    const lines = htmlVisibleLines(await pdfToHtml(file(await tableRowsPdf())));
    for (const row of TABLE_ROWS) expect(lines).toContain(row.join(' '));
  });

  it('page range "2" and "1,3"; "0"/"abc" are rejected', async () => {
    const f = file(await makePdf({ pages: 3 }));
    expect(htmlVisibleLines(await pdfToHtml(f, { pageRange: '2' }))).toEqual(['Page 2']);
    expect(htmlVisibleLines(await pdfToHtml(f, { pageRange: '1,3' }))).toEqual(['Page 1', 'Page 3']);
    await expect(pdfToHtml(f, { pageRange: '0' })).rejects.toThrow(/no valid pages/i);
    await expect(pdfToHtml(f, { pageRange: 'abc' })).rejects.toThrow(/no valid pages/i);
  });

  it('24pt title becomes a heading, 11pt body text does not', async () => {
    const html = await pdfToHtml(file(await bodyTextPdf(1)));
    expect(headings(html)).toEqual(['Title of page 1']);
  });

  it('Cyrillic text survives', async () => {
    const lines = htmlVisibleLines(await pdfToHtml(file(await unicodeTextPdf(CYRILLIC_LINES))));
    for (const l of CYRILLIC_LINES) expect(lines).toContain(l);
  });

  it('scanned PDF rejects with a "no extractable text" error; a blank page among text pages gets a placeholder', async () => {
    await expect(pdfToHtml(file(await scannedPdf(2)))).rejects.toThrow(/no extractable text.*OCR/i);
    const lines = htmlVisibleLines(await pdfToHtml(file(await blankMiddlePdf())));
    expect(lines).toEqual(['First page text', '(No text content found)', 'Third page text']);
  });

  it('corrupt / zero-byte / password-protected input rejects', async () => {
    await expect(pdfToHtml(file(new Uint8Array(0)))).rejects.toThrow(/empty|zero bytes/i);
    await expect(pdfToHtml(file(new TextEncoder().encode('not a pdf at all')))).rejects.toThrow(/invalid pdf/i);
    await expect(pdfToHtml(file(encryptedPdf('secret')))).rejects.toThrow();
  });
});

describe('pdfToHtml - layout and formatting (regressions of the audit findings)', () => {
  it('reading order: lines come out top-to-bottom', async () => {
    const html = await pdfToHtml(file(await makePdf({ pages: 1, lines: ['first body line', 'second body line', 'third body line'] })));
    expect(htmlVisibleLines(html)).toEqual(['Page 1', 'first body line', 'second body line', 'third body line']);
  });

  it('line grouping: 11pt/14pt body text - one block per PDF line, in order, on both pages', async () => {
    const html = await pdfToHtml(file(await bodyTextPdf(2)));
    expect(htmlVisibleLines(html)).toEqual(bodyTextExpected(2).flat());
  });

  it('bold is detected: Helvetica-Bold word is wrapped in <strong>, inside a <p> (not promoted to a heading)', async () => {
    const html = await pdfToHtml(file(await inlineBoldPdf()));
    expect(html).toMatch(/<(strong|b)>\s*important\s*<\/\1>/);
    expect(headings(html)).toEqual([]);
    expect(htmlVisibleLines(html)).toContain('This is important text');
  });

  it('heading detection is relative to the body size: in an 18pt large-print document only the title is a heading', async () => {
    const html = await pdfToHtml(file(await largePrintPdf()));
    expect(headings(html)).toEqual(['Large Print Title']);
    for (const l of LARGE_PRINT_BODY) expect(htmlVisibleLines(html)).toContain(l);
  });

  it('page range "7-9" on a 3-page PDF is rejected instead of silently converting page 3', async () => {
    const f = file(await makePdf({ pages: 3 }));
    const res = await pdfToHtml(f, { pageRange: '7-9' }).then(
      (h) => `converted: ${JSON.stringify(htmlVisibleLines(h))}`,
      (e) => String(e?.message ?? e),
    );
    expect(res).toMatch(/no valid pages|out of range|invalid/i);
  });

  it('/Rotate 90 page with upright text: one block per visual line, in order', async () => {
    expect(htmlVisibleLines(await pdfToHtml(file(await rotatedUprightPdf())))).toEqual(ROTATED_LINES);
  });

  it('a word split across two adjacent text objects gets no space inserted ("Hello")', async () => {
    expect(htmlVisibleLines(await pdfToHtml(file(await splitWordPdf())))).toEqual(['Hello']);
  });

  it('two-column page: left column completely before the right column', async () => {
    const text = htmlVisibleLines(await pdfToHtml(file(await twoColumnPdf()))).join('\n');
    expect(text.lastIndexOf('Left column sentence'), text).toBeLessThan(text.indexOf('Right column sentence'));
  });
});
