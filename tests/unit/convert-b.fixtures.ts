/**
 * Shared fixtures/helpers for the "convert-b" audit group
 * (pdf-to-word, pdf-to-text, pdf-to-html, pdf-to-markdown).
 *
 * Not a test file (does not match *.test.ts) - imported by tests/unit/<tool>.test.ts and
 * tests/e2e/<tool>.e2e.test.ts of this group only.
 */
import crypto from 'node:crypto';
import { PDFDocument, PDFName, StandardFonts, degrees } from 'pdf-lib';
import JSZip from 'jszip';
import { A4, makePng } from '../helpers/fixtures';

/* ------------------------------------------------------------------ */
/* PDF fixtures                                                        */
/* ------------------------------------------------------------------ */

export const BODY_LINES = [
  'Alpha opens the paragraph and keeps going',
  'Bravo continues the very same paragraph',
  'Charlie is the third line of body text',
  'Delta closes the paragraph for good',
];

/**
 * An ordinary document page: 24pt title, then body text set 11pt on 14pt leading
 * (the most common body setting there is). `pages` > 1 repeats it with a page suffix.
 */
export async function bodyTextPdf(pages = 1): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let p = 1; p <= pages; p++) {
    const page = doc.addPage(A4);
    page.drawText(`Title of page ${p}`, { x: 50, y: 780, size: 24, font });
    BODY_LINES.forEach((line, i) => {
      page.drawText(`${line} p${p}`, { x: 50, y: 740 - i * 14, size: 11, font });
    });
  }
  return doc.save();
}

/** Expected visible lines of bodyTextPdf(), page by page, in reading order. */
export function bodyTextExpected(pages = 1): string[][] {
  return Array.from({ length: pages }, (_, idx) => {
    const p = idx + 1;
    return [`Title of page ${p}`, ...BODY_LINES.map((l) => `${l} p${p}`)];
  });
}

/** Three cells per row drawn as separate text objects (table row / tab-stopped line). */
export const TABLE_ROWS = [
  ['Name', 'Qty', 'Price'],
  ['Apple', '3', '1.20'],
  ['Banana', '12', '0.50'],
];
export async function tableRowsPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage(A4);
  TABLE_ROWS.forEach((row, r) => {
    row.forEach((cell, c) => page.drawText(cell, { x: 60 + c * 160, y: 760 - r * 24, size: 12, font }));
  });
  return doc.save();
}

/** "This is " + bold "important" + " text" on one 11pt body line (separate text objects, like every real PDF). */
export async function inlineBoldPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const page = doc.addPage(A4);
  const size = 11;
  let x = 50;
  const y = 700;
  page.drawText('This is', { x, y, size, font });
  x += font.widthOfTextAtSize('This is ', size);
  page.drawText('important', { x, y, size, font: bold });
  x += bold.widthOfTextAtSize('important', size) + font.widthOfTextAtSize(' ', size);
  page.drawText('text', { x, y, size, font });
  // a second, plain line so "most common style" heuristics have something to work with
  // (wide leading on purpose: keeps this fixture independent of the line-grouping bug)
  page.drawText('A completely plain second line', { x: 50, y: y - 30, size, font });
  page.drawText('A completely plain third line', { x: 50, y: y - 60, size, font });
  return doc.save();
}

/** One word whose two halves are separate, directly adjacent text objects ("Hel" + bold "lo"). */
export async function splitWordPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const page = doc.addPage(A4);
  page.drawText('Hel', { x: 50, y: 700, size: 12, font });
  page.drawText('lo', { x: 50 + font.widthOfTextAtSize('Hel', 12), y: 700, size: 12, font: bold });
  return doc.save();
}

/**
 * Landscape content stored on a portrait page with /Rotate 90 (what many scanners / print
 * drivers produce). The text is drawn rotated so that it reads upright in a viewer.
 */
export const ROTATED_LINES = ['Rotated line one', 'Rotated line two', 'Rotated line three'];
export async function rotatedUprightPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage(A4);
  page.setRotation(degrees(90));
  // With /Rotate 90 the user-space +y axis points to the viewer's right and +x points down.
  ROTATED_LINES.forEach((line, i) => {
    page.drawText(line, { x: 100 + i * 30, y: 50, size: 14, font, rotate: degrees(90) });
  });
  return doc.save();
}

/** Two newspaper-style columns whose lines share baselines. */
export async function twoColumnPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage(A4);
  for (let i = 0; i < 8; i++) {
    page.drawText(`Left column sentence number ${i + 1} runs up to the gutter`, { x: 40, y: 780 - i * 14, size: 10, font });
    page.drawText(`Right column sentence number ${i + 1} runs to the margin`, { x: 310, y: 780 - i * 14, size: 10, font });
  }
  return doc.save();
}

/** Body text containing characters that are special in HTML and Markdown. */
export const SPECIAL_LINES = [
  '# this is body text, not a heading',
  'Math: 2 * 3 = 6, call __init__ and *args* literally, snake_case_name',
  '<script>alert(1)</script> & "double" \'single\' <img src=x onerror=alert(2)>',
  'Literal [link](http://evil.example) and `backticks` stay as typed',
];
export async function specialCharsPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage(A4);
  SPECIAL_LINES.forEach((line, i) => page.drawText(line, { x: 50, y: 760 - i * 30, size: 11, font }));
  return doc.save();
}

/** Large-print document: one 28pt title and body text that is 18pt throughout. */
export const LARGE_PRINT_BODY = [
  'Large print body line one',
  'Large print body line two',
  'Large print body line three',
  'Large print body line four',
  'Large print body line five',
];
export async function largePrintPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage(A4);
  page.drawText('Large Print Title', { x: 50, y: 780, size: 28, font });
  LARGE_PRINT_BODY.forEach((line, i) => page.drawText(line, { x: 50, y: 730 - i * 26, size: 18, font }));
  return doc.save();
}

/** "E = mc" with a raised, smaller "2" directly after it, followed by a normal next line (12pt on 14pt leading). */
export async function superscriptPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage(A4);
  page.drawText('E = mc', { x: 50, y: 700, size: 12, font });
  page.drawText('2', { x: 50 + font.widthOfTextAtSize('E = mc', 12), y: 704, size: 7, font });
  page.drawText('next line of text', { x: 50, y: 686, size: 12, font });
  return doc.save();
}

/** Image-only pages (a "scan"): no text layer at all. */
export async function scannedPdf(pages = 2): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const png = await doc.embedPng(await makePng(300, 200));
  for (let i = 0; i < pages; i++) {
    doc.addPage(A4).drawImage(png, { x: 50, y: 400, width: 300, height: 200 });
  }
  return doc.save();
}

/** text / blank / text */
export async function blankMiddlePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  doc.addPage(A4).drawText('First page text', { x: 50, y: 700, size: 12, font });
  doc.addPage(A4);
  doc.addPage(A4).drawText('Third page text', { x: 50, y: 700, size: 12, font });
  return doc.save();
}

/** MediaBox/CropBox not starting at 0,0 with the text INSIDE the visible box. */
export async function offsetBoxTextPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage(A4);
  page.setMediaBox(100, 100, 595.28, 841.89);
  page.setCropBox(120, 120, 500, 700);
  ['Offset first line', 'Offset second line', 'Offset third line'].forEach((line, i) => {
    page.drawText(line, { x: 160, y: 760 - i * 14, size: 11, font });
  });
  return doc.save();
}

/**
 * Arbitrary Unicode text without needing fontkit: a Type1 Helvetica font whose /ToUnicode
 * CMap maps single-byte codes to the wanted code points. Glyph shapes are wrong, but text
 * extraction (which is all these tools do) sees the real characters.
 */
export interface UnicodeItem { text: string; x: number; y: number; size?: number }

export async function unicodeTextPdf(lines: string[], opts: { size?: number; leading?: number } = {}): Promise<Uint8Array> {
  const size = opts.size ?? 12;
  const leading = opts.leading ?? 24;
  return unicodeItemsPdf(lines.map((text, i) => ({ text, x: 50, y: 760 - i * leading, size })));
}

/** Like unicodeTextPdf, but every item is a separate text object at an explicit position. */
export async function unicodeItemsPdf(items: UnicodeItem[]): Promise<Uint8Array> {
  const NL = String.fromCharCode(10);
  const doc = await PDFDocument.create();
  const page = doc.addPage(A4);
  const codeOf = new Map<string, number>();
  let next = 0x21;
  const encode = (line: string): string => {
    let hex = '';
    for (const ch of Array.from(line)) {
      if (ch === ' ') { hex += '20'; continue; }
      if (!codeOf.has(ch)) {
        if (next > 0xfe) throw new Error('unicodeItemsPdf: too many distinct characters');
        codeOf.set(ch, next++);
      }
      hex += codeOf.get(ch)!.toString(16).padStart(2, '0');
    }
    return hex;
  };
  const ops = items.map((it) => `BT /FU ${it.size ?? 12} Tf ${it.x} ${it.y} Td <${encode(it.text)}> Tj ET`).join(NL);
  const utf16 = (ch: string) => {
    let out = '';
    for (let i = 0; i < ch.length; i++) out += ch.charCodeAt(i).toString(16).padStart(4, '0');
    return out.toUpperCase();
  };
  const entries = [['20', '0020'], ...Array.from(codeOf.entries()).map(([ch, code]) => [code.toString(16).padStart(2, '0').toUpperCase(), utf16(ch)])];
  const chunks: string[] = [];
  for (let i = 0; i < entries.length; i += 100) {
    const part = entries.slice(i, i + 100);
    chunks.push(`${part.length} beginbfchar${NL}${part.map(([c, u]) => `<${c}> <${u}>`).join(NL)}${NL}endbfchar`);
  }
  const cmap = [
    '/CIDInit /ProcSet findresource begin', '12 dict begin', 'begincmap',
    '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def',
    '/CMapName /Adobe-Identity-UCS def', '/CMapType 2 def',
    '1 begincodespacerange', '<00> <FF>', 'endcodespacerange',
    ...chunks,
    'endcmap', 'CMapName currentdict /CMap defineresource pop', 'end', 'end',
  ].join(NL);
  const toUnicode = doc.context.register(doc.context.stream(cmap));
  const fontRef = doc.context.register(
    doc.context.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica', Encoding: 'WinAnsiEncoding', ToUnicode: toUnicode }),
  );
  page.node.setFontDictionary(PDFName.of('FU'), fontRef);
  page.node.addContentStream(doc.context.register(doc.context.stream(ops)));
  return doc.save();
}

export const CYRILLIC_LINES = ['Привіт, світе! Це перший рядок.', 'Їжак і ґанок: другий рядок.', 'Эта строка на русском языке.'];

/* ---------------- encrypted PDF (standard security handler, RC4-40, R2) ---------------- */

const PAD = Buffer.from(
  '28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a',
  'hex',
);
function rc4(key: Uint8Array, data: Uint8Array): Buffer {
  const s = Array.from({ length: 256 }, (_, i) => i);
  let j = 0;
  for (let i = 0; i < 256; i++) {
    j = (j + s[i] + key[i % key.length]) & 255;
    [s[i], s[j]] = [s[j], s[i]];
  }
  const out = Buffer.alloc(data.length);
  let a = 0;
  let b = 0;
  for (let n = 0; n < data.length; n++) {
    a = (a + 1) & 255;
    b = (b + s[a]) & 255;
    [s[a], s[b]] = [s[b], s[a]];
    out[n] = data[n] ^ s[(s[a] + s[b]) & 255];
  }
  return out;
}
const md5 = (...parts: Uint8Array[]) => crypto.createHash('md5').update(Buffer.concat(parts.map((p) => Buffer.from(p)))).digest();
const padPw = (pw: string) => Buffer.concat([Buffer.from(pw, 'latin1'), PAD]).subarray(0, 32);

/**
 * Minimal single-page encrypted PDF with the text `text`.
 * userPassword '' => opens without a prompt (owner-only protection); otherwise a password is required.
 */
export function encryptedPdf(userPassword: string, text = 'Encrypted hello'): Uint8Array {
  const ownerPassword = 'owner-secret';
  const id = crypto.createHash('md5').update('convert-b-fixture').digest();
  const P = -4;
  const pBytes = Buffer.alloc(4);
  pBytes.writeInt32LE(P);
  const O = rc4(md5(padPw(ownerPassword)).subarray(0, 5), padPw(userPassword));
  const key = md5(padPw(userPassword), O, pBytes, id).subarray(0, 5);
  const U = rc4(key, PAD);
  const objKey = (num: number) => md5(key, Buffer.from([num & 255, (num >> 8) & 255, (num >> 16) & 255, 0, 0])).subarray(0, 10);

  const content = Buffer.from(`BT /F1 18 Tf 72 720 Td (${text}) Tj ET`, 'latin1');
  const encContent = rc4(objKey(4), content);

  const parts: Buffer[] = [];
  const offsets: number[] = [];
  let pos = 0;
  const push = (b: Buffer | string) => {
    const buf = typeof b === 'string' ? Buffer.from(b, 'latin1') : b;
    parts.push(buf);
    pos += buf.length;
  };
  const obj = (num: number, body: Buffer | string) => {
    offsets[num] = pos;
    push(`${num} 0 obj\n`);
    push(body);
    push('\nendobj\n');
  };
  push('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  obj(3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>');
  obj(4, Buffer.concat([Buffer.from(`<< /Length ${encContent.length} >>\nstream\n`, 'latin1'), encContent, Buffer.from('\nendstream', 'latin1')]));
  obj(5, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  obj(6, `<< /Filter /Standard /V 1 /R 2 /O <${O.toString('hex')}> /U <${U.toString('hex')}> /P ${P} >>`);
  const xrefPos = pos;
  push('xref\n0 7\n0000000000 65535 f \n');
  for (let n = 1; n <= 6; n++) push(`${String(offsets[n]).padStart(10, '0')} 00000 n \n`);
  push(`trailer\n<< /Size 7 /Root 1 0 R /Encrypt 6 0 R /ID [<${id.toString('hex')}> <${id.toString('hex')}>] >>\nstartxref\n${xrefPos}\n%%EOF\n`);
  return new Uint8Array(Buffer.concat(parts));
}

/* ------------------------------------------------------------------ */
/* Output inspection helpers                                           */
/* ------------------------------------------------------------------ */

export function decodeEntities(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

const squash = (s: string) => s.replace(/\s+/g, ' ').trim();

export interface DocxParagraph {
  /** Visible text, whitespace-normalised (tabs count as whitespace). */
  text: string;
  /** Paragraph starts on a new page (pageBreakBefore or an explicit page <w:br>). */
  pageBreak: boolean;
  xml: string;
}

export async function docxDocumentXml(bytes: Uint8Array): Promise<string> {
  const zip = await JSZip.loadAsync(bytes);
  const file = zip.file('word/document.xml');
  if (!file) throw new Error('word/document.xml missing - not a DOCX');
  return file.async('string');
}

export async function docxParagraphs(bytes: Uint8Array): Promise<DocxParagraph[]> {
  const xml = await docxDocumentXml(bytes);
  const paras = xml.match(/<w:p(?: [^>]*)?>[\s\S]*?<\/w:p>/g) ?? [];
  return paras.map((p) => {
    const tokens = p.match(/<w:t(?: [^>]*)?>[^<]*<\/w:t>|<w:tab\/>|<w:br(?: [^>]*)?\/>/g) ?? [];
    const text = tokens
      .map((tok) => (tok.startsWith('<w:t') && !tok.startsWith('<w:tab') ? decodeEntities(tok.replace(/<[^>]+>/g, '')) : ' '))
      .join('');
    return {
      text: squash(text),
      pageBreak: /<w:pageBreakBefore\/>/.test(p) || /<w:br [^>]*w:type="page"/.test(p),
      xml: p,
    };
  });
}

/** Every <w:tbl> of a DOCX as rows of cell texts (whitespace-normalised). */
export async function docxTableRows(bytes: Uint8Array): Promise<string[][][]> {
  const xml = await docxDocumentXml(bytes);
  const tables = xml.match(/<w:tbl>[\s\S]*?<\/w:tbl>/g) ?? [];
  return tables.map((tbl) =>
    (tbl.match(/<w:tr(?: [^>]*)?>[\s\S]*?<\/w:tr>/g) ?? []).map((tr) =>
      (tr.match(/<w:tc(?: [^>]*)?>[\s\S]*?<\/w:tc>/g) ?? []).map((tc) =>
        squash((tc.match(/<w:t(?: [^>]*)?>[^<]*<\/w:t>/g) ?? []).map((t) => decodeEntities(t.replace(/<[^>]+>/g, ''))).join('')),
      ),
    ),
  );
}

/** Non-empty paragraph texts of a DOCX, split into pages at page breaks. */
export async function docxPages(bytes: Uint8Array): Promise<string[][]> {
  const pages: string[][] = [[]];
  for (const p of await docxParagraphs(bytes)) {
    if (p.pageBreak) pages.push([]);
    if (p.text) pages[pages.length - 1].push(p.text);
  }
  return pages;
}

/** Visible text lines of the <body> of an HTML document (block elements end a line). */
export function htmlVisibleLines(html: string): string[] {
  const body = html.slice(html.indexOf('<body'), html.lastIndexOf('</body>'));
  return body
    .replace(/<\/(p|h[1-6]|div|li|tr|section|article|pre|blockquote)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .split('\n')
    .map((l) => squash(decodeEntities(l)))
    .filter(Boolean);
}

/** Very small well-formedness check: every non-void tag is closed in the right order. */
export function htmlTagBalanceErrors(html: string): string[] {
  const errors: string[] = [];
  const voids = new Set(['meta', 'br', 'hr', 'img', 'input', 'link', '!doctype']);
  const stack: string[] = [];
  // Ignore <style> contents.
  const src = html.replace(/<style[\s\S]*?<\/style>/gi, '<style></style>');
  const re = /<\/?([a-zA-Z!][a-zA-Z0-9]*)[^>]*?>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    const name = m[1].toLowerCase();
    if (voids.has(name) || m[0].endsWith('/>')) continue;
    if (m[0].startsWith('</')) {
      const top = stack.pop();
      if (top !== name) errors.push(`</${name}> closes <${top ?? 'nothing'}>`);
    } else {
      stack.push(name);
    }
  }
  if (stack.length) errors.push(`unclosed: ${stack.join(', ')}`);
  return errors;
}

/** Lines of a plain-text / markdown output without blank lines, whitespace-normalised. */
export function textLines(text: string): string[] {
  return text.split(/\r?\n/).map(squash).filter(Boolean);
}

/** Asserts that `needles` appear in `haystack` lines in the given order, each on its OWN line. Returns problems. */
export function orderedOwnLineProblems(lines: string[], needles: string[]): string[] {
  const problems: string[] = [];
  let last = -1;
  for (const needle of needles) {
    const idx = lines.findIndex((l) => l.includes(needle));
    if (idx === -1) {
      problems.push(`missing: "${needle}"`);
      continue;
    }
    if (idx <= last) problems.push(`out of order: "${needle}" is on line ${idx}, previous needle on line ${last}`);
    const others = needles.filter((n) => n !== needle && lines[idx].includes(n));
    if (others.length) problems.push(`"${needle}" shares its line with ${JSON.stringify(others)}: "${lines[idx]}"`);
    last = Math.max(last, idx);
  }
  return problems;
}
