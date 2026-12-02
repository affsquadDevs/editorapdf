import { describe, it, expect } from 'vitest';
import { pdfToText, textToUint8Array } from '@/app/lib/pdf/pdfToText';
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
  superscriptPdf,
  scannedPdf,
  blankMiddlePdf,
  offsetBoxTextPdf,
  unicodeTextPdf,
  CYRILLIC_LINES,
  encryptedPdf,
  textLines,
  orderedOwnLineProblems,
} from './convert-b.fixtures';

const file = (bytes: Uint8Array, name = 'in.pdf') => toFile(bytes, name);

describe('pdfToText - working behaviour', () => {
  it('extracts the text of every page and separates pages with a blank line', async () => {
    const out = await pdfToText(file(await makePdf({ pages: 3 })));
    expect(out.split('\n\n').map((s) => s.trim())).toEqual(['Page 1', 'Page 2', 'Page 3']);
  });

  it('keeps cells of one row on one line separated by whitespace', async () => {
    const lines = textLines(await pdfToText(file(await tableRowsPdf())));
    for (const row of TABLE_ROWS) expect(lines).toContain(row.join(' '));
  });

  it('page range "2" / "1,3" / "2-3" / "ALL" / duplicates select the right pages', async () => {
    const f = file(await makePdf({ pages: 3 }));
    expect(textLines(await pdfToText(f, { pageRange: '2' }))).toEqual(['Page 2']);
    expect(textLines(await pdfToText(f, { pageRange: '1,3' }))).toEqual(['Page 1', 'Page 3']);
    expect(textLines(await pdfToText(f, { pageRange: ' 2 - 3 ' }))).toEqual(['Page 2', 'Page 3']);
    expect(textLines(await pdfToText(f, { pageRange: 'ALL' }))).toEqual(['Page 1', 'Page 2', 'Page 3']);
    expect(textLines(await pdfToText(f, { pageRange: '2,2,2' }))).toEqual(['Page 2']);
    expect(textLines(await pdfToText(f, { pageRange: '2-100' }))).toEqual(['Page 2', 'Page 3']);
  });

  it('rejects page ranges with no valid page (0, garbage, open range)', async () => {
    const f = file(await makePdf({ pages: 3 }));
    for (const r of ['0', 'abc', '1-', '-2', '9']) {
      await expect(pdfToText(f, { pageRange: r }), `range ${JSON.stringify(r)}`).rejects.toThrow(/no valid pages/i);
    }
  });

  it('reversed range "3-1" either errors clearly or is treated as 1-3 (never silently empty)', async () => {
    const f = file(await makePdf({ pages: 3 }));
    const res = await pdfToText(f, { pageRange: '3-1' }).then(
      (t) => ({ ok: true as const, t }),
      (e) => ({ ok: false as const, e: String(e?.message ?? e) }),
    );
    if (res.ok) expect(textLines(res.t)).toEqual(['Page 1', 'Page 2', 'Page 3']);
    else expect(res.e).toMatch(/page/i);
  });

  it('image-only (scanned) PDF rejects with an explicit "no extractable text / try OCR" error instead of producing a file', async () => {
    const res = await pdfToText(file(await scannedPdf())).then(
      (t) => `converted: ${JSON.stringify(t)}`,
      (e) => String(e?.message ?? e),
    );
    expect(res).toMatch(/no extractable text/i);
    expect(res).toMatch(/scanned/i);
    expect(res).toMatch(/OCR/);
  });

  it('a blank page in the middle does not swallow the following page', async () => {
    const lines = textLines(await pdfToText(file(await blankMiddlePdf())));
    expect(lines).toEqual(['First page text', 'Third page text']);
  });

  it('Cyrillic text survives and encodes to valid UTF-8', async () => {
    const out = await pdfToText(file(await unicodeTextPdf(CYRILLIC_LINES)));
    for (const l of CYRILLIC_LINES) expect(out).toContain(l);
    expect(new TextDecoder('utf-8', { fatal: true }).decode(textToUint8Array(out))).toBe(out);
  });

  it('emoji / CJK code points survive', async () => {
    const out = await pdfToText(file(await unicodeTextPdf(['Smile \u{1F600} done', '日本語 text'])));
    expect(out).toContain('\u{1F600}');
    expect(out).toContain('日本語');
  });

  it('zero-byte, garbage and truncated files reject with a PDF-specific message', async () => {
    await expect(pdfToText(file(new Uint8Array(0)))).rejects.toThrow(/empty|zero bytes/i);
    await expect(pdfToText(file(new TextEncoder().encode('just some text, not a pdf')))).rejects.toThrow(/invalid pdf/i);
    await expect(pdfToText(file(new TextEncoder().encode('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n')))).rejects.toThrow(/invalid pdf/i);
  });

  it('owner-protected PDF (empty user password) converts normally', async () => {
    expect(await pdfToText(file(encryptedPdf('', 'Owner protected text')))).toContain('Owner protected text');
  });

  it('password-protected PDF rejects instead of producing an empty file', async () => {
    await expect(pdfToText(file(encryptedPdf('secret')))).rejects.toThrow();
  });

  it('text inside an offset MediaBox/CropBox comes out complete', async () => {
    const out = await pdfToText(file(await offsetBoxTextPdf()));
    for (const l of ['Offset first line', 'Offset second line', 'Offset third line']) expect(out).toContain(l);
  });

  it('inline bold word keeps single spaces around it: "This is important text"', async () => {
    expect(textLines(await pdfToText(file(await inlineBoldPdf())))).toContain('This is important text');
  });
});

describe('pdfToText - layout (regressions of the audit findings)', () => {
  it('reading order: lines come out top-to-bottom', async () => {
    const out = await pdfToText(file(await makePdf({ pages: 1, lines: ['first body line', 'second body line', 'third body line'] })));
    expect(textLines(out)).toEqual(['Page 1', 'first body line', 'second body line', 'third body line']);
  });

  it('line grouping: 11pt text on 14pt leading stays one output line per PDF line (no merged/interleaved lines)', async () => {
    const out = await pdfToText(file(await bodyTextPdf(2)));
    // Paragraphs (title / body) are separated by a blank line inside a page as well, so pages
    // cannot be told apart by splitting on "\n\n"; the line sequence is what matters here.
    expect(textLines(out)).toEqual(bodyTextExpected(2).flat());
    expect(out).toMatch(/Title of page 1\n\nAlpha/);
  });

  it('line grouping: adjacent lines never share an output line', async () => {
    const lines = textLines(await pdfToText(file(await bodyTextPdf(1))));
    const problems = orderedOwnLineProblems(lines, bodyTextExpected(1)[0]).filter((p) => p.includes('shares its line'));
    expect(problems).toEqual([]);
  });

  it('line grouping is relative to the font size: a superscript stays on its line, the next 14pt-leading line does not join it', async () => {
    const lines = textLines(await pdfToText(file(await superscriptPdf())));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^E = mc ?2$/);
    expect(lines[1]).toBe('next line of text');
  });

  it('offset MediaBox page: lines in reading order', async () => {
    expect(textLines(await pdfToText(file(await offsetBoxTextPdf())))).toEqual([
      'Offset first line',
      'Offset second line',
      'Offset third line',
    ]);
  });

  it('page range "7-9" on a 3-page PDF is rejected instead of silently outputting page 3', async () => {
    const f = file(await makePdf({ pages: 3 }));
    const res = await pdfToText(f, { pageRange: '7-9' }).then(
      (t) => ({ ok: true as const, t }),
      (e) => ({ ok: false as const, e: String(e?.message ?? e) }),
    );
    expect(res.ok ? `converted: ${JSON.stringify(res.t)}` : res.e).toMatch(/no valid pages|out of range|invalid/i);
  });

  it('/Rotate 90 page with upright text: every visual line is its own output line, in order', async () => {
    expect(textLines(await pdfToText(file(await rotatedUprightPdf())))).toEqual(ROTATED_LINES);
  });

  it('a word split across two adjacent text objects gets no space inserted ("Hello", not "Hel lo")', async () => {
    expect(textLines(await pdfToText(file(await splitWordPdf())))).toEqual(['Hello']);
  });

  it('two-column page: the left column is read completely before the right column', async () => {
    const lines = textLines(await pdfToText(file(await twoColumnPdf())));
    const joined = lines.join('\n');
    const lastLeft = joined.lastIndexOf('Left column sentence');
    const firstRight = joined.indexOf('Right column sentence');
    expect(lastLeft, `output:\n${joined}`).toBeLessThan(firstRight);
  });
});
