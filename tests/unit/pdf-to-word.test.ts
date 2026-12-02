import { describe, it, expect } from 'vitest';
import JSZip from 'jszip';
import { DOMParser } from '@xmldom/xmldom';
import { pdfToWord } from '@/app/lib/pdf/pdfToWord';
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
  unicodeTextPdf,
  CYRILLIC_LINES,
  encryptedPdf,
  docxDocumentXml,
  docxParagraphs,
  docxPages,
  docxTableRows,
} from './convert-b.fixtures';

const file = (bytes: Uint8Array, name = 'in.pdf') => toFile(bytes, name);

describe('pdfToWord - working behaviour', () => {
  it('produces a real DOCX package (zip with content types, document.xml, well-formed XML)', async () => {
    const out = await pdfToWord(file(await makePdf({ pages: 2 })));
    expect(Array.from(out.subarray(0, 2))).toEqual([0x50, 0x4b]); // "PK"
    const zip = await JSZip.loadAsync(out);
    expect(zip.file('[Content_Types].xml')).toBeTruthy();
    expect(zip.file('word/document.xml')).toBeTruthy();
    const xml = await docxDocumentXml(out);
    const errors: string[] = [];
    new DOMParser({ errorHandler: (level: string, msg: string) => errors.push(`${level}: ${msg}`) } as any).parseFromString(xml, 'text/xml');
    expect(errors).toEqual([]);
  });

  it('every PDF page starts on a new Word page (N pages -> N-1 page breaks) with the right text per page', async () => {
    const pages = await docxPages(await pdfToWord(file(await makePdf({ pages: 3 }))));
    expect(pages).toEqual([['Page 1'], ['Page 2'], ['Page 3']]);
  });

  it('page range selects pages ("2", "1,3") and rejects ranges without a valid page', async () => {
    const f = file(await makePdf({ pages: 3 }));
    expect(await docxPages(await pdfToWord(f, { pageRange: '2' }))).toEqual([['Page 2']]);
    expect(await docxPages(await pdfToWord(f, { pageRange: '1,3' }))).toEqual([['Page 1'], ['Page 3']]);
    await expect(pdfToWord(f, { pageRange: '0' })).rejects.toThrow(/no valid pages/i);
    await expect(pdfToWord(f, { pageRange: 'abc' })).rejects.toThrow(/no valid pages/i);
  });

  it('keeps font sizes (24pt title -> w:sz 48)', async () => {
    const xml = await docxDocumentXml(await pdfToWord(file(await makePdf({ pages: 1 }))));
    expect(xml).toContain('<w:sz w:val="48"/>');
  });

  it('XML-special characters from the PDF are escaped and round-trip', async () => {
    const paras = (await docxParagraphs(await pdfToWord(file(await specialCharsPdf())))).map((p) => p.text);
    for (const line of SPECIAL_LINES) expect(paras).toContain(line);
  });

  it('Cyrillic text survives', async () => {
    const paras = (await docxParagraphs(await pdfToWord(file(await unicodeTextPdf(CYRILLIC_LINES))))).map((p) => p.text);
    for (const line of CYRILLIC_LINES) expect(paras).toContain(line);
  });

  it('scanned PDF: rejects with an explicit "no extractable text / try OCR" error instead of producing a DOCX', async () => {
    await expect(pdfToWord(file(await scannedPdf()))).rejects.toThrow(/no extractable text.*OCR/i);
  });

  it('blank page in the middle keeps the following page', async () => {
    const pages = await docxPages(await pdfToWord(file(await blankMiddlePdf())));
    expect(pages.flat()).toEqual(['First page text', 'Third page text']);
  });

  it('corrupt / zero-byte / password-protected input rejects', async () => {
    await expect(pdfToWord(file(new Uint8Array(0)))).rejects.toThrow(/empty|zero bytes/i);
    await expect(pdfToWord(file(new TextEncoder().encode('not a pdf at all')))).rejects.toThrow(/invalid pdf/i);
    await expect(pdfToWord(file(encryptedPdf('secret')))).rejects.toThrow();
  });
});

describe('pdfToWord - guards for the fix phase (pass today, must keep passing)', () => {
  it('a word split across two adjacent text objects stays one word ("Hello")', async () => {
    // passes today only because pdfToWord never inserts ANY space; must still pass once spacing is fixed
    const paras = (await docxParagraphs(await pdfToWord(file(await splitWordPdf())))).map((p) => p.text);
    expect(paras).toContain('Hello');
  });
});

describe('pdfToWord - layout and formatting (regressions of the audit findings)', () => {
  it('reading order: paragraphs follow the page top-to-bottom', async () => {
    const out = await pdfToWord(file(await makePdf({ pages: 1, lines: ['first body line', 'second body line', 'third body line'] })));
    expect((await docxPages(out))[0]).toEqual(['Page 1', 'first body line', 'second body line', 'third body line']);
  });

  it('line grouping: 11pt/14pt body text - one paragraph per line, nothing glued together', async () => {
    const pages = await docxPages(await pdfToWord(file(await bodyTextPdf(2))));
    expect(pages).toEqual(bodyTextExpected(2));
  });

  it('a detected table becomes a real Word table: one row per PDF row, one cell per column', async () => {
    const out = await pdfToWord(file(await tableRowsPdf()));
    const tables = await docxTableRows(out);
    expect(tables, 'one <w:tbl>').toHaveLength(1);
    expect(tables[0]).toEqual(TABLE_ROWS);
    // nothing of the table text leaks into loose paragraphs outside the table
    const xml = await docxDocumentXml(out);
    const outside = xml.replace(/<w:tbl>[\s\S]*?<\/w:tbl>/g, '');
    for (const cell of TABLE_ROWS.flat()) expect(outside).not.toContain(`>${cell}<`);
  });

  it('a single line with a wide gap (not a table) keeps its words apart with a tab/space', async () => {
    const paras = (await docxParagraphs(await pdfToWord(file(await inlineBoldPdf())))).map((p) => p.text);
    expect(paras).toContain('This is important text');
  });

  it('words around an inline bold word keep their spaces ("This is important text")', async () => {
    const paras = (await docxParagraphs(await pdfToWord(file(await inlineBoldPdf())))).map((p) => p.text);
    expect(paras, `paragraphs: ${JSON.stringify(paras)}`).toContain('This is important text');
  });

  it('bold is detected: the Helvetica-Bold run is <w:b/> and the regular runs are not', async () => {
    const paras = await docxParagraphs(await pdfToWord(file(await inlineBoldPdf())));
    const para = paras.find((p) => p.xml.includes('important'))!;
    const runs = para.xml.match(/<w:r>[\s\S]*?<\/w:r>/g) ?? [];
    const boldRun = runs.find((r) => r.includes('important'))!;
    const plainRun = runs.find((r) => r.includes('This is'))!;
    expect(boldRun).toMatch(/<w:b\/>/);
    expect(plainRun).not.toMatch(/<w:b\/>/);
  });

  it('run fonts are real font families, never pdf.js internal ids ("g_d0_f1")', async () => {
    const xml = await docxDocumentXml(await pdfToWord(file(await inlineBoldPdf())));
    const fonts = Array.from(xml.matchAll(/w:ascii="([^"]+)"/g)).map((m) => m[1]);
    const bogus = fonts.filter((f) => /^g_d\d+_f\d+$/.test(f));
    expect(bogus).toEqual([]);
  });

  it('control characters in the extracted text (broken ToUnicode maps) are stripped so document.xml stays valid XML 1.0', async () => {
    const C = (n: number) => String.fromCharCode(n);
    const pdf = await unicodeTextPdf([`bad${C(1)}char and ${C(0xfffe)} nonchar`]);
    const xml = await docxDocumentXml(await pdfToWord(file(pdf)));
    const illegal = new RegExp('[\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001F\\uFFFE\\uFFFF]');
    expect(illegal.test(xml), 'document.xml contains characters that are illegal in XML 1.0').toBe(false);
    expect(xml).toContain('char and');
  });

  it('page range "7-9" on a 3-page PDF is rejected instead of silently converting page 3', async () => {
    const f = file(await makePdf({ pages: 3 }));
    const res = await pdfToWord(f, { pageRange: '7-9' }).then(
      async (b) => `converted: ${JSON.stringify(await docxPages(b))}`,
      (e) => String(e?.message ?? e),
    );
    expect(res).toMatch(/no valid pages|out of range|invalid/i);
  });

  it('/Rotate 90 page with upright text: one paragraph per visual line, in order', async () => {
    expect((await docxPages(await pdfToWord(file(await rotatedUprightPdf()))))[0]).toEqual(ROTATED_LINES);
  });

  it('two-column page: left column completely before the right column', async () => {
    const text = (await docxPages(await pdfToWord(file(await twoColumnPdf())))).flat().join('\n');
    expect(text.lastIndexOf('Left column sentence'), text).toBeLessThan(text.indexOf('Right column sentence'));
  });
});
