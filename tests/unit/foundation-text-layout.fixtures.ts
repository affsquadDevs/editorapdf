/**
 * Fixture builders for the text-layout foundation tests (tests/unit/foundation-text-layout.test.ts).
 * Not a test file. Builds on the convert-b / convert-c fixtures so the foundation is
 * exercised with exactly the documents the converter tests use.
 */
import { PDFDocument, StandardFonts, degrees } from 'pdf-lib';
import { A4 } from '../helpers/fixtures';
import { unicodeItemsPdf } from './convert-b.fixtures';

export { A4 };

/** 10pt body text on 11pt leading (dense statement / invoice body). */
export const TIGHT_LINES = [
  'Tight line one of a dense statement',
  'Tight line two of a dense statement',
  'Tight line three of a dense statement',
  'Tight line four of a dense statement',
  'Tight line five of a dense statement',
];
export async function tightLeadingPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage(A4);
  TIGHT_LINES.forEach((line, i) => page.drawText(line, { x: 50, y: 760 - i * 11, size: 10, font }));
  return doc.save();
}

/**
 * /Rotate 270 page whose text is drawn rotated so it reads upright in a viewer.
 * With /Rotate 270 the user-space +x axis points UP on the displayed page, so later
 * lines (further down on screen) need a smaller user-space x.
 */
export const ROTATED_270_LINES = ['Two-seventy line one', 'Two-seventy line two', 'Two-seventy line three'];
export async function rotated270Pdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage(A4);
  page.setRotation(degrees(270));
  ROTATED_270_LINES.forEach((line, i) => {
    page.drawText(line, { x: 500 - i * 30, y: 790, size: 14, font, rotate: degrees(270) });
  });
  return doc.save();
}

/** 28pt title, 16pt sub-heading, 11pt body on 14pt leading, an inline bold word, a second paragraph. */
export const MIXED = {
  title: 'Annual Report',
  sub: 'Financial highlights',
  body1: ['Revenue grew in every region during the year,', 'driven by strong demand in Europe.'],
  body2: ['Costs were kept under control, and the', 'operating margin improved slightly.'],
};
export async function mixedSizesPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const page = doc.addPage(A4);
  page.drawText(MIXED.title, { x: 50, y: 780, size: 28, font: bold });
  page.drawText(MIXED.sub, { x: 50, y: 740, size: 16, font: bold });
  MIXED.body1.forEach((l, i) => page.drawText(l, { x: 50, y: 712 - i * 14, size: 11, font }));
  // second paragraph after a blank line (28pt gap)
  MIXED.body2.forEach((l, i) => page.drawText(l, { x: 50, y: 670 - i * 14, size: 11, font }));
  return doc.save();
}

/** Full-width title, then two columns of 10pt text, then a full-width footer line. */
export const COLUMNS = {
  title: 'A title that spans the whole width of the page from edge to edge',
  left: Array.from({ length: 6 }, (_, i) => `Left column sentence number ${i + 1} runs up to the gutter`),
  right: Array.from({ length: 6 }, (_, i) => `Right column sentence number ${i + 1} runs to the margin`),
  footer: 'Footer caption that again spans the full width of the page below both columns',
};
export async function columnsWithTitleFooterPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage(A4);
  page.drawText(COLUMNS.title, { x: 40, y: 800, size: 12, font });
  // columns written alternately so content-stream order cannot be used
  for (let i = 0; i < 6; i++) {
    page.drawText(COLUMNS.left[i], { x: 40, y: 760 - i * 14, size: 10, font });
    page.drawText(COLUMNS.right[i], { x: 310, y: 760 - i * 14, size: 10, font });
  }
  page.drawText(COLUMNS.footer, { x: 40, y: 640, size: 10, font });
  return doc.save();
}

/** Two columns whose baselines do NOT line up (right column offset by half a line). */
export async function staggeredColumnsPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage(A4);
  for (let i = 0; i < 6; i++) {
    page.drawText(COLUMNS.left[i], { x: 40, y: 760 - i * 14, size: 10, font });
    page.drawText(COLUMNS.right[i], { x: 310, y: 753 - i * 14, size: 10, font });
  }
  return doc.save();
}

/** Table whose header cells are indented by 6pt relative to the body cells (padded header). */
export const INDENTED_HEADER_ROWS = [
  ['Name', 'Qty', 'Price'],
  ['Apple', '3', '1.20'],
  ['Banana', '12', '0.50'],
];
export async function indentedHeaderTablePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage(A4);
  INDENTED_HEADER_ROWS.forEach((row, r) => {
    row.forEach((cell, c) => {
      const indent = r === 0 ? 6 : 0;
      page.drawText(cell, { x: 60 + c * 160 + indent, y: 760 - r * 24, size: 12, font });
    });
  });
  return doc.save();
}

/** Prose with three indent levels (heading / paragraph / bullet): NOT a table. */
export const INDENTED_PROSE: Array<[number, string]> = [
  [60, 'Quarterly report'],
  [60, 'Revenue grew in every region.'],
  [90, 'Europe was the strongest market.'],
  [120, 'Germany led the growth.'],
  [60, 'Outlook remains positive.'],
];
export async function indentedProsePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage(A4);
  INDENTED_PROSE.forEach(([x, text], i) => page.drawText(text, { x, y: 760 - i * 24, size: 12, font }));
  return doc.save();
}

/** Centred header cells above right-aligned numbers (the classic invoice layout). */
export const INVOICE_ROWS = [
  ['Item', 'Qty', 'Amount'],
  ['Apple', '3', '1.20'],
  ['Banana', '12', '10.50'],
  ['Cherry', '700', '1,234.99'],
];
export async function invoiceTablePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage(A4);
  const rightEdge = [0, 300, 500];
  INVOICE_ROWS.forEach((row, r) => {
    row.forEach((cell, c) => {
      const w = font.widthOfTextAtSize(cell, 12);
      let x: number;
      if (c === 0) x = 60;
      else if (r === 0) x = rightEdge[c] - 40 - w / 2; // centred over an 80pt column
      else x = rightEdge[c] - w; // right-aligned
      page.drawText(cell, { x, y: 760 - r * 24, size: 12, font });
    });
  });
  return doc.save();
}

/* ---- Unicode fixtures (ToUnicode-mapped Helvetica, see convert-b.fixtures) ---- */

/**
 * Hebrew sentence "שלום עולם זה משפט" drawn as separate words, the way a PDF stores RTL text:
 * glyphs in VISUAL order, the first logical word at the RIGHT. pdf.js runs its bidi pass on
 * every item, so each item's `str` is in logical order with dir 'rtl'.
 */
export const HEBREW_WORDS = ['שלום', 'עולם', 'זה', 'משפט'];
export const HEBREW_SENTENCE = HEBREW_WORDS.join(' ');
export async function hebrewPdf(): Promise<Uint8Array> {
  const visual = (w: string) => Array.from(w).reverse().join('');
  // right-to-left placement: first word rightmost
  let x = 400;
  const items = HEBREW_WORDS.map((w) => {
    // Stand-in glyph widths are unknown (WinAnsi codes), so reserve 1em per glyph: that
    // over-estimates, which only widens the word gaps.
    const width = w.length * 12;
    x -= width;
    const item = { text: visual(w), x, y: 700, size: 12 };
    x -= 8; // word gap
    return item;
  });
  return unicodeItemsPdf(items);
}

/** A line with C0 control characters and U+FFFF inside the text (broken ToUnicode map). */
export async function controlCharsPdf(): Promise<Uint8Array> {
  return unicodeItemsPdf([
    { text: 'control\u0001\u0002char and￿text', x: 50, y: 700, size: 12 },
    { text: 'second line', x: 50, y: 676, size: 12 },
  ]);
}

/** CJK text split into two directly adjacent items (font-fallback segments printed by Chrome). */
export async function cjkSplitPdf(): Promise<Uint8Array> {
  // The stand-in font maps the first three distinct characters to codes 0x21-0x23, i.e. the
  // Helvetica glyphs ! " # (278 + 355 + 556 = 1189 units), so the first item is 14.268pt wide
  // at 12pt and the second one is placed flush against it (gap 0, like Chrome's output).
  return unicodeItemsPdf([
    { text: '日本語', x: 50, y: 700, size: 12 },
    { text: 'のテキスト', x: 50 + 14.268, y: 700, size: 12 },
    { text: 'Latin', x: 200, y: 700, size: 12 },
  ]);
}
