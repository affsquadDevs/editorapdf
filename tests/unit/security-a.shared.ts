/**
 * Shared analysis helpers for the security-a audit group (sign + certificate).
 * Not a test file (does not match *.test.ts) - imported by tests/unit/sign*.test.ts,
 * tests/unit/certificate*.test.ts and the matching e2e files.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  PDFDocument,
  PDFName,
  PDFArray,
  PDFRawStream,
  PDFStream,
  PDFHexString,
  PDFNumber,
  PDFString,
  decodePDFRawStream,
} from 'pdf-lib';

export type Matrix = [number, number, number, number, number, number];
export type Pt = { x: number; y: number };

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

/** m applied first, then n (PDF row-vector convention). */
function mul(m: Matrix, n: Matrix): Matrix {
  return [
    m[0] * n[0] + m[1] * n[2],
    m[0] * n[1] + m[1] * n[3],
    m[2] * n[0] + m[3] * n[2],
    m[2] * n[1] + m[3] * n[3],
    m[4] * n[0] + m[5] * n[2] + n[4],
    m[4] * n[1] + m[5] * n[3] + n[5],
  ];
}

function apply(m: Matrix, p: Pt): Pt {
  return { x: p.x * m[0] + p.y * m[2] + m[4], y: p.x * m[1] + p.y * m[3] + m[5] };
}

export interface PlacedImage {
  kind: 'image';
  name: string;
  ctm: Matrix;
}
export interface PlacedText {
  kind: 'text';
  hex: string;
  fontSize: number;
  /** text matrix x CTM */
  matrix: Matrix;
}
export interface PlacedPath {
  kind: 'path';
  points: Pt[];
}
export type Placed = PlacedImage | PlacedText | PlacedPath;

function streamBytes(stream: PDFStream): Uint8Array {
  if (stream instanceof PDFRawStream) return decodePDFRawStream(stream).decode();
  // PDFContentStream / PDFFlateStream created in-memory
  const anyStream = stream as any;
  if (typeof anyStream.getUnencodedContents === 'function') return anyStream.getUnencodedContents();
  return anyStream.getContents();
}

/** Decoded text of every content stream of the page, in order. */
export async function contentStreams(bytes: Uint8Array, pageIndex: number): Promise<string[]> {
  const doc = await PDFDocument.load(bytes);
  const page = doc.getPage(pageIndex);
  const contents = page.node.Contents();
  const streams: PDFStream[] = [];
  if (contents instanceof PDFArray) {
    for (let i = 0; i < contents.size(); i++) {
      const s = doc.context.lookup(contents.get(i));
      if (s instanceof PDFStream) streams.push(s);
    }
  } else if (contents instanceof PDFStream) {
    streams.push(contents);
  }
  return streams.map((s) => Buffer.from(streamBytes(s)).toString('latin1'));
}

/** Walk a content stream and collect images (Do), text (Tj) and stroked/filled paths with their CTM. */
export function walkContent(src: string): Placed[] {
  const tokens = src.match(/<[0-9A-Fa-f\s]*>|\((?:\\.|[^\\)])*\)|\/[^\s<>\[\]()\/]+|[\[\]]|[^\s<>\[\]()\/]+/g) ?? [];
  const out: Placed[] = [];
  const stack: Matrix[] = [];
  let ctm: Matrix = IDENTITY;
  let tm: Matrix = IDENTITY;
  let fontSize = 0;
  let operands: string[] = [];
  let pathPts: Pt[] = [];
  const nums = () => operands.map(Number);
  for (const tok of tokens) {
    const isOperand = /^[-+.\d]/.test(tok) || tok.startsWith('/') || tok.startsWith('<') || tok.startsWith('(') || tok === '[' || tok === ']';
    if (isOperand) {
      operands.push(tok);
      continue;
    }
    switch (tok) {
      case 'q': stack.push(ctm); break;
      case 'Q': ctm = stack.pop() ?? IDENTITY; break;
      case 'cm': ctm = mul(nums().slice(-6) as Matrix, ctm); break;
      case 'BT': tm = IDENTITY; break;
      case 'Tf': fontSize = Number(operands[operands.length - 1]); break;
      case 'Tm': tm = nums().slice(-6) as Matrix; break;
      case 'Td': { const [tx, ty] = nums().slice(-2); tm = mul([1, 0, 0, 1, tx, ty], tm); break; }
      case 'Tj': out.push({ kind: 'text', hex: operands[operands.length - 1], fontSize, matrix: mul(tm, ctm) }); break;
      case 'Do': out.push({ kind: 'image', name: operands[operands.length - 1], ctm }); break;
      case 'm': case 'l': { const [x, y] = nums().slice(-2); pathPts.push(apply(ctm, { x, y })); break; }
      case 're': {
        const [x, y, w, h] = nums().slice(-4);
        pathPts.push(apply(ctm, { x, y }), apply(ctm, { x: x + w, y }), apply(ctm, { x: x + w, y: y + h }), apply(ctm, { x, y: y + h }));
        break;
      }
      case 'S': case 's': case 'f': case 'F': case 'f*': case 'B': case 'B*': case 'b': case 'b*':
        if (pathPts.length) out.push({ kind: 'path', points: pathPts });
        pathPts = [];
        break;
      case 'n': pathPts = []; break;
      default: break;
    }
    operands = [];
  }
  return out;
}

/** Everything pdf-lib appended to the page = the last content stream. */
export async function addedContent(bytes: Uint8Array, pageIndex: number): Promise<Placed[]> {
  const streams = await contentStreams(bytes, pageIndex);
  return walkContent(streams[streams.length - 1] ?? '');
}

export interface Box {
  /** centre in PDF user space */
  center: Pt;
  width: number;
  height: number;
  /** unit vector of the signature's "right" direction in PDF user space */
  right: Pt;
  /** unit vector of the signature's "up" direction in PDF user space */
  up: Pt;
}

export function imageBox(img: PlacedImage): Box {
  const m = img.ctm;
  const width = Math.hypot(m[0], m[1]);
  const height = Math.hypot(m[2], m[3]);
  return {
    center: apply(m, { x: 0.5, y: 0.5 }),
    width,
    height,
    right: { x: m[0] / width, y: m[1] / width },
    up: { x: m[2] / height, y: m[3] / height },
  };
}

async function pdfjs(): Promise<any> {
  const mod: any = await import('pdfjs-dist/legacy/build/pdf.js');
  return mod.getDocument ? mod : mod.default;
}

export interface TextItem {
  str: string;
  transform: Matrix;
  width: number;
  height: number;
}

export async function textItems(bytes: Uint8Array, pageIndex: number): Promise<TextItem[]> {
  const lib = await pdfjs();
  const doc = await lib.getDocument({ data: new Uint8Array(bytes), verbosity: 0, useSystemFonts: true }).promise;
  const page = await doc.getPage(pageIndex + 1);
  const content = await page.getTextContent();
  const items = content.items
    .filter((it: any) => typeof it.str === 'string' && it.str.trim().length > 0)
    .map((it: any) => ({ str: it.str, transform: it.transform as Matrix, width: it.width, height: it.height }));
  await doc.destroy();
  return items;
}

export function textBox(item: TextItem): Box {
  const [a, b, c, d, e, f] = item.transform;
  const lenR = Math.hypot(a, b) || 1;
  const lenU = Math.hypot(c, d) || 1;
  const right = { x: a / lenR, y: b / lenR };
  const up = { x: c / lenU, y: d / lenU };
  const fontSize = lenU;
  // visual middle of Latin text sits ~0.35em above the baseline
  const cx = e + right.x * (item.width / 2) + up.x * fontSize * 0.35;
  const cy = f + right.y * (item.width / 2) + up.y * fontSize * 0.35;
  return { center: { x: cx, y: cy }, width: item.width, height: fontSize, right, up };
}

/**
 * Locate the signature that a tool added to `pageIndex`, whatever technique was used:
 * an image XObject in the appended content stream, or a new text run equal to `text`.
 */
export async function findSignature(bytes: Uint8Array, pageIndex: number, text?: string): Promise<Box | null> {
  const added = await addedContent(bytes, pageIndex);
  const img = added.find((p): p is PlacedImage => p.kind === 'image');
  if (img) return imageBox(img);
  if (text) {
    const item = (await textItems(bytes, pageIndex)).find((it) => it.str.trim() === text.trim());
    if (item) return textBox(item);
  }
  return null;
}

export interface ViewerInfo {
  width: number;
  height: number;
  toViewer(p: Pt): Pt;
}

/** The page exactly as a PDF viewer (and the app's position selector) shows it: CropBox + /Rotate applied. */
export async function viewer(bytes: Uint8Array, pageIndex: number): Promise<ViewerInfo> {
  const lib = await pdfjs();
  const doc = await lib.getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
  const page = await doc.getPage(pageIndex + 1);
  const vp = page.getViewport({ scale: 1 });
  const transform: Matrix = [...vp.transform] as Matrix;
  const info: ViewerInfo = {
    width: vp.width,
    height: vp.height,
    toViewer: (p) => apply(transform, p),
  };
  await doc.destroy();
  return info;
}

/** Where the box centre shows up in the viewer, normalised to 0..1 from the top-left (the UI's coordinate system). */
export async function viewerNormalized(bytes: Uint8Array, pageIndex: number, box: Box) {
  const v = await viewer(bytes, pageIndex);
  const c = v.toViewer(box.center);
  const o = v.toViewer({ x: 0, y: 0 });
  const r = v.toViewer(box.right);
  const u = v.toViewer(box.up);
  return {
    x: c.x / v.width,
    y: c.y / v.height,
    /** on-screen direction of the signature's "right" (upright => ~{x:1,y:0}) */
    right: { x: r.x - o.x, y: r.y - o.y },
    /** on-screen direction of the signature's "up" (upright => ~{x:0,y:-1}, screen y grows downwards) */
    up: { x: u.x - o.x, y: u.y - o.y },
    /** box extent on screen, as a fraction of the viewer page */
    left: (c.x - box.width / 2) / v.width,
    rightEdge: (c.x + box.width / 2) / v.width,
  };
}

/** PDF that pdf-lib treats as encrypted (has a trailer /Encrypt dictionary). */
export async function makeEncryptedLookingPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage([595.28, 841.89]);
  const enc = doc.context.obj({
    Filter: 'Standard',
    V: 1,
    R: 2,
    O: PDFHexString.of('00'.repeat(32)),
    U: PDFHexString.of('00'.repeat(32)),
    P: PDFNumber.of(-44),
  });
  (doc.context.trailerInfo as any).Encrypt = doc.context.register(enc);
  return doc.save({ useObjectStreams: false });
}

// ---------------------------------------------------------------------------
// PKCS#12 fixtures + signature inspection (certificate tool)
// ---------------------------------------------------------------------------

export interface P12Fixture {
  p12: Uint8Array;
  password: string;
  certPem: string;
  commonName: string;
}

let cachedP12: P12Fixture | null = null;

/** Real self-signed RSA-2048 certificate + key in a password-protected PKCS#12, generated with the system openssl. */
export function makeP12(password = 'correct-horse', commonName = 'Audit Test Signer'): P12Fixture {
  if (cachedP12 && cachedP12.password === password && cachedP12.commonName === commonName) return cachedP12;
  const dir = mkdtempSync(path.join(tmpdir(), 'security-a-p12-'));
  try {
    const key = path.join(dir, 'key.pem');
    const cert = path.join(dir, 'cert.pem');
    const p12 = path.join(dir, 'id.p12');
    execFileSync('openssl', [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert,
      '-days', '30', '-subj', `/CN=${commonName}/O=EditoraPDF Audit`,
    ], { stdio: 'pipe' });
    execFileSync('openssl', [
      'pkcs12', '-export', '-inkey', key, '-in', cert, '-out', p12, '-name', 'audit',
      '-keypbe', 'PBE-SHA1-3DES', '-certpbe', 'PBE-SHA1-3DES', '-macalg', 'sha1',
      '-passout', `pass:${password}`,
    ], { stdio: 'pipe' });
    cachedP12 = {
      p12: new Uint8Array(readFileSync(p12)),
      password,
      certPem: readFileSync(cert, 'utf8'),
      commonName,
    };
    return cachedP12;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export interface PdfSignatureInfo {
  hasSigDict: boolean;
  subFilter: string | null;
  byteRange: [number, number, number, number] | null;
  /** DER bytes of /Contents with trailing zero padding removed */
  cms: Uint8Array | null;
  sigFieldCount: number;
}

/** Total length (header + content) of the DER element at the start of `buf`, or null if it is not definite-length DER. */
function derTotalLength(buf: Uint8Array): number | null {
  if (buf.length < 2 || buf[0] !== 0x30) return null;
  const first = buf[1];
  if (first < 0x80) return Math.min(buf.length, 2 + first);
  const n = first & 0x7f;
  if (n === 0 || n > 4 || buf.length < 2 + n) return null; // indefinite length (BER) or absurd
  let len = 0;
  for (let i = 0; i < n; i++) len = len * 256 + buf[2 + i];
  return Math.min(buf.length, 2 + n + len);
}

/** Raw-byte inspection of a PDF for a real cryptographic signature (ISO 32000-1, 12.8). */
export function inspectPdfSignature(bytes: Uint8Array): PdfSignatureInfo {
  const raw = Buffer.from(bytes).toString('latin1');
  const hasSigDict = /\/Type\s*\/Sig\b/.test(raw);
  const sub = raw.match(/\/SubFilter\s*\/([A-Za-z0-9.]+)/);
  const br = raw.match(/\/ByteRange\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*\]/);
  let cms: Uint8Array | null = null;
  let byteRange: PdfSignatureInfo['byteRange'] = null;
  if (br) {
    byteRange = [Number(br[1]), Number(br[2]), Number(br[3]), Number(br[4])];
    const hole = raw.slice(byteRange[0] + byteRange[1], byteRange[2]);
    const hex = hole.replace(/[<>\s]/g, '');
    if (hex.length > 0 && /^[0-9a-fA-F]+$/.test(hex) && !/^0*$/.test(hex)) {
      const padded = Buffer.from(hex.length % 2 ? hex + '0' : hex, 'hex');
      // Cut the zero padding using the DER length header (NOT by stripping trailing 00 bytes:
      // a valid signature value ends in 0x00 once in 256 runs, which would make the test flaky).
      cms = new Uint8Array(padded.subarray(0, derTotalLength(padded) ?? padded.length));
    }
  }
  const sigFieldCount = (raw.match(/\/FT\s*\/Sig\b/g) ?? []).length;
  return { hasSigDict, subFilter: sub ? sub[1] : null, byteRange, cms, sigFieldCount };
}

/** Verify the detached CMS against the signed byte ranges with openssl. Returns openssl's verdict text. */
export function verifyCmsWithOpenssl(bytes: Uint8Array, info: PdfSignatureInfo): { ok: boolean; output: string } {
  if (!info.byteRange || !info.cms) return { ok: false, output: 'no ByteRange / Contents' };
  const dir = mkdtempSync(path.join(tmpdir(), 'security-a-verify-'));
  try {
    const [a, b, c, d] = info.byteRange;
    const buf = Buffer.from(bytes);
    const signed = Buffer.concat([buf.subarray(a, a + b), buf.subarray(c, c + d)]);
    const content = path.join(dir, 'signed.bin');
    const sig = path.join(dir, 'sig.der');
    writeFileSync(content, signed);
    writeFileSync(sig, Buffer.from(info.cms));
    try {
      const out = execFileSync('openssl', [
        'cms', '-verify', '-binary', '-noverify', '-inform', 'DER', '-in', sig, '-content', content, '-out', '/dev/null',
      ], { stdio: 'pipe' });
      return { ok: true, output: out.toString() };
    } catch (err: any) {
      return { ok: false, output: `${err.stderr?.toString() ?? ''}${err.stdout?.toString() ?? ''}` };
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function pngDataUrl(bytes: Uint8Array, mime = 'image/png'): string {
  return `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`;
}

export { PDFDocument, PDFName, PDFString };
