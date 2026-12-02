/**
 * Regression tests for the convert-b fix phase (pdf-to-text / word / html / markdown):
 * the shared core (page selection, no-text error, worker release, styled runs) and the
 * per-format behaviour that the audit tests do not already pin down.
 */
import { describe, it, expect, vi } from 'vitest';
import { marked } from 'marked';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { pdfToText, selectPages, styledRuns, isPdfNoTextError, PdfNoTextError, withPdfDocument } from '@/app/lib/pdf/pdfToText';
import { pdfToWord } from '@/app/lib/pdf/pdfToWord';
import { pdfToHtml } from '@/app/lib/pdf/pdfToHtml';
import { pdfToMarkdown, escapeMarkdown } from '@/app/lib/pdf/pdfToMarkdown';
import { isPdfToolError } from '@/app/lib/pdf/pdfErrors';
import { makeLine, type TextItem } from '@/app/lib/pdf/textLayout';
import { makePdf, toFile, A4 } from '../helpers/fixtures';
import {
  bodyTextPdf,
  tableRowsPdf,
  TABLE_ROWS,
  inlineBoldPdf,
  scannedPdf,
  unicodeTextPdf,
  textLines,
  htmlVisibleLines,
  htmlTagBalanceErrors,
  docxDocumentXml,
  docxPages,
  docxParagraphs,
  docxTableRows,
} from './convert-b.fixtures';

const destroyed: Array<ReturnType<typeof vi.fn>> = [];
vi.mock('@/app/lib/pdf/pdfRender', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/app/lib/pdf/pdfRender')>();
  return {
    ...real,
    loadPdfDocument: async (...args: Parameters<typeof real.loadPdfDocument>) => {
      const doc = await real.loadPdfDocument(...args);
      const spy = vi.fn(doc.destroy.bind(doc));
      (doc as any).destroy = spy;
      destroyed.push(spy);
      return doc;
    },
  };
});

const file = (bytes: Uint8Array, name = 'in.pdf') => toFile(bytes, name);
const render = (md: string) => `<body>${marked.parse(md, { async: false }) as string}</body>`;

/** "plain " + italic "slanted" + " text" on one line (Helvetica / Helvetica-Oblique). */
async function inlineItalicPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const italic = await doc.embedFont(StandardFonts.HelveticaOblique);
  const page = doc.addPage(A4);
  let x = 50;
  page.drawText('plain', { x, y: 700, size: 12, font });
  x += font.widthOfTextAtSize('plain ', 12);
  page.drawText('slanted', { x, y: 700, size: 12, font: italic });
  x += italic.widthOfTextAtSize('slanted ', 12);
  page.drawText('text', { x, y: 700, size: 12, font });
  return doc.save();
}

/** Two paragraphs of 11pt body text (3 + 2 lines on 14pt leading, 30pt gap between them) under a 24pt title. */
async function twoParagraphPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage(A4);
  page.drawText('Document title', { x: 50, y: 780, size: 24, font });
  ['One alpha', 'One bravo', 'One charlie'].forEach((l, i) => page.drawText(l, { x: 50, y: 740 - i * 14, size: 11, font }));
  ['Two delta', 'Two echo'].forEach((l, i) => page.drawText(l, { x: 50, y: 740 - 3 * 14 - 30 - i * 14, size: 11, font }));
  return doc.save();
}

const item = (str: string, x: number, width: number, extra: Partial<TextItem> = {}): TextItem => ({
  index: 0,
  str,
  x,
  y: 100,
  width,
  height: 12,
  fontSize: 12,
  angle: 0,
  direction: 'ltr',
  hasEOL: false,
  fontName: 'g_d0_f1',
  fontFamily: 'sans-serif',
  realFontName: 'Helvetica',
  bold: false,
  italic: false,
  transform: [12, 0, 0, 12, x, 100],
  ...extra,
});

describe('convert-b shared core', () => {
  it('selectPages: "all" with blanks, swapped ranges and clamped ends are accepted; everything else is a strict error', () => {
    expect(selectPages(undefined, 3)).toEqual([1, 2, 3]);
    expect(selectPages(' all ', 3)).toEqual([1, 2, 3]);
    expect(selectPages('3-1', 3)).toEqual([1, 2, 3]);
    expect(selectPages('2-100', 3)).toEqual([2, 3]);
    expect(selectPages('3,1,1', 3)).toEqual([1, 3]);
    for (const bad of ['7-9', '0', 'abc', '1-', '-2', '9', '2,9', '1-2-3', '2abc']) {
      let err: unknown;
      try {
        selectPages(bad, 3);
      } catch (e) {
        err = e;
      }
      expect(isPdfToolError(err), bad).toBe(true);
      expect((err as any).code, bad).toBe('INVALID_PAGE_RANGE');
      expect((err as Error).message, bad).toMatch(/^No valid pages to convert: /);
    }
    expect(() => selectPages('7-9', 3)).toThrow(/7-9.*3 pages/);
    expect(() => selectPages('all', 0)).toThrow(/no pages/i);
  });

  it('withPdfDocument releases the pdf.js document after success and after failure (no worker leak)', async () => {
    destroyed.length = 0;
    await pdfToText(file(await makePdf({ pages: 1 })));
    expect(destroyed).toHaveLength(1);
    expect(destroyed[0]).toHaveBeenCalledTimes(1);

    destroyed.length = 0;
    await expect(pdfToWord(file(await makePdf({ pages: 1 })), { pageRange: '9' })).rejects.toThrow(/no valid pages/i);
    expect(destroyed).toHaveLength(1);
    expect(destroyed[0]).toHaveBeenCalledTimes(1);

    destroyed.length = 0;
    const result = await withPdfDocument(file(await makePdf({ pages: 2 })), async (doc) => doc.numPages);
    expect(result).toBe(2);
    expect(destroyed[0]).toHaveBeenCalledTimes(1);
  });

  it('a scanned (image-only) PDF rejects every converter with a PdfNoTextError that names OCR', async () => {
    const scan = await scannedPdf(2);
    for (const convert of [pdfToText, pdfToWord, pdfToHtml, pdfToMarkdown]) {
      const err = await (convert as any)(file(scan)).then(() => null, (e: unknown) => e);
      expect(err, convert.name).toBeTruthy();
      expect(isPdfNoTextError(err), convert.name).toBe(true);
      expect((err as Error).message).toMatch(/scanned/i);
      expect((err as Error).message).toMatch(/OCR/);
    }
    expect(isPdfNoTextError({ name: 'PdfNoTextError', message: 'x' })).toBe(true);
    expect(isPdfNoTextError(new Error('x'))).toBe(false);
    expect(new PdfNoTextError().name).toBe('PdfNoTextError');
  });

  it('styledRuns: merges same-style fragments, inserts spaces/tabs by gap, keeps split words whole, normalises whitespace', () => {
    const line = makeLine([
      item('Hel', 50, 20),
      item('lo', 70, 12, { realFontName: 'Helvetica-Bold', bold: true }),
      item('world ', 86, 36),
      item(' again', 122, 36),
      item('far', 300, 20),
    ]);
    const runs = styledRuns(line.items);
    expect(runs.map((r) => [r.text, r.bold])).toEqual([
      ['Hel', false],
      ['lo', true],
      [' world again\tfar', false],
    ]);
    expect(runs.every((r) => r.fontFamily === 'Arial')).toBe(true);
    // formatting off: one plain run, no family/bold
    const plain = styledRuns(line.items, { formatting: false });
    expect(plain).toHaveLength(1);
    expect(plain[0]).toMatchObject({ text: 'Hello world again\tfar', bold: false, italic: false, fontFamily: '' });
  });
});

describe('pdfToText extras', () => {
  it('a blank line separates paragraphs, table rows are tab-separated, page numbers and reflow options work', async () => {
    const out = await pdfToText(file(await twoParagraphPdf()));
    expect(out).toBe('Document title\n\nOne alpha\nOne bravo\nOne charlie\n\nTwo delta\nTwo echo');

    const reflow = await pdfToText(file(await twoParagraphPdf()), { preserveLineBreaks: false });
    expect(reflow).toBe('Document title\n\nOne alpha One bravo One charlie\n\nTwo delta Two echo');

    const table = await pdfToText(file(await tableRowsPdf()));
    expect(table.split('\n')).toEqual(TABLE_ROWS.map((r) => r.join('\t')));

    const numbered = await pdfToText(file(await makePdf({ pages: 2 })), { includePageNumbers: true, separator: '\n===\n' });
    expect(numbered).toBe('[Page 1]\n\nPage 1\n===\n[Page 2]\n\nPage 2');
  });

  it('a lone wide gap on a prose line (not a table) is kept as a tab, not turned into a table', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage(A4);
    page.drawText('Chapter one', { x: 50, y: 700, size: 12, font });
    page.drawText('5', { x: 500, y: 700, size: 12, font });
    page.drawText('Some ordinary body text below it', { x: 50, y: 686, size: 12, font });
    const out = await pdfToText(file(await doc.save()));
    expect(out).toBe('Chapter one\t5\nSome ordinary body text below it');
    const paras = (await docxParagraphs(await pdfToWord(file(await doc.save())))).map((p) => p.text);
    expect(paras).toContain('Chapter one 5');
    expect(await docxTableRows(await pdfToWord(file(await doc.save())))).toEqual([]);
  });
});

describe('pdfToWord extras', () => {
  it('headings get Word heading styles, body lines keep plain style, paragraph spacing only after the last line', async () => {
    const xml = await docxDocumentXml(await pdfToWord(file(await twoParagraphPdf())));
    const paras = xml.match(/<w:p(?: [^>]*)?>[\s\S]*?<\/w:p>/g) ?? [];
    const title = paras.find((p) => p.includes('Document title'))!;
    expect(title).toMatch(/<w:pStyle w:val="Heading1"\/>/);
    const alpha = paras.find((p) => p.includes('One alpha'))!;
    const charlie = paras.find((p) => p.includes('One charlie'))!;
    expect(alpha).not.toMatch(/pStyle/);
    expect(alpha).toMatch(/<w:spacing w:after="0"\/>/);
    expect(charlie).toMatch(/<w:spacing w:after="200"\/>/);
  });

  it('italic runs are marked <w:i/>; "Preserve formatting" off produces plain runs with sizes only', async () => {
    const styled = await docxParagraphs(await pdfToWord(file(await inlineItalicPdf())));
    const para = styled.find((p) => p.text === 'plain slanted text')!;
    const runs = para.xml.match(/<w:r>[\s\S]*?<\/w:r>/g) ?? [];
    expect(runs.find((r) => r.includes('slanted'))).toMatch(/<w:i\/>/);
    expect(runs.find((r) => r.includes('plain'))).not.toMatch(/<w:i\/>/);

    const plainXml = await docxDocumentXml(await pdfToWord(file(await inlineBoldPdf()), { preserveFormatting: false }));
    expect(plainXml).not.toMatch(/<w:b\/>/);
    expect(plainXml).not.toMatch(/w:rFonts/);
    expect(plainXml).toContain('<w:sz w:val="22"/>');
    const pages = await docxPages(await pdfToWord(file(await inlineBoldPdf()), { preserveFormatting: false }));
    expect(pages[0][0]).toBe('This is important text');
  });

  it('table cells are real <w:tc> cells and the document around the table stays intact', async () => {
    const out = await pdfToWord(file(await tableRowsPdf()));
    const [table] = await docxTableRows(out);
    expect(table).toEqual(TABLE_ROWS);
    const xml = await docxDocumentXml(out);
    expect(xml).toMatch(/<w:tbl>[\s\S]*<w:tblW [^>]*w:type="pct"/);
  });
});

describe('pdfToHtml extras', () => {
  it('tables become <table> rows/cells, paragraphs join their lines with <br>, headings use h1-h3', async () => {
    const html = await pdfToHtml(file(await tableRowsPdf()));
    expect(html).toMatch(/<table class="pdf-table">/);
    expect(html.match(/<tr>/g)).toHaveLength(3);
    expect(html.match(/<td>/g)).toHaveLength(9);
    expect(htmlTagBalanceErrors(html)).toEqual([]);
    for (const row of TABLE_ROWS) expect(htmlVisibleLines(html)).toContain(row.join(' '));

    const prose = await pdfToHtml(file(await twoParagraphPdf()));
    expect(prose).toMatch(/<h1 class="pdf-heading">Document title<\/h1>/);
    expect(prose).toMatch(/<p class="pdf-paragraph">One alpha<br>\s*One bravo<br>\s*One charlie<\/p>/);
    expect(prose.match(/<p class="pdf-paragraph">/g)).toHaveLength(2);
    expect(htmlVisibleLines(prose)).toEqual(['Document title', 'One alpha', 'One bravo', 'One charlie', 'Two delta', 'Two echo']);
  });

  it('custom CSS cannot break out of the <style> element; italic runs become <em>; formatting can be switched off', async () => {
    const html = await pdfToHtml(file(await makePdf({ pages: 1 })), { cssStyle: 'p { color: red } </style><script>alert(1)</script>' });
    expect(html.slice(html.indexOf('<body'))).not.toMatch(/<script/i);
    expect(htmlTagBalanceErrors(html)).toEqual([]);
    expect(html).toContain('p { color: red } style>script>alert(1)script>');

    const italic = await pdfToHtml(file(await inlineItalicPdf()));
    expect(italic).toMatch(/plain <em>slanted<\/em> text/);
    const plain = await pdfToHtml(file(await inlineBoldPdf()), { preserveFormatting: false });
    expect(plain).not.toMatch(/<strong>|<em>/);
    expect(htmlVisibleLines(plain)).toContain('This is important text');
  });
});

describe('pdfToMarkdown extras', () => {
  it('escapeMarkdown keeps text literal: backslashes, snake_case, entities, URLs and e-mails do not become markup', () => {
    expect(escapeMarkdown('a\\b')).toBe('a\\\\b');
    expect(escapeMarkdown('snake_case_name __init__ _x_')).toBe('snake_case_name \\_\\_init\\_\\_ \\_x\\_');
    expect(escapeMarkdown('fish &amp; chips & co &#169; &#x41;')).toBe('fish \\&amp; chips & co \\&#169; \\&#x41;');
    expect(escapeMarkdown('see https://example.com, www.example.org or me@example.com')).toBe('see https\\://example.com, www\\.example.org or me\\@example.com');
    const rendered = render(escapeMarkdown('[x](http://e.io) <b>bold</b> *a* `c` | ~~d~~ https://example.com me@example.com'));
    expect(rendered).not.toMatch(/<a |<b>|<em>|<code>|<del>/);
    expect(htmlVisibleLines(rendered)).toEqual(['[x](http://e.io) <b>bold</b> *a* `c` | ~~d~~ https://example.com me@example.com']);
  });

  it('bullets become list items, lines of a paragraph keep hard breaks, pipe tables render as tables', async () => {
    const md = await pdfToMarkdown(file(await unicodeTextPdf(['• First item', '• Second item'], { leading: 14 })));
    expect(textLines(md)).toEqual(['- First item', '- Second item']);
    expect(render(md)).toMatch(/<ul>\s*<li>First item<\/li>\s*<li>Second item<\/li>\s*<\/ul>/);

    const prose = await pdfToMarkdown(file(await twoParagraphPdf()));
    expect(prose).toBe('# Document title\n\nOne alpha  \nOne bravo  \nOne charlie\n\nTwo delta  \nTwo echo\n');
    expect(htmlVisibleLines(render(prose))).toEqual(['Document title', 'One alpha', 'One bravo', 'One charlie', 'Two delta', 'Two echo']);

    const table = await pdfToMarkdown(file(await tableRowsPdf()));
    expect(render(table)).toMatch(/<table>[\s\S]*<th>Name<\/th>[\s\S]*<td>Banana<\/td>/);
  });

  it('italic runs become *italic*; detectHeadings / preserveFormatting can be switched off', async () => {
    const italic = await pdfToMarkdown(file(await inlineItalicPdf()));
    expect(italic).toContain('plain *slanted* text');

    const noHeadings = await pdfToMarkdown(file(await bodyTextPdf(1)), { detectHeadings: false });
    expect(noHeadings).not.toMatch(/^#/m);
    expect(textLines(noHeadings)[0]).toBe('Title of page 1');

    const plain = await pdfToMarkdown(file(await inlineBoldPdf()), { preserveFormatting: false });
    expect(plain).not.toMatch(/\*\*/);
    expect(textLines(plain)).toContain('This is important text');
  });

  it('a line-leading "#", "-", "+", "1." or ">" from the PDF never becomes a heading, list, or quote', async () => {
    const md = await pdfToMarkdown(file(await unicodeTextPdf(['# not a heading', '- not a list', '+ also not', '1. not ordered', '> not a quote', '--- not a rule'])));
    const html = render(md);
    expect(html).not.toMatch(/<h[1-6]|<ul>|<ol>|<blockquote>|<hr>/);
    const lines = htmlVisibleLines(html);
    for (const l of ['# not a heading', '- not a list', '+ also not', '1. not ordered', '> not a quote', '--- not a rule']) expect(lines).toContain(l);
  });
});
