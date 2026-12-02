/**
 * Adversarial review of app/lib/pdf/textLayout.ts (+ pdfExtract.ts): the cases the author's
 * suite (foundation-text-layout.test.ts) does not cover - odd-but-real PDFs, performance
 * sanity and the API the converters will actually port to.
 */
import { describe, it, expect } from 'vitest';
import { PDFDocument, PDFName, PDFNumber, StandardFonts, degrees } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import fs from 'node:fs';
import path from 'node:path';
import { loadPdfDocument } from '@/app/lib/pdf/pdfRender';
import { extractTextFromPage } from '@/app/lib/pdf/pdfExtract';
import {
  extractPageItems,
  groupIntoLines,
  makeLine,
  layoutLines,
  paragraphs,
  detectTable,
  detectColumnBands,
  linesAsRows,
  parseNumberCell,
  parseNumberCellDetailed,
  itemsToText,
  pageToText,
  fontFamilyForName,
  joinSeparators,
  joinLine,
  lineAcross,
  type TextItem,
  type Line,
} from '@/app/lib/pdf/textLayout';
import { makePdf, toFile, A4 } from '../helpers/fixtures';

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

const row = (y: number, cells: Array<[string, number, number?]>) =>
  makeLine(cells.map(([str, x, width]) => item({ str, x, y, width })));

async function pageOf(bytes: Uint8Array, pageNumber = 1) {
  const doc = await loadPdfDocument(toFile(bytes, 'x.pdf'));
  return doc.getPage(pageNumber);
}

async function itemsOf(bytes: Uint8Array, opts?: Parameters<typeof extractPageItems>[1], pageNumber = 1) {
  return extractPageItems(await pageOf(bytes, pageNumber), opts);
}

const texts = (ls: Line[]) => ls.map((l) => l.text);

/* ------------------------------------------------------------------ */
/* numbers                                                             */
/* ------------------------------------------------------------------ */

describe('parseNumberCell (review)', () => {
  it('a number with exactly three decimals is NOT a thousands group: 0.125 stays 0.125', () => {
    expect(parseNumberCell('0.125')).toBe(0.125);
    expect(parseNumberCell('3.142')).toBe(3.142);
    expect(parseNumberCell('2.500')).toBe(2.5);
    expect(parseNumberCellDetailed('2.500')).toMatchObject({ value: 2.5, decimals: 3 });
    // a lone dot-group is read the English way (consistent with "1,234" -> 1234); two groups or a
    // decimal comma make the European reading unambiguous
    expect(parseNumberCell('1.234')).toBe(1.234);
    expect(parseNumberCell('1.234.567')).toBe(1234567);
    expect(parseNumberCell('1.234,50')).toBe(1234.5);
  });

  it('decimal comma with one or two decimals is unambiguous (thousands groups have three digits)', () => {
    expect(parseNumberCell('1,5')).toBe(1.5);
    expect(parseNumberCell('12,50')).toBe(12.5);
    expect(parseNumberCell('3,50 €')).toBe(3.5);
    expect(parseNumberCellDetailed('12,50')).toMatchObject({ value: 12.5, decimals: 2 });
  });

  it('narrow / thin spaces used as thousands separators and a leading decimal point parse', () => {
    expect(parseNumberCell('1 234,50')).toBe(1234.5);
    expect(parseNumberCell('1 234')).toBe(1234);
    expect(parseNumberCell('.5')).toBe(0.5);
    expect(parseNumberCellDetailed('.50')).toMatchObject({ value: 0.5, decimals: 2 });
  });

  it('still refuses codes, dates, ranges and garbage', () => {
    for (const s of ['01001', '0125', '12345678901234567890', '2024-01-05', '1/2', 'abc', '', '-', '12a', 'INV-1', '1.2.3', '1,2345', '1,23,4', '12.', 'e5']) {
      expect(parseNumberCell(s), s).toBeNull();
    }
  });
});

/* ------------------------------------------------------------------ */
/* tables: mixed pages & prose false positives                         */
/* ------------------------------------------------------------------ */

describe('detectTable (review)', () => {
  it('an invoice page (address block above the line-item table) still yields the table rows', () => {
    // 6 prose rows span the table's gutters, so page-global gutters do not exist.
    const rows = [
      row(60, [['ACME Corporation Ltd, 1 Industrial Way, Springfield', 60, 280]]),
      row(74, [['Invoice INV-2024-0042 issued on 5 January 2024', 60, 260]]),
      row(88, [['Bill to: John Example, 22 Main Street, Shelbyville', 60, 270]]),
      row(102, [['Payment is due within 30 days of the invoice date.', 60, 265]]),
      row(116, [['Thank you for your business and your continued trust.', 60, 290]]),
      row(130, [['Questions? Call our support line any weekday morning.', 60, 285]]),
      row(170, [['Item', 60, 24], ['Qty', 300, 18], ['Amount', 480, 42]]),
      row(194, [['Apple', 60, 33], ['3', 312, 6], ['1.20', 498, 24]]),
      row(218, [['Banana', 60, 42], ['12', 306, 12], ['10.50', 492, 30]]),
      row(242, [['Cherry', 60, 40], ['700', 300, 18], ['1,234.99', 474, 48]]),
    ];
    const t = detectTable(rows);
    expect(t).not.toBeNull();
    expect(t!.rows.slice(6)).toEqual([
      ['Item', 'Qty', 'Amount'],
      ['Apple', '3', '1.20'],
      ['Banana', '12', '10.50'],
      ['Cherry', '700', '1,234.99'],
    ]);
    // prose rows keep their text in one cell, padded to the table width
    expect(t!.rows.slice(0, 6).map((r) => r.filter(Boolean))).toEqual(rows.slice(0, 6).map((r) => [r.text]));
    expect(t!.rows.every((r) => r.length === 3)).toBe(true);
  });

  it('ragged-right prose whose two longest lines end in a separate item is NOT a table', () => {
    // pdf.js splits lines into several items; the last word of the two long lines starts beyond
    // the end of every other line, which looks like an "empty gutter" to a coverage count.
    const rows = [
      row(100, [['The quick brown fox jumps over', 50, 170], ['the lazy', 224, 48]]),
      row(114, [['dog while the sun sets slowly behind the', 50, 220], ['hills far', 274, 50]]),
      row(128, [['away from here.', 50, 85]]),
      row(142, [['Another short line', 50, 100]]),
      row(156, [['and a longer one that reaches much further to the', 50, 262], ['right edge', 316, 58]]),
      row(170, [['than any other line on this page does', 50, 200]]),
      row(184, [['before ending.', 50, 75]]),
      row(198, [['The final paragraph is also made of a long line', 50, 250], ['indeed', 304, 36]]),
      row(212, [['and a short one.', 50, 85]]),
      row(226, [['Done.', 50, 30]]),
    ];
    expect(detectTable(rows)).toBeNull();
    expect(linesAsRows(rows).map((r) => r[0])).toEqual(rows.map((r) => r.text));
  });

  it('a table block followed by a totals block with different columns: every row keeps its cells', () => {
    const rows = [
      row(100, [['Item', 60, 24], ['Qty', 300, 18], ['Amount', 480, 42]]),
      row(124, [['Apple', 60, 33], ['3', 312, 6], ['1.20', 498, 24]]),
      row(148, [['Banana', 60, 42], ['12', 306, 12], ['10.50', 492, 30]]),
      row(190, [['Subtotal', 380, 50], ['11.70', 492, 30]]),
      row(214, [['VAT 20%', 380, 48], ['2.34', 498, 24]]),
      row(238, [['Total', 380, 30], ['14.04', 492, 30]]),
    ];
    const t = detectTable(rows)!;
    expect(t).not.toBeNull();
    const cells = t.rows.map((r) => r.filter(Boolean));
    expect(cells).toEqual([
      ['Item', 'Qty', 'Amount'],
      ['Apple', '3', '1.20'],
      ['Banana', '12', '10.50'],
      ['Subtotal', '11.70'],
      ['VAT 20%', '2.34'],
      ['Total', '14.04'],
    ]);
    // the amounts of the totals block sit in the SAME column as the amounts above them
    expect(t.rows[3].indexOf('11.70')).toBe(t.rows[1].indexOf('1.20'));
  });

  it('multi-word cells (word gaps inside a cell, gutters between cells) stay one cell each', () => {
    const rows = [
      row(100, [['Unit', 60, 24], ['price', 87, 30], ['Total', 300, 30], ['amount', 333, 42], ['Paid', 480, 26]]),
      row(124, [['New', 60, 22], ['York', 85, 26], ['1,200.00', 300, 50], ['yes', 480, 20]]),
      row(148, [['Los', 60, 20], ['Angeles', 83, 44], ['950.00', 300, 38], ['no', 480, 14]]),
    ];
    const t = detectTable(rows)!;
    expect(t.rows).toEqual([
      ['Unit price', 'Total amount', 'Paid'],
      ['New York', '1,200.00', 'yes'],
      ['Los Angeles', '950.00', 'no'],
    ]);
  });

  it('a row with a single filled cell inside the table (section row) does not end the block', () => {
    const rows = [
      row(100, [['Item', 60, 24], ['Qty', 300, 18]]),
      row(124, [['Fruit', 60, 30]]),
      row(148, [['Apple', 60, 33], ['3', 300, 6]]),
      row(172, [['Banana', 60, 42], ['12', 300, 12]]),
      row(196, [['Vegetables', 60, 60]]),
      row(220, [['Carrot', 60, 40], ['5', 300, 6]]),
    ];
    const t = detectTable(rows)!;
    expect(t.rows).toEqual([
      ['Item', 'Qty'],
      ['Fruit', ''],
      ['Apple', '3'],
      ['Banana', '12'],
      ['Vegetables', ''],
      ['Carrot', '5'],
    ]);
  });

  it('empty input and single-row input never throw', () => {
    expect(detectTable([])).toBeNull();
    expect(detectColumnBands([])).toEqual([]);
    expect(detectTable([row(100, [['a', 50, 10], ['b', 300, 10]])])).toBeNull();
    expect(linesAsRows([])).toEqual([]);
    expect(groupIntoLines([])).toEqual([]);
    expect(paragraphs([])).toEqual([]);
    expect(itemsToText({ width: 595, height: 842, items: [] })).toBe('');
  });
});

/* ------------------------------------------------------------------ */
/* rotation that is NOT /Rotate: landscape text on a portrait page      */
/* ------------------------------------------------------------------ */

async function sidewaysTextPdf(rotation: 90 | 270, lines: string[]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage(A4);
  lines.forEach((line, i) => {
    if (rotation === 90) {
      // reads bottom-to-top in the viewer; later lines further right
      page.drawText(line, { x: 100 + i * 30, y: 50, size: 14, font, rotate: degrees(90) });
    } else {
      // reads top-to-bottom in the viewer; later lines further LEFT
      page.drawText(line, { x: 500 - i * 30, y: 790, size: 14, font, rotate: degrees(270) });
    }
  });
  return doc.save();
}

describe('sideways text without /Rotate (scanner / print-driver output)', () => {
  const LINES = ['Sideways line one', 'Sideways line two', 'Sideways line three', 'Sideways line four'];

  it('lines rotated 90 degrees are returned in visual reading order (not by their mean y)', async () => {
    const page = await itemsOf(await sidewaysTextPdf(90, LINES));
    expect(page.items.every((it) => Math.abs(Math.abs(it.angle) - 90) < 0.01)).toBe(true);
    expect(texts(layoutLines(page))).toEqual(LINES);
    expect(itemsToText(page, { paragraphSeparator: '\n' }).split('\n')).toEqual(LINES);
  });

  it('lines rotated 270 degrees too', async () => {
    const page = await itemsOf(await sidewaysTextPdf(270, LINES));
    expect(texts(layoutLines(page))).toEqual(LINES);
  });

  it('paragraphs of sideways text group by the gap along the rotated axis', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage(A4);
    ['p1 line a', 'p1 line b'].forEach((l, i) => page.drawText(l, { x: 100 + i * 14, y: 50, size: 11, font, rotate: degrees(90) }));
    ['p2 line a', 'p2 line b'].forEach((l, i) => page.drawText(l, { x: 160 + i * 14, y: 50, size: 11, font, rotate: degrees(90) }));
    const ps = paragraphs(layoutLines(await itemsOf(await doc.save())));
    expect(ps.map((p) => p.lines.map((l) => l.text))).toEqual([['p1 line a', 'p1 line b'], ['p2 line a', 'p2 line b']]);
  });

  it('/Rotate 90 page whose text was NOT counter-rotated (rotate tool output): lines stay separate and in order', async () => {
    // In displayed space every item shares one y (the verifier2 pitfall); grouping must follow the
    // items' own angle. The legacy y-tolerance grouping in the un-adopted converters collapses this.
    const bytes = await makePdf({ pages: 1, rotations: [90], lines: ['sideways one', 'sideways two', 'sideways three'] });
    const page = await itemsOf(bytes);
    expect(new Set(page.items.map((it) => Math.round(it.y))).size).toBe(1);
    expect(texts(layoutLines(page))).toEqual(['Page 1', 'sideways one', 'sideways two', 'sideways three']);
    expect(await pageToText(await pageOf(bytes), { paragraphSeparator: '\n' })).toBe(['Page 1', 'sideways one', 'sideways two', 'sideways three'].join('\n'));
  });

  it('upside-down text (180 degrees) is one bucket whatever the sign of the angle, and reads in order', () => {
    const ls = groupIntoLines([
      item({ str: 'first', x: 300, y: 500, angle: 180, width: 30 }),
      item({ str: 'line', x: 266, y: 500, angle: -180, width: 24 }),
      item({ str: 'second', x: 300, y: 486, angle: 180, width: 36 }),
    ]);
    expect(texts(ls)).toEqual(['first line', 'second']);
  });
});

/* ------------------------------------------------------------------ */
/* page-tree oddities                                                  */
/* ------------------------------------------------------------------ */

async function inheritedAttrsPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage(A4);
  page.drawText('Inherited', { x: 80, y: 60, size: 12, font, rotate: degrees(90) });
  // Move /Rotate and /MediaBox up to the /Pages root so the page inherits them.
  const pagesRoot = doc.catalog.lookup(PDFName.of('Pages')) as any;
  pagesRoot.set(PDFName.of('Rotate'), PDFNumber.of(90));
  pagesRoot.set(PDFName.of('MediaBox'), page.node.get(PDFName.of('MediaBox'))!);
  page.node.delete(PDFName.of('MediaBox'));
  return doc.save({ useObjectStreams: false });
}

describe('page tree oddities', () => {
  it('/Rotate and /MediaBox inherited from the /Pages node are honoured', async () => {
    const page = await itemsOf(await inheritedAttrsPdf());
    expect(page.width).toBeCloseTo(A4[1], 1);
    expect(page.height).toBeCloseTo(A4[0], 1);
    const [it] = page.items;
    expect(it.str).toBe('Inherited');
    expect(it.x).toBeCloseTo(60, 3);
    expect(it.y).toBeCloseTo(80, 3);
    expect(it.angle).toBe(0);
    const [ex] = await extractTextFromPage(await loadPdfDocument(toFile(await inheritedAttrsPdf(), 'x.pdf')), 1);
    expect(ex.x).toBeCloseTo(60 / A4[1], 3);
    expect(ex.y).toBeCloseTo(80 / A4[0], 3);
  });

  it('offset MediaBox AND /Rotate 90 together', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage(A4);
    page.setMediaBox(100, 200, A4[0], A4[1]);
    page.setRotation(degrees(90));
    // user-space point (100+80, 200+60) -> displayed (60, 80) on the landscape page
    page.drawText('Both', { x: 180, y: 260, size: 12, font, rotate: degrees(90) });
    const items = await itemsOf(await doc.save());
    expect(items.width).toBeCloseTo(A4[1], 1);
    expect(items.items[0].x).toBeCloseTo(60, 3);
    expect(items.items[0].y).toBeCloseTo(80, 3);
    expect(items.items[0].fontSize).toBeCloseTo(12, 5);
  });

  it('a classic (non object-stream) file and a 1-page document behave the same', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage(A4);
    page.drawText('Classic xref', { x: 50, y: 700, size: 12, font });
    const bytes = await doc.save({ useObjectStreams: false });
    expect(await pageToText(await pageOf(bytes))).toBe('Classic xref');
  });

  it('a page without any content stream and a page with only whitespace both give no text', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    doc.addPage(A4);
    doc.addPage(A4).drawText('   ', { x: 50, y: 700, size: 12, font });
    const bytes = await doc.save();
    expect(await pageToText(await pageOf(bytes, 1))).toBe('');
    expect(await pageToText(await pageOf(bytes, 2))).toBe('');
    const ws = await itemsOf(bytes, undefined, 2);
    expect(ws.items.every((it) => !it.str.trim())).toBe(true);
    expect(groupIntoLines(ws.items)).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/* fonts: embedded subset TrueType via fontkit                          */
/* ------------------------------------------------------------------ */

async function embeddedFontsPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const dir = path.join(process.cwd(), 'node_modules/dejavu-fonts-ttf/ttf');
  const regular = await doc.embedFont(fs.readFileSync(path.join(dir, 'DejaVuSans.ttf')), { subset: true });
  const bold = await doc.embedFont(fs.readFileSync(path.join(dir, 'DejaVuSans-Bold.ttf')), { subset: true });
  const oblique = await doc.embedFont(fs.readFileSync(path.join(dir, 'DejaVuSans-Oblique.ttf')), { subset: true });
  const page = doc.addPage(A4);
  page.drawText('Regular Ünïcode', { x: 50, y: 700, size: 12, font: regular });
  page.drawText('Bold', { x: 200, y: 700, size: 12, font: bold });
  page.drawText('Oblique', { x: 260, y: 700, size: 12, font: oblique });
  return doc.save();
}

describe('resolveFonts on embedded subset TrueType fonts', () => {
  it('detects bold / oblique from the real names of embedded TrueType subsets, family stays clean', async () => {
    // pdf-lib names embedded fonts "DejaVuSans-Bold-NNNN" (random suffix, no ABCDEF+ prefix)
    const page = await itemsOf(await embeddedFontsPdf(), { resolveFonts: true });
    const by = (s: string) => page.items.find((it) => it.str.includes(s))!;
    expect(by('Regular').realFontName).toMatch(/^DejaVuSans(-\d+)?$/);
    expect(by('Regular').bold).toBe(false);
    expect(by('Regular').fontFamily).toBe('sans-serif');
    expect(by('Bold').realFontName).toMatch(/^DejaVuSans-Bold(-\d+)?$/);
    expect(by('Bold').bold).toBe(true);
    expect(by('Oblique').realFontName).toMatch(/^DejaVuSans-Oblique(-\d+)?$/);
    expect(by('Oblique').italic).toBe(true);
    expect(page.items.every((it) => !/^[A-Z]{6}\+/.test(it.realFontName))).toBe(true);
    expect(fontFamilyForName(by('Bold').realFontName, by('Bold').fontFamily)).toBe('DejaVu Sans');
    expect(by('Regular').str).toBe('Regular Ünïcode');
  });
});

/* ------------------------------------------------------------------ */
/* performance sanity                                                  */
/* ------------------------------------------------------------------ */

describe('performance sanity', () => {
  it('a 20 000-item page (2 000 lines) lays out, paragraphs and table-detects in well under a few seconds', () => {
    const items: TextItem[] = [];
    let idx = 0;
    for (let l = 0; l < 2000; l++) {
      const y = 20 + l * 12;
      let x = 40;
      for (let w = 0; w < 10; w++) {
        const str = `w${l}_${w}`;
        const width = str.length * 5;
        items.push(item({ index: idx++, str, x, y, width, fontSize: 10 }));
        x += width + 3 + (w % 3);
      }
    }
    const t0 = Date.now();
    const lines = layoutLines({ width: 595, height: 24100, items });
    expect(lines).toHaveLength(2000);
    expect(lines[0].text.startsWith('w0_0 w0_1')).toBe(true);
    const paras = paragraphs(lines);
    expect(paras.length).toBeGreaterThan(0);
    const table = detectTable(groupIntoLines(items));
    expect(table).toBeNull();
    const elapsed = Date.now() - t0;
    expect(elapsed).toBeLessThan(5000);
  });

  it('a 2 000-row narrow table does not make the column detector quadratic', () => {
    const items: TextItem[] = [];
    for (let r = 0; r < 2000; r++) {
      const y = 20 + r * 12;
      items.push(item({ index: r * 3, str: `Item${r}`, x: 60, y, width: 40, fontSize: 10 }));
      items.push(item({ index: r * 3 + 1, str: String(r), x: 300, y, width: 20, fontSize: 10 }));
      items.push(item({ index: r * 3 + 2, str: (r * 1.5).toFixed(2), x: 500, y, width: 30, fontSize: 10 }));
    }
    const t0 = Date.now();
    const lines = layoutLines({ width: 595, height: 24100, items });
    expect(lines).toHaveLength(2000);
    expect(lines[0].text).toBe('Item0 0 0.00');
    expect(Date.now() - t0).toBeLessThan(2000);
    const t1 = Date.now();
    const table = detectTable(groupIntoLines(items))!;
    expect(table.rows).toHaveLength(2000);
    expect(table.rows[1999]).toEqual(['Item1999', '1999', '2998.50']);
    expect(Date.now() - t1).toBeLessThan(3000);
  });

  it('a 150 000-item page does not blow the stack (Math.min/max spread) and keeps one font size', () => {
    const items: TextItem[] = [];
    for (let i = 0; i < 150_000; i++) items.push(item({ index: i, str: 'x', x: 40 + (i % 100) * 5, y: 20 + Math.floor(i / 100) * 12, width: 4, fontSize: 10 }));
    const lines = groupIntoLines(items);
    expect(lines).toHaveLength(1500);
    const paras = paragraphs(lines);
    expect(paras.length).toBeGreaterThan(0);
    expect(paras[0].headingLevel).toBe(0);
  });
});

/* ------------------------------------------------------------------ */
/* API ergonomics for the DOCX / HTML / Markdown ports                  */
/* ------------------------------------------------------------------ */

describe('joinSeparators (the rule the styled converters build runs with)', () => {
  it('sep[i] + str reproduces joinLine for word gaps, glued fragments, whitespace items and CJK', () => {
    const line = makeLine([
      item({ str: 'Hel', x: 50, y: 700, width: 18 }),
      item({ str: 'lo', x: 68, y: 700, width: 11, bold: true }),
      item({ str: ' ', x: 79, y: 700, width: 3 }),
      item({ str: 'world', x: 82, y: 700, width: 30 }),
      item({ str: '日本', x: 120, y: 700, width: 24 }),
      item({ str: '語', x: 144, y: 700, width: 12 }),
    ]);
    const seps = joinSeparators(line.items);
    expect(seps).toEqual(['', '', ' ', ' ', '']);
    expect(line.items.map((it, i) => seps[i] + it.str).join('')).toBe(line.text);
    expect(line.text).toBe('Hello world 日本語');
    // a tab for wide gaps, and the text form agrees
    const tabbed = makeLine([
      item({ str: 'Name', x: 60, y: 700, width: 30 }),
      item({ str: 'of', x: 94, y: 700, width: 12 }),
      item({ str: 'Qty', x: 220, y: 700, width: 20 }),
    ]);
    expect(joinSeparators(tabbed.items, { tabGapEm: 2 })).toEqual(['', ' ', '\t']);
    expect(joinLine(tabbed.items, { tabGapEm: 2 })).toBe('Name of\tQty');
    expect(joinSeparators([])).toEqual([]);
  });

  it('a styled port keeps the separator outside the style markers and never doubles spaces', () => {
    const line = makeLine([
      item({ str: 'This is', x: 50, y: 700, width: 36 }),
      item({ str: 'very', x: 90, y: 700, width: 22, bold: true }),
      item({ str: 'important', x: 116, y: 700, width: 50, bold: true }),
      item({ str: ' text', x: 166, y: 700, width: 25 }),
    ]);
    const seps = joinSeparators(line.items);
    // merge adjacent items of one style, then wrap - the pattern notesForToolAgents prescribes
    const runs: Array<{ bold: boolean; text: string }> = [];
    line.items.forEach((it, i) => {
      const last = runs[runs.length - 1];
      if (last && last.bold === it.bold) last.text += seps[i] + it.str;
      else {
        if (last) last.text += seps[i];
        runs.push({ bold: it.bold, text: it.str });
      }
    });
    const md = runs.map((r) => (r.bold ? `**${r.text.trim()}**` : r.text)).join('');
    expect(md).toBe('This is **very important** text');
  });
});

describe('lineAcross', () => {
  it('is y for horizontal lines, -x for lines reading downwards, x for lines reading upwards', () => {
    expect(lineAcross({ x: 100, y: 200, angle: 0 })).toBeCloseTo(200);
    expect(lineAcross({ x: 100, y: 200, angle: 90 })).toBeCloseTo(-100);
    expect(lineAcross({ x: 100, y: 200, angle: -90 })).toBeCloseTo(100);
    expect(lineAcross({ x: 100, y: 200, angle: 180 })).toBeCloseTo(-200);
  });
});

/* ------------------------------------------------------------------ */
/* pdf.js quirks                                                       */
/* ------------------------------------------------------------------ */

describe('pdf.js quirks', () => {
  it('extractPageItems and extractTextFromPage agree on count, ids and order for a 3-page document', async () => {
    const bytes = await makePdf({ pages: 3, lines: ['body one', 'body two'] });
    const doc = await loadPdfDocument(toFile(bytes, 'x.pdf'));
    for (let p = 1; p <= 3; p++) {
      const page = await extractPageItems(await doc.getPage(p), { keepWhitespace: false });
      const legacy = await extractTextFromPage(doc, p);
      expect(legacy.map((e) => e.id)).toEqual(page.items.map((it) => `text-${p}-${it.index}`));
      expect(legacy.map((e) => e.text)).toEqual([`Page ${p}`, 'body one', 'body two']);
    }
  });
});
