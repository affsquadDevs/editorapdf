/**
 * Fixtures + parsers shared by the convert-c group tests
 * (pdf-to-excel, pdf-to-csv, pdf-to-pptx). Not a test file itself.
 */
import { PDFDocument, PDFName, PDFHexString, StandardFonts, degrees, rgb } from 'pdf-lib';

export const A4: [number, number] = [595.28, 841.89];

export const BASIC_ROWS: string[][] = [
  ['Name', 'Qty', 'Price'],
  ['Apple', '3', '1.20'],
  ['Banana', '12', '0.50'],
  ['Cherry', '7', '9.99'],
];

export interface TableLayout {
  /** x of every column: left edge for 'left' columns, right edge for 'right' columns. */
  colX?: number[];
  align?: Array<'left' | 'right'>;
  /** Distance between two baselines in pt. */
  rowStep?: number;
  fontSize?: number;
  startY?: number;
  size?: [number, number];
}

/** One or more pages, each holding one table drawn cell by cell. */
export async function tablePdf(pagesRows: string[][][], layout: TableLayout = {}): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const size = layout.size ?? A4;
  const fontSize = layout.fontSize ?? 12;
  const rowStep = layout.rowStep ?? 24;
  const startY = layout.startY ?? size[1] - 80;
  for (const rows of pagesRows) {
    const page = doc.addPage(size);
    rows.forEach((row, r) => {
      row.forEach((cell, c) => {
        if (!cell) return;
        const anchor = layout.colX?.[c] ?? 60 + c * 160;
        const x = layout.align?.[c] === 'right' ? anchor - font.widthOfTextAtSize(cell, fontSize) : anchor;
        page.drawText(cell, { x, y: startY - r * rowStep, size: fontSize, font });
      });
    });
  }
  return doc.save();
}

/**
 * A4 portrait page with /Rotate 90 (shown as landscape). The text is drawn rotated so that the
 * table reads normally, left-to-right / top-to-bottom, in any viewer.
 */
export async function rotatedTablePdf(rows: string[][]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage(A4);
  page.setRotation(degrees(90));
  // Displayed page is 841.89 wide x 595.28 tall. /Rotate 90 = clockwise, so
  // display-right == user +y and display-down == user +x.
  rows.forEach((row, r) => {
    row.forEach((cell, c) => {
      const displayX = 60 + c * 200;
      const displayYFromTop = 80 + r * 30;
      page.drawText(cell, { x: displayYFromTop, y: displayX, size: 12, font, rotate: degrees(90) });
    });
  });
  return doc.save();
}

/** Table on a page whose MediaBox origin is (100,100). */
export async function offsetBoxTablePdf(rows: string[][]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage(A4);
  page.setMediaBox(100, 100, A4[0], A4[1]);
  rows.forEach((row, r) => {
    row.forEach((cell, c) => {
      page.drawText(cell, { x: 100 + 60 + c * 160, y: 100 + 760 - r * 24, size: 12, font });
    });
  });
  return doc.save();
}

/** Page without any text (what a scan looks like to a text extractor). */
export async function textlessPdf(pages = 1): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) {
    const page = doc.addPage(A4);
    page.drawRectangle({ x: 100, y: 400, width: 200, height: 100, color: rgb(0.8, 0.1, 0.1) });
  }
  return doc.save();
}

/**
 * Cyrillic table without an embedded font file: a Type1 font whose /Differences encoding maps
 * single bytes to Adobe Cyrillic glyph names. pdf.js resolves the glyph names to Unicode.
 * Rows: [Товар, Кол, Цена] / [Вода, 3, 1.20] / [Сок, 12, 0.50]
 */
export async function cyrillicTablePdf(): Promise<{ bytes: Uint8Array; rows: string[][] }> {
  const glyphs: Array<[string, string]> = [
    ['Т', 'afii10036'], ['о', 'afii10080'], ['в', 'afii10067'], ['а', 'afii10065'], ['р', 'afii10082'],
    ['К', 'afii10028'], ['л', 'afii10077'], ['Ц', 'afii10040'], ['е', 'afii10070'], ['н', 'afii10079'],
    ['В', 'afii10019'], ['д', 'afii10069'], ['С', 'afii10035'], ['к', 'afii10076'],
  ];
  const codeOf = new Map<string, number>();
  glyphs.forEach(([ch], i) => codeOf.set(ch, 0xc0 + i));
  const rows = [
    ['Товар', 'Кол', 'Цена'],
    ['Вода', '3', '1.20'],
    ['Сок', '12', '0.50'],
  ];
  const doc = await PDFDocument.create();
  const ctx = doc.context;
  const page = doc.addPage(A4);
  const differences: any[] = [0xc0, ...glyphs.map(([, name]) => PDFName.of(name))];
  const fontDict = ctx.obj({
    Type: 'Font',
    Subtype: 'Type1',
    BaseFont: 'Helvetica',
    Encoding: { Type: 'Encoding', BaseEncoding: 'WinAnsiEncoding', Differences: differences },
  });
  const fontRef = ctx.register(fontDict);
  page.node.set(PDFName.of('Resources'), ctx.obj({ Font: { F1: fontRef } }));
  const hex = (s: string) =>
    Array.from(s)
      .map((ch) => (codeOf.get(ch) ?? ch.charCodeAt(0)).toString(16).padStart(2, '0'))
      .join('');
  let ops = '';
  rows.forEach((row, r) => {
    row.forEach((cell, c) => {
      ops += `BT /F1 12 Tf 1 0 0 1 ${60 + c * 160} ${760 - r * 24} Tm <${hex(cell)}> Tj ET\n`;
    });
  });
  const stream = ctx.stream(ops);
  page.node.set(PDFName.of('Contents'), ctx.register(stream));
  return { bytes: await doc.save(), rows };
}

/**
 * PDF that demands a user password: a Standard security handler (/Encrypt in the trailer) whose
 * /U entry does not validate for the empty password. pdf.js stops with a PasswordException before
 * it ever reads page content, so the content does not need to be really encrypted.
 */
export async function passwordProtectedPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  doc.addPage(A4).drawText('secret', { x: 50, y: 700, size: 12, font });
  const ctx = doc.context;
  const encrypt = ctx.obj({
    Filter: 'Standard',
    V: 1,
    R: 2,
    O: PDFHexString.of('11'.repeat(32)),
    U: PDFHexString.of('22'.repeat(32)),
    P: -44,
  });
  (ctx.trailerInfo as any).Encrypt = ctx.register(encrypt);
  (ctx.trailerInfo as any).ID = ctx.obj([PDFHexString.of('ab'.repeat(16)), PDFHexString.of('ab'.repeat(16))]);
  return doc.save({ useObjectStreams: false });
}

/** Minimal RFC-4180 parser (quotes, doubled quotes, embedded delimiters/newlines). */
export function parseCsv(text: string, delimiter = ','): string[][] {
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
      } else field += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === delimiter) { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(field); field = '';
      rows.push(row); row = [];
    } else field += ch;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}

/** Drops trailing empty cells and fully empty rows. */
export function trimRows(rows: unknown[][]): string[][] {
  return rows
    .map((r) => {
      const out = r.map((c) => (c === null || c === undefined ? '' : String(c)));
      while (out.length && out[out.length - 1] === '') out.pop();
      return out;
    })
    .filter((r) => r.length > 0);
}

/** Order-insensitive view of a table: lets a test isolate column bugs from row-order bugs. */
export function unordered(rows: string[][]): string[] {
  return rows.map((r) => JSON.stringify(r)).sort();
}

/** Sheets of an XLSX file as { name, rows (raw values), cells } using SheetJS. */
export async function readXlsx(bytes: Uint8Array): Promise<Array<{ name: string; rows: unknown[][]; sheet: any }>> {
  const XLSX: any = await import('xlsx');
  const wb = XLSX.read(bytes, { type: 'array' });
  return wb.SheetNames.map((name: string) => ({
    name,
    sheet: wb.Sheets[name],
    rows: XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: true, defval: '' }) as unknown[][],
  }));
}
