/**
 * Helpers for the "hidden" audit group (tools that have a ToolView branch + lib but are not in
 * ToolsPanel.allTools / toolsMeta): stamp, bates-numbering, fill-sign, create-form, ocr,
 * searchable-pdf, metadata, compare, pdf-statistics, accessibility, validate, repair, linearize,
 * color-space, pdfa, pdfx.
 *
 * Not a test file (does not match *.test.ts).
 */
import crypto from 'node:crypto';
import { PDFDocument, PDFArray, PDFRawStream, PDFStream, decodePDFRawStream } from 'pdf-lib';

export const HIDDEN_TOOL_IDS = [
  'stamp',
  'bates-numbering',
  'fill-sign',
  'create-form',
  'ocr',
  'searchable-pdf',
  'metadata',
  'compare',
  'pdf-statistics',
  'accessibility',
  'validate',
  'repair',
  'linearize',
  'color-space',
  'pdfa',
  'pdfx',
] as const;

export interface TextItem {
  str: string;
  /** PDF user-space origin of the run (baseline, left). */
  x: number;
  y: number;
  width: number;
  height: number;
  /** Rotation of the run in degrees (0 = horizontal). */
  angle: number;
  fontName: string;
}

/** Text runs of one page with their PDF user-space position (pdfjs legacy build, Node). */
export async function textItems(bytes: Uint8Array, pageIndex = 0): Promise<TextItem[]> {
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.js');
  const lib = pdfjs.getDocument ? pdfjs : pdfjs.default;
  const doc = await lib.getDocument({ data: new Uint8Array(bytes), verbosity: 0, useSystemFonts: true }).promise;
  const page = await doc.getPage(pageIndex + 1);
  const content = await page.getTextContent();
  const out: TextItem[] = content.items
    .filter((it: any) => typeof it.str === 'string' && it.str.trim().length > 0)
    .map((it: any) => ({
      str: it.str,
      x: it.transform[4],
      y: it.transform[5],
      width: it.width,
      height: it.height,
      angle: (Math.atan2(it.transform[1], it.transform[0]) * 180) / Math.PI,
      fontName: it.fontName,
    }));
  await doc.destroy();
  return out;
}

function streamBytes(stream: PDFStream): Uint8Array {
  if (stream instanceof PDFRawStream) return decodePDFRawStream(stream).decode();
  const anyStream = stream as any;
  if (typeof anyStream.getUnencodedContents === 'function') return anyStream.getUnencodedContents();
  return anyStream.getContents();
}

/** Decoded content streams of a page, concatenated. */
export async function pageContent(bytes: Uint8Array, pageIndex = 0): Promise<string> {
  const doc = await PDFDocument.load(bytes);
  const page = doc.getPage(pageIndex);
  const contents = page.node.Contents();
  const parts: string[] = [];
  const push = (s: unknown) => {
    if (s instanceof PDFStream) parts.push(Buffer.from(streamBytes(s)).toString('latin1'));
  };
  if (contents instanceof PDFArray) {
    for (let i = 0; i < contents.size(); i++) push(doc.context.lookup(contents.get(i)));
  } else {
    push(contents);
  }
  return parts.join('\n');
}

export interface PlacedImage {
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Images drawn by pdf-lib's page.drawImage (un-rotated): it always emits
 *   q  1 0 0 1 X Y cm  cos sin -sin cos 0 0 cm  W 0 0 H 0 0 cm  ...  /Name Do  Q
 */
export async function placedImages(bytes: Uint8Array, pageIndex = 0): Promise<PlacedImage[]> {
  const src = await pageContent(bytes, pageIndex);
  const num = '(-?[\\d.]+(?:e-?\\d+)?)';
  const re = new RegExp(
    `1 0 0 1 ${num} ${num} cm\\s+${num} ${num} ${num} ${num} 0 0 cm\\s+${num} 0 0 ${num} 0 0 cm[\\s\\S]*?/([^\\s]+) Do`,
    'g',
  );
  const out: PlacedImage[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    out.push({ name: m[9], x: +m[1], y: +m[2], width: +m[7], height: +m[8] });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Minimal RC4-40 encrypted PDF (standard security handler, V1/R2), built by hand.
// ---------------------------------------------------------------------------------------------
const PAD = Buffer.from(
  '28BF4E5E4E758A4164004E56FFFA01082E2E00B6D0683E802F0CA9FE6453697A',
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
const md5 = (...parts: Uint8Array[]) =>
  crypto.createHash('md5').update(Buffer.concat(parts.map((p) => Buffer.from(p)))).digest();
const padPw = (pw: string) => Buffer.concat([Buffer.from(pw, 'latin1'), PAD]).subarray(0, 32);

/** userPassword '' => opens without a prompt (owner-only protection). */
export function encryptedPdf(userPassword = '', text = 'Encrypted hello'): Uint8Array {
  const ownerPassword = 'owner-secret';
  const id = crypto.createHash('md5').update('hidden-group-fixture').digest();
  const P = -4;
  const pBytes = Buffer.alloc(4);
  pBytes.writeInt32LE(P);
  const O = rc4(md5(padPw(ownerPassword)).subarray(0, 5), padPw(userPassword));
  const key = md5(padPw(userPassword), O, pBytes, id).subarray(0, 5);
  const U = rc4(key, PAD);
  const objKey = (n: number) =>
    md5(key, Buffer.from([n & 255, (n >> 8) & 255, (n >> 16) & 255, 0, 0])).subarray(0, 10);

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
  const obj = (n: number, body: Buffer | string) => {
    offsets[n] = pos;
    push(`${n} 0 obj\n`);
    push(body);
    push('\nendobj\n');
  };
  push('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  obj(3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>');
  obj(
    4,
    Buffer.concat([
      Buffer.from(`<< /Length ${encContent.length} >>\nstream\n`, 'latin1'),
      encContent,
      Buffer.from('\nendstream', 'latin1'),
    ]),
  );
  obj(5, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  obj(6, `<< /Filter /Standard /V 1 /R 2 /O <${O.toString('hex')}> /U <${U.toString('hex')}> /P ${P} >>`);
  const xrefPos = pos;
  push('xref\n0 7\n0000000000 65535 f \n');
  for (let n = 1; n <= 6; n++) push(`${String(offsets[n]).padStart(10, '0')} 00000 n \n`);
  push(
    `trailer\n<< /Size 7 /Root 1 0 R /Encrypt 6 0 R /ID [<${id.toString('hex')}> <${id.toString('hex')}>] >>\nstartxref\n${xrefPos}\n%%EOF\n`,
  );
  return new Uint8Array(Buffer.concat(parts));
}

/** Uncompressed (no object streams) copy of a pdf-lib document, so byte-level damage is easy to apply. */
export async function plainSave(bytes: Uint8Array): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  return doc.save({ useObjectStreams: false });
}
