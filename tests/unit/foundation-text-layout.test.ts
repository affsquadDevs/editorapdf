/**
 * Foundation: app/lib/pdf/textLayout.ts (+ the pdfExtract.ts wrapper on top of it).
 * Pure functions are tested on synthetic items; the pdf.js path on pdf-lib fixtures.
 */
import { describe, it, expect } from 'vitest';
import { loadPdfDocument } from '@/app/lib/pdf/pdfRender';
import { extractTextFromPage } from '@/app/lib/pdf/pdfExtract';
import {
  extractPageItems,
  groupIntoLines,
  joinLine,
  makeLine,
  detectColumns,
  orderLines,
  layoutLines,
  paragraphs,
  dominantFontSize,
  headingLevelFor,
  detectTable,
  detectColumnBands,
  linesAsRows,
  parseNumberCell,
  parseNumberCellDetailed,
  stripControlChars,
  fontFamilyForName,
  isBoldFontName,
  isItalicFontName,
  itemsToText,
  pageToText,
  type TextItem,
  type Line,
} from '@/app/lib/pdf/textLayout';
import { makePdf, makeTablePdf, toFile, A4 } from '../helpers/fixtures';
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
  offsetBoxTextPdf,
  largePrintPdf,
  LARGE_PRINT_BODY,
  textLines,
} from './convert-b.fixtures';
import { BASIC_ROWS, tablePdf, rotatedTablePdf, offsetBoxTablePdf, cyrillicTablePdf, unordered } from './convert-c.fixtures';
import {
  tightLeadingPdf,
  TIGHT_LINES,
  rotated270Pdf,
  ROTATED_270_LINES,
  mixedSizesPdf,
  MIXED,
  columnsWithTitleFooterPdf,
  staggeredColumnsPdf,
  COLUMNS,
  indentedHeaderTablePdf,
  INDENTED_HEADER_ROWS,
  indentedProsePdf,
  INDENTED_PROSE,
  invoiceTablePdf,
  INVOICE_ROWS,
  hebrewPdf,
  HEBREW_SENTENCE,
  controlCharsPdf,
  cjkSplitPdf,
} from './foundation-text-layout.fixtures';

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

function item(partial: Partial<TextItem> & { str: string; x: number; y: number }): TextItem {
  const fontSize = partial.fontSize ?? 12;
  return {
    index: partial.index ?? 0,
    str: partial.str,
    x: partial.x,
    y: partial.y,
    width: partial.width ?? partial.str.length * fontSize * 0.5,
    height: fontSize,
    fontSize,
    angle: partial.angle ?? 0,
    direction: partial.direction ?? 'ltr',
    hasEOL: false,
    fontName: partial.fontName ?? 'g_d0_f1',
    fontFamily: partial.fontFamily ?? 'sans-serif',
    realFontName: partial.realFontName ?? '',
    bold: partial.bold ?? false,
    italic: partial.italic ?? false,
    transform: [fontSize, 0, 0, fontSize, partial.x, partial.y],
  };
}

async function pageOf(bytes: Uint8Array, pageNumber = 1) {
  const doc = await loadPdfDocument(toFile(bytes, 'x.pdf'));
  return doc.getPage(pageNumber);
}

async function items(bytes: Uint8Array, opts?: Parameters<typeof extractPageItems>[1]) {
  return extractPageItems(await pageOf(bytes), opts);
}

async function lines(bytes: Uint8Array): Promise<Line[]> {
  const page = await items(bytes);
  return layoutLines(page);
}

const texts = (ls: Line[]) => ls.map((l) => l.text);

async function tableOf(bytes: Uint8Array, pageNumber = 1) {
  const page = await extractPageItems(await pageOf(bytes, pageNumber));
  return detectTable(groupIntoLines(page.items));
}

/* ------------------------------------------------------------------ */
/* characters & fonts                                                  */
/* ------------------------------------------------------------------ */

describe('stripControlChars', () => {
  it('removes C0/C1 controls, U+FFFE/U+FFFF and lone surrogates, turns tabs/newlines into spaces', () => {
    expect(stripControlChars('a\u0001b\u0002c\u007Fd\u0085e￾f￿g')).toBe('abcdefg');
    expect(stripControlChars('x\uD800y')).toBe('xy');
    expect(stripControlChars('😀 ok')).toBe('😀 ok'); // valid pair kept
    expect(stripControlChars('a\tb\nc')).toBe('a b c');
  });
});

describe('font names', () => {
  it('detects bold/italic from real names (subset prefix stripped), never from loader ids', () => {
    expect(isBoldFontName('ABCDEF+Arial-BoldMT')).toBe(true);
    expect(isBoldFontName('Helvetica-Bold')).toBe(true);
    expect(isBoldFontName('Arial,BoldItalic')).toBe(true);
    expect(isItalicFontName('Arial,BoldItalic')).toBe(true);
    expect(isItalicFontName('Helvetica-Oblique')).toBe(true);
    expect(isBoldFontName('Helvetica')).toBe(false);
    expect(isBoldFontName('g_d0_f2')).toBe(false);
    expect(isItalicFontName('TimesNewRomanPSMT')).toBe(false);
  });

  it('maps real font names to installed families and never emits a loader id', () => {
    expect(fontFamilyForName('ABCDEF+Arial-BoldMT')).toBe('Arial');
    expect(fontFamilyForName('Helvetica-BoldOblique')).toBe('Arial');
    expect(fontFamilyForName('TimesNewRomanPSMT')).toBe('Times New Roman');
    expect(fontFamilyForName('Times-Roman')).toBe('Times New Roman');
    expect(fontFamilyForName('CourierNewPSMT')).toBe('Courier New');
    expect(fontFamilyForName('Calibri,Bold')).toBe('Calibri');
    expect(fontFamilyForName('DejaVuSans-Bold')).toBe('DejaVu Sans');
    expect(fontFamilyForName('g_d0_f1', 'serif')).toBe('Times New Roman');
    expect(fontFamilyForName('', 'monospace')).toBe('Courier New');
    expect(fontFamilyForName('', '')).toBe('Arial');
  });
});

/* ------------------------------------------------------------------ */
/* joinLine / groupIntoLines on synthetic items                        */
/* ------------------------------------------------------------------ */

describe('joinLine', () => {
  it('inserts a space only for a real gap: "Hel"+"lo" -> "Hello", words get exactly one space', () => {
    const line = makeLine([
      item({ str: 'Hel', x: 50, y: 700, width: 18 }),
      item({ str: 'lo', x: 68, y: 700, width: 11 }),
      item({ str: 'world', x: 82.5, y: 700, width: 30 }), // 3.5pt gap = 0.29em -> space
      item({ str: 'ly', x: 112, y: 700, width: 10 }), // -0.5pt kerning overlap -> same word
    ]);
    expect(line.text).toBe('Hello worldly');
  });

  it('a whitespace-only pdf.js item between two fragments forces a space; existing spaces are not doubled', () => {
    const line = makeLine([
      item({ str: 'This is', x: 50, y: 700, width: 32 }),
      item({ str: ' ', x: 82, y: 700, width: 3 }),
      item({ str: 'important', x: 85, y: 700, width: 50 }),
      item({ str: ' text', x: 135, y: 700, width: 25 }),
    ]);
    expect(line.text).toBe('This is important text');
    expect(line.items.map((i) => i.str)).toEqual(['This is', 'important', ' text']); // whitespace item dropped
  });

  it('CJK runs are never space-separated, Latin next to them still is', () => {
    const line = makeLine([
      item({ str: '日本語', x: 50, y: 700, width: 36 }),
      item({ str: 'のテキスト', x: 90, y: 700, width: 60 }), // 4pt gap would be a space for Latin
      item({ str: 'Latin', x: 200, y: 700, width: 30 }),
    ]);
    expect(line.text).toBe('日本語のテキスト Latin');
  });

  it('tabGapEm turns wide gaps into tabs (table-ish lines in DOCX) while narrow gaps stay spaces', () => {
    const line = makeLine([
      item({ str: 'Name', x: 60, y: 700, width: 30 }),
      item({ str: 'of', x: 94, y: 700, width: 12 }),
      item({ str: 'Qty', x: 220, y: 700, width: 20 }),
      item({ str: 'Price', x: 380, y: 700, width: 28 }),
    ]);
    expect(joinLine(line.items, { tabGapEm: 2 })).toBe('Name of\tQty\tPrice');
    expect(line.text).toBe('Name of Qty Price');
  });
});

describe('groupIntoLines', () => {
  it('sorts lines top-to-bottom and items left-to-right whatever the input order', () => {
    const ls = groupIntoLines([
      item({ str: 'third', x: 50, y: 128 }),
      item({ str: 'B', x: 100, y: 100 }),
      item({ str: 'second', x: 50, y: 114 }),
      item({ str: 'A', x: 50, y: 100 }),
    ]);
    expect(texts(ls)).toEqual(['A B', 'second', 'third']);
  });

  it('tolerance is relative to the font size: 11pt on 14pt leading stays separate, a 7pt superscript 4pt up joins', () => {
    const ls = groupIntoLines([
      item({ str: 'E = mc', x: 50, y: 700, fontSize: 12, width: 40 }),
      item({ str: '2', x: 90, y: 696, fontSize: 7, width: 4 }),
      item({ str: 'next', x: 50, y: 714, fontSize: 12 }),
      item({ str: 'tiny leading a', x: 50, y: 800, fontSize: 11 }),
      item({ str: 'tiny leading b', x: 50, y: 811, fontSize: 11 }),
    ]);
    expect(texts(ls)).toEqual(['E = mc2', 'next', 'tiny leading a', 'tiny leading b']);
  });

  it('compares against the running baseline, so ±2pt jitter inside one row never splits it', () => {
    const ls = groupIntoLines([
      item({ str: 'a', x: 50, y: 700 }),
      item({ str: 'b', x: 100, y: 702 }),
      item({ str: 'c', x: 150, y: 698 }),
      item({ str: 'd', x: 200, y: 703 }),
    ]);
    expect(texts(ls)).toEqual(['a b c d']);
  });

  it('rtl lines are read right-to-left with mirrored gaps; strings are not reversed', () => {
    const ls = groupIntoLines([
      item({ str: 'עולם', x: 300, y: 700, width: 30, direction: 'rtl' }),
      item({ str: 'שלום', x: 340, y: 700, width: 30, direction: 'rtl' }),
      item({ str: 'זה', x: 270, y: 700, width: 20, direction: 'rtl' }),
    ]);
    expect(ls).toHaveLength(1);
    expect(ls[0].direction).toBe('rtl');
    expect(ls[0].text).toBe('שלום עולם זה');
  });

  it('vertical (rotated) text is grouped along its own baseline and never merged with horizontal lines', () => {
    const ls = groupIntoLines([
      item({ str: 'body line', x: 50, y: 400 }),
      item({ str: 'margin', x: 20, y: 420, angle: -90 }),
      item({ str: 'text', x: 20, y: 380, angle: -90 }),
    ]);
    expect(texts(ls).sort()).toEqual(['body line', 'margin text']);
  });
});

/* ------------------------------------------------------------------ */
/* paragraphs / headings                                               */
/* ------------------------------------------------------------------ */

describe('paragraphs & headings', () => {
  const mk = (str: string, y: number, fontSize = 11) => makeLine([item({ str, x: 50, y, fontSize })]);

  it('groups lines by gap relative to the font size and separates on a size change', () => {
    const ls = [mk('Title', 80, 24), mk('a', 120), mk('b', 134), mk('c', 148), mk('d', 176), mk('e', 190)];
    const ps = paragraphs(ls);
    expect(ps.map((p) => p.lines.map((l) => l.text))).toEqual([['Title'], ['a', 'b', 'c'], ['d', 'e']]);
    expect(ps[0].headingLevel).toBe(1);
    expect(ps[1].headingLevel).toBe(0);
  });

  it('heading candidates are relative to the body size, not absolute points', () => {
    expect(dominantFontSize([mk('Large Print Title', 80, 28), ...LARGE_PRINT_BODY.map((l, i) => mk(l, 120 + i * 26, 18))])).toBe(18);
    expect(headingLevelFor(28, 18)).toBe(2); // 1.56x
    expect(headingLevelFor(18, 18)).toBe(0);
    expect(headingLevelFor(24, 11)).toBe(1);
    expect(headingLevelFor(16, 11)).toBe(2);
    expect(headingLevelFor(13.5, 11)).toBe(3);
  });

  it('a single-size document falls back to the legacy absolute thresholds ("Page N" at 24pt stays a heading)', () => {
    const ps = paragraphs([mk('Page 1', 80, 24)]);
    expect(ps[0].headingLevel).toBe(1);
    expect(paragraphs([mk('Body only', 80, 11)])[0].headingLevel).toBe(0);
    expect(headingLevelFor(24, 24, true)).toBe(1);
    expect(headingLevelFor(17, 17, true)).toBe(3);
  });
});

/* ------------------------------------------------------------------ */
/* tables on synthetic rows                                            */
/* ------------------------------------------------------------------ */

describe('detectTable (synthetic)', () => {
  const row = (y: number, cells: Array<[string, number, number?]>) =>
    makeLine(cells.map(([str, x, width]) => item({ str, x, y, width })));

  it('right-aligned numeric columns and centred headers form ONE band each; every value in exactly one cell', () => {
    const rows = [
      row(100, [['Item', 60, 30], ['Qty', 270, 20], ['Amount', 440, 45]]), // centred headers
      row(124, [['Apple', 60, 33], ['3', 294, 6], ['1.20', 476, 24]]),
      row(148, [['Banana', 60, 42], ['12', 288, 12], ['10.50', 470, 30]]),
      row(172, [['Cherry', 60, 40], ['700', 282, 18], ['1,234.99', 452, 48]]),
    ];
    const t = detectTable(rows)!;
    expect(t.rows).toEqual([
      ['Item', 'Qty', 'Amount'],
      ['Apple', '3', '1.20'],
      ['Banana', '12', '10.50'],
      ['Cherry', '700', '1,234.99'],
    ]);
    expect(t.columns).toHaveLength(3);
  });

  it('a 2-column key/value layout is a table', () => {
    const t = detectTable([
      row(100, [['Key', 60, 22], ['Value', 220, 32]]),
      row(124, [['Invoice', 60, 40], ['INV-1', 220, 32]]),
      row(148, [['Total', 60, 28], ['99.00', 220, 30]]),
    ])!;
    expect(t.rows).toEqual([['Key', 'Value'], ['Invoice', 'INV-1'], ['Total', '99.00']]);
  });

  it('prose (one band) and prose with a mid-line font change are NOT tables', () => {
    expect(detectTable([row(100, [['Quarterly report', 60, 90]]), row(124, [['Revenue grew.', 60, 70]]), row(148, [['Europe led.', 90, 60]])])).toBeNull();
    expect(
      detectTable([
        row(100, [['This is ', 50, 40], ['important', 90, 50], [' text', 140, 25]]),
        row(114, [['A second plain line', 50, 100]]),
        row(128, [['A third plain line', 50, 95]]),
      ]),
    ).toBeNull();
    expect(linesAsRows([row(100, [['only', 50, 20]]), row(114, [['two', 50, 18]])])).toEqual([['only'], ['two']]);
  });

  it('a spanning title row does not fuse the columns; it lands in one cell', () => {
    const rows = [
      row(80, [['Quarterly sales by product', 60, 300]]),
      row(100, [['Name', 60, 30], ['Qty', 220, 20], ['Price', 380, 28]]),
      row(124, [['Apple', 60, 33], ['3', 220, 6], ['1.20', 380, 24]]),
      row(148, [['Banana', 60, 42], ['12', 220, 12], ['0.50', 380, 24]]),
      row(172, [['Cherry', 60, 40], ['7', 220, 6], ['9.99', 380, 24]]),
      row(196, [['Date', 60, 26], ['Kiwi', 220, 26], ['0.10', 380, 24]]),
    ];
    const t = detectTable(rows)!;
    expect(t.columns).toHaveLength(3);
    expect(t.rows[0].filter(Boolean)).toEqual(['Quarterly sales by product']);
    expect(t.rows.slice(1)).toEqual([
      ['Name', 'Qty', 'Price'],
      ['Apple', '3', '1.20'],
      ['Banana', '12', '0.50'],
      ['Cherry', '7', '9.99'],
      ['Date', 'Kiwi', '0.10'],
    ]);
    const allCells = t.rows.flat().filter(Boolean);
    expect(allCells).toHaveLength(rows.reduce((n, r) => n + r.items.length, 0)); // each item exactly once
  });

  it('detectColumnBands falls back to a width estimate for zero-width items', () => {
    const bands = detectColumnBands([
      makeLine([item({ str: 'Name', x: 60, y: 100, width: 0 }), item({ str: 'Qty', x: 220, y: 100, width: 0 })]),
      makeLine([item({ str: 'Apple', x: 60, y: 124, width: 0 }), item({ str: '3', x: 220, y: 124, width: 0 })]),
    ]);
    expect(bands).toHaveLength(2);
  });
});

describe('parseNumberCell', () => {
  it('parses the usual numeric cell spellings', () => {
    expect(parseNumberCell('1,234.50')).toBe(1234.5);
    expect(parseNumberCell('1.234,50')).toBe(1234.5);
    expect(parseNumberCell('1 234,50')).toBe(1234.5);
    expect(parseNumberCell('-5')).toBe(-5);
    expect(parseNumberCell('+12')).toBe(12);
    expect(parseNumberCell('(12.5)')).toBe(-12.5);
    expect(parseNumberCell('45%')).toBe(45);
    expect(parseNumberCell('12 %')).toBe(12);
    expect(parseNumberCell('$1,200')).toBe(1200);
    expect(parseNumberCell('€ 3.50')).toBe(3.5);
    expect(parseNumberCell('3.50 €')).toBe(3.5);
    expect(parseNumberCell('-€5')).toBe(-5);
    expect(parseNumberCell('1,234')).toBe(1234);
    expect(parseNumberCell('0')).toBe(0);
    expect(parseNumberCell('0.5')).toBe(0.5);
  });

  it('keeps codes, dates, ambiguous and oversized values as text (null)', () => {
    for (const s of ['01001', '12345678901234567890', '2024-01-05', '1,2345', '1/2', 'abc', '', '-', '12a', 'INV-1', '1.2.3']) {
      expect(parseNumberCell(s), s).toBeNull();
    }
  });

  it('reports decimals / kind / currency for the Excel writer', () => {
    expect(parseNumberCellDetailed('1.20')).toMatchObject({ value: 1.2, decimals: 2, kind: 'number' });
    expect(parseNumberCellDetailed('45%')).toMatchObject({ value: 45, kind: 'percent' });
    expect(parseNumberCellDetailed('$1,200.00')).toMatchObject({ value: 1200, decimals: 2, kind: 'currency', currency: '$' });
    expect(parseNumberCellDetailed('(12.5)')).toMatchObject({ value: -12.5, negative: true });
  });
});

/* ------------------------------------------------------------------ */
/* pdf.js path: extractPageItems                                       */
/* ------------------------------------------------------------------ */

describe('extractPageItems (pdf.js)', () => {
  it('positions are in displayed page space with a top-left origin (offset MediaBox)', async () => {
    const page = await items(await offsetBoxTextPdf());
    // pdf-lib setCropBox(x, y, width, height) = [120 120 620 820]: 500 x 700 visible points
    expect(page.width).toBeCloseTo(500, 1);
    expect(page.height).toBeCloseTo(700, 1);
    const first = page.items.find((i) => i.str === 'Offset first line')!;
    expect(first.x).toBeCloseTo(160 - 120, 2);
    expect(first.y).toBeCloseTo(820 - 760, 2);
    expect(page.items.map((i) => i.y)).toEqual([60, 74, 88]);
  });

  it('/Rotate 90 page: x/y follow the displayed landscape page, fontSize is the real size, angle 0', async () => {
    const page = await items(await rotatedUprightPdf());
    expect(page.width).toBeCloseTo(A4[1], 1);
    expect(page.height).toBeCloseTo(A4[0], 1);
    const ys = page.items.map((i) => i.y);
    expect(ys).toEqual([100, 130, 160]);
    for (const it of page.items) {
      expect(it.x).toBeCloseTo(50, 5);
      expect(it.fontSize).toBeCloseTo(14, 5);
      expect(it.angle).toBe(0);
    }
  });

  it('keeps the pdf.js item index, generic font family and direction; strips control characters', async () => {
    const page = await items(await controlCharsPdf());
    expect(page.items.map((i) => i.str)).toEqual(['controlchar andtext', 'second line']);
    expect(page.items.map((i) => i.index)).toEqual([0, 1]);
    expect(page.items[0].direction).toBe('ltr');
    expect(page.items[0].fontFamily).toBe('sans-serif');
  });

  it('resolveFonts: real font names give bold/italic; without it fontName stays the loader id and flags are false', async () => {
    const plain = await items(await inlineBoldPdf());
    const bold = plain.items.find((i) => i.str === 'important')!;
    expect(bold.fontName).toMatch(/^g_d\d+_f\d+$/);
    expect(bold.realFontName).toBe('');
    expect(bold.bold).toBe(false);

    const resolved = await items(await inlineBoldPdf(), { resolveFonts: true });
    const b = resolved.items.find((i) => i.str === 'important')!;
    const n = resolved.items.find((i) => i.str === 'This is')!;
    expect(b.realFontName).toBe('Helvetica-Bold');
    expect(b.bold).toBe(true);
    expect(b.italic).toBe(false);
    expect(n.realFontName).toBe('Helvetica');
    expect(n.bold).toBe(false);
    expect(fontFamilyForName(b.realFontName, b.fontFamily)).toBe('Arial');
  });
});

/* ------------------------------------------------------------------ */
/* pdf.js path: lines / reading order                                  */
/* ------------------------------------------------------------------ */

describe('lines & reading order (pdf.js fixtures)', () => {
  it('11pt on 14pt leading: one line per PDF line, top-to-bottom, on both pages', async () => {
    const doc = await loadPdfDocument(toFile(await bodyTextPdf(2), 'x.pdf'));
    for (let p = 1; p <= 2; p++) {
      const page = await extractPageItems(await doc.getPage(p));
      expect(texts(layoutLines(page))).toEqual(bodyTextExpected(2)[p - 1]);
    }
  });

  it('10pt on 11pt leading (dense) still gives one line per PDF line', async () => {
    expect(texts(await lines(await tightLeadingPdf()))).toEqual(TIGHT_LINES);
  });

  it('a superscript stays on its line; the next 14pt-leading line does not join', async () => {
    const t = texts(await lines(await superscriptPdf()));
    expect(t).toHaveLength(2);
    expect(t[0]).toMatch(/^E = mc ?2$/);
    expect(t[1]).toBe('next line of text');
  });

  it('a word split across adjacent text objects stays one word; inline bold keeps single spaces', async () => {
    expect(texts(await lines(await splitWordPdf()))).toEqual(['Hello']);
    expect(texts(await lines(await inlineBoldPdf()))[0]).toBe('This is important text');
  });

  it('table cells of one row stay on one line separated by whitespace', async () => {
    const t = texts(await lines(await tableRowsPdf()));
    expect(t).toEqual(TABLE_ROWS.map((r) => r.join(' ')));
  });

  it('/Rotate 90 and /Rotate 270 pages with upright text: every visual line on its own, in order', async () => {
    expect(texts(await lines(await rotatedUprightPdf()))).toEqual(ROTATED_LINES);
    expect(texts(await lines(await rotated270Pdf()))).toEqual(ROTATED_270_LINES);
  });

  it('offset MediaBox/CropBox page: lines in reading order', async () => {
    expect(texts(await lines(await offsetBoxTextPdf()))).toEqual(['Offset first line', 'Offset second line', 'Offset third line']);
  });

  it('two-column page: the left column is read completely before the right column', async () => {
    const t = texts(await lines(await twoColumnPdf()));
    expect(t).toHaveLength(16);
    expect(t.slice(0, 8).every((l) => l.startsWith('Left column'))).toBe(true);
    expect(t.slice(8).every((l) => l.startsWith('Right column'))).toBe(true);
    expect(t[0]).toBe('Left column sentence number 1 runs up to the gutter');
    expect(t[15]).toBe('Right column sentence number 8 runs to the margin');
  });

  it('title + two columns + footer: title, left column, right column, footer', async () => {
    const t = texts(await lines(await columnsWithTitleFooterPdf()));
    expect(t).toEqual([COLUMNS.title, ...COLUMNS.left, ...COLUMNS.right, COLUMNS.footer]);
  });

  it('columns whose baselines do not line up are still read column by column', async () => {
    const t = texts(await lines(await staggeredColumnsPdf()));
    expect(t).toEqual([...COLUMNS.left, ...COLUMNS.right]);
  });

  it('detectColumns reports the block structure and leaves tables alone', async () => {
    const page = await items(await columnsWithTitleFooterPdf());
    const blocks = detectColumns(groupIntoLines(page.items), page.width);
    expect(blocks.map((b) => b.columns)).toEqual([1, 2, 1]);
    const table = await items(await makeTablePdf());
    expect(detectColumns(groupIntoLines(table.items), table.width).map((b) => b.columns)).toEqual([1]);
    expect(texts(orderLines(groupIntoLines(table.items), table.width))).toEqual(BASIC_ROWS.map((r) => r.join(' ')));
  });

  it('Hebrew: segments of an rtl line come out in logical order with single spaces', async () => {
    const t = texts(await lines(await hebrewPdf()));
    expect(t).toEqual([HEBREW_SENTENCE]);
  });

  it('CJK fragments are joined without spaces, Latin after them with one', async () => {
    expect(texts(await lines(await cjkSplitPdf()))).toEqual(['日本語のテキスト Latin']);
  });

  it('Cyrillic (glyph-name encoded) table rows survive intact', async () => {
    const { bytes, rows } = await cyrillicTablePdf();
    expect(texts(await lines(bytes))).toEqual(rows.map((r) => r.join(' ')));
  });
});

/* ------------------------------------------------------------------ */
/* pdf.js path: paragraphs & page text                                 */
/* ------------------------------------------------------------------ */

describe('paragraphs & page text (pdf.js fixtures)', () => {
  it('large-print page: only the 28pt title is a heading, the 18pt body is not', async () => {
    const ps = paragraphs(await lines(await largePrintPdf()));
    const headings = ps.filter((p) => p.headingLevel > 0).map((p) => p.text);
    expect(headings).toEqual(['Large Print Title']);
    expect(ps.flatMap((p) => p.lines.map((l) => l.text))).toEqual(['Large Print Title', ...LARGE_PRINT_BODY]);
  });

  it('mixed sizes: title (h1), sub-heading (h2), two body paragraphs split by the blank line', async () => {
    const ps = paragraphs(await lines(await mixedSizesPdf()));
    expect(ps.map((p) => [p.headingLevel, p.lines.map((l) => l.text)])).toEqual([
      [1, [MIXED.title]],
      [2, [MIXED.sub]],
      [0, MIXED.body1],
      [0, MIXED.body2],
    ]);
  });

  it('"Page N"-only pages (24pt, single size) keep their heading level 1', async () => {
    const ps = paragraphs(await lines(await makePdf({ pages: 1 })));
    expect(ps.map((p) => [p.headingLevel, p.text])).toEqual([[1, 'Page 1']]);
  });

  it('pageToText: lines in order, blank line between paragraphs, configurable separators', async () => {
    const page = await pageOf(await bodyTextPdf(1));
    const text = await pageToText(page);
    expect(text).toBe(['Title of page 1', '', ...bodyTextExpected(1)[0].slice(1)].join('\n'));
    const flat = await pageToText(page, { paragraphSeparator: '\n' });
    expect(flat.split('\n')).toEqual(bodyTextExpected(1)[0]);
    expect(textLines(await pageToText(await pageOf(await makePdf({ pages: 1, lines: ['first body line', 'second body line'] }))))).toEqual([
      'Page 1',
      'first body line',
      'second body line',
    ]);
  });

  it('itemsToText of a page without text is an empty string', async () => {
    const doc = await PDFDocumentEmpty();
    expect(itemsToText(await items(doc))).toBe('');
  });
});

async function PDFDocumentEmpty(): Promise<Uint8Array> {
  const { PDFDocument } = await import('pdf-lib');
  const doc = await PDFDocument.create();
  doc.addPage(A4);
  return doc.save();
}

/* ------------------------------------------------------------------ */
/* pdf.js path: tables                                                 */
/* ------------------------------------------------------------------ */

describe('detectTable (pdf.js fixtures)', () => {
  it('basic table: header first, rows top-to-bottom, 3 columns', async () => {
    expect((await tableOf(await makeTablePdf()))!.rows).toEqual(BASIC_ROWS);
  });

  it('rows 12pt apart (10pt text) stay separate; 13pt and 24pt leading unchanged', async () => {
    expect((await tableOf(await tablePdf([BASIC_ROWS], { rowStep: 12, fontSize: 10 })))!.rows).toEqual(BASIC_ROWS);
    expect((await tableOf(await tablePdf([BASIC_ROWS], { rowStep: 13, fontSize: 10 })))!.rows).toEqual(BASIC_ROWS);
    expect((await tableOf(await tablePdf([BASIC_ROWS], { rowStep: 9.5, fontSize: 8 })))!.rows).toEqual(BASIC_ROWS);
  });

  it('right-aligned number columns: exactly 3 columns, one cell per value, nothing duplicated', async () => {
    const table = [
      ['Item', 'Qty', 'Amount'],
      ['Apple', '3', '1.20'],
      ['Banana', '12', '10.50'],
      ['Cherry', '700', '1,234.99'],
    ];
    const t = (await tableOf(await tablePdf([table], { colX: [60, 300, 500], align: ['left', 'right', 'right'] })))!;
    expect(t.rows).toEqual(table);
    expect((await tableOf(await invoiceTablePdf()))!.rows).toEqual(INVOICE_ROWS);
  });

  it('a header indented by 6pt still shares the column of its body cells', async () => {
    expect((await tableOf(await indentedHeaderTablePdf()))!.rows).toEqual(INDENTED_HEADER_ROWS);
  });

  it('2-column key/value table keeps its two columns', async () => {
    const table = [
      ['Key', 'Value'],
      ['Invoice', 'INV-1'],
      ['Total', '99.00'],
    ];
    expect((await tableOf(await tablePdf([table])))!.rows).toEqual(table);
  });

  it('/Rotate 90 (landscape) table is read as displayed, not transposed; offset MediaBox handled', async () => {
    expect((await tableOf(await rotatedTablePdf(BASIC_ROWS)))!.rows).toEqual(BASIC_ROWS);
    expect((await tableOf(await offsetBoxTablePdf(BASIC_ROWS)))!.rows).toEqual(BASIC_ROWS);
  });

  it('prose pages are not tables: indented prose and "Page N" + lines fall back to one line per row', async () => {
    const prose = await items(await indentedProsePdf());
    const rows = groupIntoLines(prose.items);
    expect(detectTable(rows)).toBeNull();
    expect(linesAsRows(rows)).toEqual(INDENTED_PROSE.map(([, t]) => [t]));
    const plain = await items(await makePdf({ pages: 1, lines: ['first line', 'second line'] }));
    expect(detectTable(groupIntoLines(plain.items))).toBeNull();
    expect(unordered(linesAsRows(groupIntoLines(plain.items)))).toEqual(unordered([['Page 1'], ['first line'], ['second line']]));
  });

  it('numeric cells of the table are parseable for the Excel writer', async () => {
    const t = (await tableOf(await makeTablePdf()))!;
    expect(t.rows.slice(1).map((r) => [parseNumberCell(r[1]), parseNumberCell(r[2])])).toEqual([
      [3, 1.2],
      [12, 0.5],
      [7, 9.99],
    ]);
    expect(parseNumberCell(t.rows[0][1])).toBeNull();
  });
});

/* ------------------------------------------------------------------ */
/* pdfExtract.ts wrapper                                               */
/* ------------------------------------------------------------------ */

describe('extractTextFromPage (API-compatible wrapper)', () => {
  async function extract(bytes: Uint8Array) {
    const doc = await loadPdfDocument(toFile(bytes, 'x.pdf'));
    return extractTextFromPage(doc, 1);
  }

  it('plain page: x from the left, y = baseline from the TOP, width/height normalised, ids stable', async () => {
    const page = await pageOf(await makePdf({ pages: 1, lines: ['first body line'] }));
    const raw = await page.getTextContent();
    const list = await extract(await makePdf({ pages: 1, lines: ['first body line'] }));
    const title = list.find((i) => i.text === 'Page 1')!;
    expect(title.x).toBeCloseTo(50 / A4[0], 4);
    expect(title.y).toBeCloseTo(80 / A4[1], 4);
    expect(title.fontSize).toBeCloseTo(24, 5);
    expect(title.height).toBeCloseTo(24 / A4[1], 5);
    expect(title.width).toBeGreaterThan(0);
    expect(title.width).toBeLessThan(0.3);
    expect(title.fontName).toMatch(/^g_d\d+_f\d+$/);
    expect(title.transform).toEqual((raw.items[0] as any).transform);
    // id = index in textContent.items (pdf.js emits empty EOL items in between; those are skipped, not renumbered)
    const expectedIds = (raw.items as any[]).map((it, i) => (it.str?.trim() ? `text-1-${i}` : null)).filter(Boolean);
    expect(list.map((i) => i.id)).toEqual(expectedIds);
    expect(expectedIds).toHaveLength(2);
  });

  it('skips whitespace-only items and keeps non-Latin strings', async () => {
    const { PDFDocument, StandardFonts } = await import('pdf-lib');
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage(A4);
    page.drawText('   ', { x: 60, y: 700, size: 12, font });
    page.drawText('Café München 5 €', { x: 60, y: 650, size: 12, font });
    expect((await extract(await doc.save())).map((i) => i.text)).toEqual(['Café München 5 €']);
  });

  it('offset MediaBox: positions are relative to the visible page', async () => {
    const { PDFDocument, StandardFonts } = await import('pdf-lib');
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage(A4);
    page.setMediaBox(100, 100, A4[0], A4[1]);
    page.drawText('Offset', { x: 160, y: 100 + A4[1] - 80, size: 12, font });
    const [it] = await extract(await doc.save());
    expect(it.x).toBeCloseTo(60 / A4[0], 3);
    expect(it.y).toBeCloseTo(80 / A4[1], 3);
  });

  it('/Rotate 90: positions follow the displayed landscape page and fontSize is real, not ~0', async () => {
    const { PDFDocument, StandardFonts, degrees } = await import('pdf-lib');
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage(A4);
    page.setRotation(degrees(90));
    page.drawText('Rotated', { x: 80, y: 60, size: 12, font, rotate: degrees(90) });
    const [it] = await extract(await doc.save());
    expect(it.x).toBeCloseTo(60 / A4[1], 3);
    expect(it.y).toBeCloseTo(80 / A4[0], 3);
    expect(it.fontSize).toBeCloseTo(12, 5);
    expect(it.height).toBeCloseTo(12 / A4[0], 5);
  });

  it('optional resolveFonts adds realFontName/bold/italic without changing the other fields', async () => {
    const doc = await loadPdfDocument(toFile(await inlineBoldPdf(), 'x.pdf'));
    const plain = await extractTextFromPage(doc, 1);
    const rich = await extractTextFromPage(doc, 1, { resolveFonts: true });
    expect(plain.find((i) => i.text === 'important')!.realFontName).toBeUndefined();
    const b = rich.find((i) => i.text === 'important')!;
    expect(b).toMatchObject({ realFontName: 'Helvetica-Bold', bold: true, italic: false });
    expect(rich.map(({ realFontName, bold, italic, ...rest }) => rest)).toEqual(plain);
  });

  it('returns [] for a page number that does not exist (legacy behaviour kept)', async () => {
    const doc = await loadPdfDocument(toFile(await makePdf({ pages: 1 }), 'x.pdf'));
    expect(await extractTextFromPage(doc, 5)).toEqual([]);
  });
});
