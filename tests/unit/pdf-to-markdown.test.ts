import { describe, it, expect } from 'vitest';
import { marked } from 'marked';
import { pdfToMarkdown } from '@/app/lib/pdf/pdfToMarkdown';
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
  largePrintPdf,
  LARGE_PRINT_BODY,
  unicodeTextPdf,
  CYRILLIC_LINES,
  encryptedPdf,
  textLines,
  htmlVisibleLines,
} from './convert-b.fixtures';

const file = (bytes: Uint8Array, name = 'in.pdf') => toFile(bytes, name);

/** Render the Markdown the way any Markdown viewer would, and look at the result. */
const render = (md: string) => `<body>${marked.parse(md, { async: false }) as string}</body>`;
const renderedLines = (md: string) => htmlVisibleLines(render(md));
const renderedHeadings = (md: string) =>
  Array.from(render(md).matchAll(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/g)).map((m) => m[2].replace(/<[^>]+>/g, '').trim());
/** Lines of the raw markdown that carry document text (drops the tool's own "## Page N" / "---" scaffolding). */
const contentLines = (md: string) => textLines(md).filter((l) => !/^## Page \d+$/.test(l) && l !== '---');

describe('pdfToMarkdown - working behaviour', () => {
  it('single page: title becomes a level-1 heading, body stays body', async () => {
    const md = await pdfToMarkdown(file(await bodyTextPdf(1)));
    expect(renderedHeadings(md)).toEqual(['Title of page 1']);
    expect(md).toMatch(/^# Title of page 1$/m);
  });

  it('multi page: every page is announced and pages are separated by a rule', async () => {
    const md = await pdfToMarkdown(file(await makePdf({ pages: 3 })));
    expect(md.match(/^## Page \d+$/gm)).toEqual(['## Page 1', '## Page 2', '## Page 3']);
    expect(md.match(/^---$/gm)?.length).toBe(2);
    for (const n of [1, 2, 3]) expect(md).toMatch(new RegExp(`^# Page ${n}$`, 'm'));
  });

  it('a detected table becomes a pipe table: one row per PDF row, one cell per column', async () => {
    const md = await pdfToMarkdown(file(await tableRowsPdf()));
    const lines = contentLines(md);
    for (const row of TABLE_ROWS) expect(lines).toContain(`| ${row.join(' | ')} |`);
    expect(lines[1]).toBe('| --- | --- | --- |');
    expect(render(md)).toMatch(/<table>/);
    for (const cell of TABLE_ROWS.flat()) expect(renderedLines(md)).toContain(cell);
  });

  it('page range "2" and "1,3"; "0"/"abc" are rejected', async () => {
    const f = file(await makePdf({ pages: 3 }));
    expect(contentLines(await pdfToMarkdown(f, { pageRange: '2' }))).toEqual(['# Page 2']);
    expect(contentLines(await pdfToMarkdown(f, { pageRange: '1,3' }))).toEqual(['# Page 1', '# Page 3']);
    await expect(pdfToMarkdown(f, { pageRange: '0' })).rejects.toThrow(/no valid pages/i);
    await expect(pdfToMarkdown(f, { pageRange: 'abc' })).rejects.toThrow(/no valid pages/i);
  });

  it('Cyrillic text survives', async () => {
    const md = await pdfToMarkdown(file(await unicodeTextPdf(CYRILLIC_LINES)));
    for (const l of CYRILLIC_LINES) expect(md).toContain(l);
  });

  it('scanned PDF rejects with a "no extractable text" error; a blank page among text pages gets a note', async () => {
    await expect(pdfToMarkdown(file(await scannedPdf(1)))).rejects.toThrow(/no extractable text.*OCR/i);
    await expect(pdfToMarkdown(file(await scannedPdf(2)))).rejects.toThrow(/no extractable text.*OCR/i);
    const md = await pdfToMarkdown(file(await blankMiddlePdf()));
    expect(md).toContain('First page text');
    expect(md).toMatch(/no text content found/i);
    expect(md).toContain('Third page text');
  });

  it('corrupt / zero-byte / password-protected input rejects', async () => {
    await expect(pdfToMarkdown(file(new Uint8Array(0)))).rejects.toThrow(/empty|zero bytes/i);
    await expect(pdfToMarkdown(file(new TextEncoder().encode('not a pdf at all')))).rejects.toThrow(/invalid pdf/i);
    await expect(pdfToMarkdown(file(encryptedPdf('secret')))).rejects.toThrow();
  });
});

describe('pdfToMarkdown - layout, escaping and formatting (regressions of the audit findings)', () => {
  it('reading order: lines come out top-to-bottom', async () => {
    const md = await pdfToMarkdown(file(await makePdf({ pages: 1, lines: ['first body line', 'second body line', 'third body line'] })));
    expect(contentLines(md)).toEqual(['# Page 1', 'first body line', 'second body line', 'third body line']);
  });

  it('line grouping: 11pt/14pt body text - one markdown line per PDF line, in order', async () => {
    const md = await pdfToMarkdown(file(await bodyTextPdf(2)));
    const expected = bodyTextExpected(2).flat().map((l) => (l.startsWith('Title') ? `# ${l}` : l));
    expect(contentLines(md)).toEqual(expected);
  });

  it('special characters are escaped: "# ..." body text does not render as a heading', async () => {
    const md = await pdfToMarkdown(file(await specialCharsPdf()));
    expect(renderedHeadings(md)).toEqual([]);
    expect(renderedLines(md)).toContain('# this is body text, not a heading');
  });

  it('special characters are escaped: "*" and "_" from the PDF stay literal', async () => {
    const md = await pdfToMarkdown(file(await specialCharsPdf()));
    const html = render(md);
    expect(html).not.toMatch(/<em>|<strong>/);
    expect(renderedLines(md)).toContain('Math: 2 * 3 = 6, call __init__ and *args* literally, snake_case_name');
  });

  it('special characters are escaped: "[x](url)" and `...` from the PDF text stay literal (no link, no code)', async () => {
    const md = await pdfToMarkdown(file(await specialCharsPdf()));
    const html = render(md);
    expect(html).not.toMatch(/<a\s/);
    expect(html).not.toMatch(/<code>/);
    expect(renderedLines(md)).toContain('Literal [link](http://evil.example) and `backticks` stay as typed');
  });

  it('SECURITY raw HTML from the PDF text is escaped: <script>/<img onerror> never become live markup when the .md is rendered', async () => {
    const md = await pdfToMarkdown(file(await specialCharsPdf()));
    const html = render(md);
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/<img/i);
    expect(renderedLines(md).join('\n')).toContain('<script>alert(1)</script> & "double" \'single\' <img src=x onerror=alert(2)>');
  });

  it('bold is detected: Helvetica-Bold word becomes **important** inside a normal paragraph', async () => {
    const md = await pdfToMarkdown(file(await inlineBoldPdf()));
    expect(md).toMatch(/\*\*important\*\*|__important__/);
    expect(renderedHeadings(md)).toEqual([]);
    expect(renderedLines(md)).toContain('This is important text');
  });

  it('heading detection is relative to the body size: in an 18pt large-print document only the title is a heading', async () => {
    const md = await pdfToMarkdown(file(await largePrintPdf()));
    expect(renderedHeadings(md)).toEqual(['Large Print Title']);
    for (const l of LARGE_PRINT_BODY) expect(renderedLines(md)).toContain(l);
  });

  it('page range "7-9" on a 3-page PDF is rejected instead of silently converting page 3', async () => {
    const f = file(await makePdf({ pages: 3 }));
    const res = await pdfToMarkdown(f, { pageRange: '7-9' }).then(
      (m) => `converted: ${JSON.stringify(m)}`,
      (e) => String(e?.message ?? e),
    );
    expect(res).toMatch(/no valid pages|out of range|invalid/i);
  });

  it('/Rotate 90 page with upright text: one line per visual line, in order', async () => {
    expect(contentLines(await pdfToMarkdown(file(await rotatedUprightPdf())))).toEqual(ROTATED_LINES);
  });

  it('a word split across two adjacent text objects gets no space inserted ("Hello")', async () => {
    const lines = renderedLines(await pdfToMarkdown(file(await splitWordPdf())));
    expect(lines).toEqual(['Hello']);
  });

  it('two-column page: left column completely before the right column', async () => {
    const text = contentLines(await pdfToMarkdown(file(await twoColumnPdf()))).join('\n');
    expect(text.lastIndexOf('Left column sentence'), text).toBeLessThan(text.indexOf('Right column sentence'));
  });
});
