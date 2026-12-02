/**
 * Helpers shared by the editor audit tests (tests/unit/edit-*.test.ts, tests/e2e/edit-*.e2e.test.ts).
 * NOT a test file (no ".test." in the name) - vitest does not collect it.
 *
 * Everything the editor stores is normalised to what the user SEES: the pdf.js viewport of the
 * page (CropBox, /Rotate applied, origin top-left). These helpers read an exported PDF back with
 * pdf.js and report where text, vector paths and images ended up IN THAT SAME VIEWPORT SPACE, so
 * a test can compare "where the user put it" with "where it is in the download" regardless of
 * how the exporter chooses to implement the mapping.
 */
import { PDFDocument, PDFName, PDFArray, PDFRawStream, PDFRef, decodePDFRawStream } from 'pdf-lib';

export async function pdfjs(): Promise<any> {
  const mod: any = await import('pdfjs-dist/legacy/build/pdf.js');
  return mod.getDocument ? mod : mod.default;
}

export interface ViewportInfo {
  width: number;
  height: number;
}

export interface PlacedText {
  str: string;
  /** baseline origin, viewport px at scale 1 (top-left origin) */
  vx: number;
  vy: number;
  /** unit vector of the baseline in viewport space: (1,0) = upright, reads left-to-right */
  dirX: number;
  dirY: number;
  /** font size in viewport units */
  size: number;
  viewport: ViewportInfo;
}

export interface PlacedBox {
  kind: 'path' | 'image';
  /** bounding box in viewport coordinates */
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
  /** transformed points (viewport space) in drawing order - for lines: [start, end] */
  points: Array<[number, number]>;
  /** for images: the CTM that maps the unit square to PDF user space */
  ctm?: number[];
  viewport: ViewportInfo;
}

type Mat = [number, number, number, number, number, number];
const mul = (m: Mat, n: Mat): Mat => [
  n[0] * m[0] + n[1] * m[2],
  n[0] * m[1] + n[1] * m[3],
  n[2] * m[0] + n[3] * m[2],
  n[2] * m[1] + n[3] * m[3],
  n[4] * m[0] + n[5] * m[2] + m[4],
  n[4] * m[1] + n[5] * m[3] + m[5],
];
const apply = (m: Mat, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

async function open(bytes: Uint8Array) {
  const lib = await pdfjs();
  const doc = await lib.getDocument({ data: new Uint8Array(bytes), verbosity: 0, useSystemFonts: true, isEvalSupported: false }).promise;
  return { lib, doc };
}

export async function viewportOf(bytes: Uint8Array, pageNumber = 1): Promise<ViewportInfo> {
  const { doc } = await open(bytes);
  const vp = (await doc.getPage(pageNumber)).getViewport({ scale: 1 });
  const out = { width: vp.width, height: vp.height };
  await doc.destroy();
  return out;
}

export async function placedTexts(bytes: Uint8Array, pageNumber = 1): Promise<PlacedText[]> {
  const { doc } = await open(bytes);
  const page = await doc.getPage(pageNumber);
  const viewport = page.getViewport({ scale: 1 });
  const content = await page.getTextContent();
  const out: PlacedText[] = [];
  for (const it of content.items as any[]) {
    if (!it.str || !it.str.trim()) continue;
    const [a, b, , , e, f] = it.transform;
    const [vx, vy] = viewport.convertToViewportPoint(e, f);
    const [vx2, vy2] = viewport.convertToViewportPoint(e + a, f + b);
    const len = Math.hypot(vx2 - vx, vy2 - vy) || 1;
    out.push({
      str: it.str,
      vx,
      vy,
      dirX: (vx2 - vx) / len,
      dirY: (vy2 - vy) / len,
      size: len,
      viewport: { width: viewport.width, height: viewport.height },
    });
  }
  await doc.destroy();
  return out;
}

/** Every vector path and every painted image of a page, as bounding boxes in viewport space. */
export async function placedBoxes(bytes: Uint8Array, pageNumber = 1): Promise<PlacedBox[]> {
  const { lib, doc } = await open(bytes);
  const page = await doc.getPage(pageNumber);
  const viewport = page.getViewport({ scale: 1 });
  const vpInfo = { width: viewport.width, height: viewport.height };
  const ops = await page.getOperatorList();
  const OPS = lib.OPS;
  const out: PlacedBox[] = [];
  let ctm: Mat = [1, 0, 0, 1, 0, 0];
  const stack: Mat[] = [];

  const push = (kind: 'path' | 'image', pdfPoints: Array<[number, number]>, m?: Mat) => {
    const pts = pdfPoints.map(([x, y]) => viewport.convertToViewportPoint(x, y) as [number, number]);
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const left = Math.min(...xs);
    const right = Math.max(...xs);
    const top = Math.min(...ys);
    const bottom = Math.max(...ys);
    out.push({ kind, left, top, right, bottom, width: right - left, height: bottom - top, points: pts, ctm: m ? [...m] : undefined, viewport: vpInfo });
  };

  for (let i = 0; i < ops.fnArray.length; i++) {
    const fn = ops.fnArray[i];
    const args = ops.argsArray[i];
    if (fn === OPS.save) stack.push([...ctm] as Mat);
    else if (fn === OPS.restore) ctm = stack.pop() ?? ctm;
    else if (fn === OPS.transform) ctm = mul(ctm, args as Mat);
    else if (fn === OPS.constructPath) {
      const [subOps, coords] = args as [number[], number[]];
      const pts: Array<[number, number]> = [];
      let c = 0;
      for (const op of subOps) {
        if (op === OPS.moveTo || op === OPS.lineTo) {
          pts.push(apply(ctm, coords[c], coords[c + 1]));
          c += 2;
        } else if (op === OPS.curveTo) {
          for (let k = 0; k < 3; k++) pts.push(apply(ctm, coords[c + 2 * k], coords[c + 2 * k + 1]));
          c += 6;
        } else if (op === OPS.curveTo2 || op === OPS.curveTo3) {
          for (let k = 0; k < 2; k++) pts.push(apply(ctm, coords[c + 2 * k], coords[c + 2 * k + 1]));
          c += 4;
        } else if (op === OPS.rectangle) {
          const [x, y, w, h] = coords.slice(c, c + 4);
          pts.push(apply(ctm, x, y), apply(ctm, x + w, y), apply(ctm, x + w, y + h), apply(ctm, x, y + h));
          c += 4;
        }
      }
      // pdf-lib's drawLine emits "x y m" twice; drop exact consecutive duplicates
      const dedup = pts.filter((p, idx) => idx === 0 || p[0] !== pts[idx - 1][0] || p[1] !== pts[idx - 1][1]);
      if (dedup.length) push('path', dedup);
    } else if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject || fn === OPS.paintImageXObjectRepeat) {
      push('image', [apply(ctm, 0, 0), apply(ctm, 1, 0), apply(ctm, 1, 1), apply(ctm, 0, 1)], ctm);
    }
  }
  await doc.destroy();
  return out;
}

/** Decoded content streams of a page, concatenated (pdf-lib, no rendering). */
export function pageContent(doc: PDFDocument, pageIndex: number): string {
  const page = doc.getPage(pageIndex);
  const contents = page.node.get(PDFName.of('Contents'));
  const resolved = contents instanceof PDFRef ? doc.context.lookup(contents) : contents;
  const refs: any[] = resolved instanceof PDFArray ? resolved.asArray() : [contents];
  let out = '';
  for (const r of refs) {
    const stream = r instanceof PDFRef ? doc.context.lookup(r) : r;
    if (stream instanceof PDFRawStream) {
      out += Buffer.from(decodePDFRawStream(stream).decode()).toString('latin1') + '\n';
    }
  }
  return out;
}

export function imageXObjectCount(doc: PDFDocument): number {
  let n = 0;
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (obj instanceof PDFRawStream && obj.dict.get(PDFName.of('Subtype')) === PDFName.of('Image')) n++;
  }
  return n;
}

/** All fill/stroke opacities declared in ExtGState dictionaries of the document. */
export function extGStateOpacities(doc: PDFDocument): number[] {
  const out: number[] = [];
  for (const page of doc.getPages()) {
    const gs: any = page.node.Resources()?.lookup(PDFName.of('ExtGState'));
    if (!gs?.entries) continue;
    for (const [, value] of gs.entries()) {
      const dict: any = value instanceof PDFRef ? doc.context.lookup(value) : value;
      for (const key of ['ca', 'CA']) {
        const v = dict?.get?.(PDFName.of(key));
        if (v && typeof v.asNumber === 'function') out.push(v.asNumber());
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------
// Minimal RC4-40 "owner password only" encrypted PDF (opens without a password in every
// viewer incl. pdf.js, but carries /Encrypt - the typical bank-statement / e-ticket case).
// ---------------------------------------------------------------------------------------
import { createHash } from 'node:crypto';

function rc4(key: Uint8Array, data: Uint8Array): Uint8Array {
  const s = new Uint8Array(256);
  for (let i = 0; i < 256; i++) s[i] = i;
  for (let i = 0, j = 0; i < 256; i++) {
    j = (j + s[i] + key[i % key.length]) & 255;
    [s[i], s[j]] = [s[j], s[i]];
  }
  const out = new Uint8Array(data.length);
  for (let k = 0, i = 0, j = 0; k < data.length; k++) {
    i = (i + 1) & 255;
    j = (j + s[i]) & 255;
    [s[i], s[j]] = [s[j], s[i]];
    out[k] = data[k] ^ s[(s[i] + s[j]) & 255];
  }
  return out;
}

const PAD = Uint8Array.from([
  0x28, 0xbf, 0x4e, 0x5e, 0x4e, 0x75, 0x8a, 0x41, 0x64, 0x00, 0x4e, 0x56, 0xff, 0xfa, 0x01, 0x08, 0x2e, 0x2e, 0x00, 0xb6, 0xd0, 0x68, 0x3e, 0x80, 0x2f, 0x0c,
  0xa9, 0xfe, 0x64, 0x53, 0x69, 0x7a,
]);
const md5 = (...parts: Uint8Array[]) => {
  const h = createHash('md5');
  parts.forEach((p) => h.update(p));
  return new Uint8Array(h.digest());
};
const padPw = (pw: string) => {
  const b = new TextEncoder().encode(pw);
  const out = new Uint8Array(32);
  out.set(b.slice(0, 32));
  out.set(PAD.slice(0, 32 - Math.min(32, b.length)), Math.min(32, b.length));
  return out;
};
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex').toUpperCase();

/** One A4 page saying "Encrypted page", RC4-40 (V1/R2), empty user password, owner password "owner". */
export function makeOwnerEncryptedPdf(): Uint8Array {
  const id = md5(new TextEncoder().encode('editor-audit-fixture'));
  const P = -44; // printing allowed, editing not
  const pBytes = new Uint8Array(new Int32Array([P]).buffer); // little endian
  const O = rc4(md5(padPw('owner')).slice(0, 5), padPw(''));
  const key = md5(padPw(''), O, pBytes, id).slice(0, 5);
  const U = rc4(key, PAD);
  const objKey = (num: number) => md5(key, Uint8Array.from([num & 255, (num >> 8) & 255, (num >> 16) & 255, 0, 0])).slice(0, 10);

  const content = new TextEncoder().encode('BT /F1 24 Tf 50 760 Td (Encrypted page) Tj ET');
  const encContent = rc4(objKey(4), content);

  const chunks: Uint8Array[] = [];
  const offsets: number[] = [];
  let pos = 0;
  const w = (s: string | Uint8Array) => {
    const b = typeof s === 'string' ? Buffer.from(s, 'latin1') : s;
    chunks.push(b);
    pos += b.length;
  };
  const obj = (n: number, body: () => void) => {
    offsets[n] = pos;
    w(`${n} 0 obj\n`);
    body();
    w('\nendobj\n');
  };
  w('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
  obj(1, () => w('<< /Type /Catalog /Pages 2 0 R >>'));
  obj(2, () => w('<< /Type /Pages /Kids [3 0 R] /Count 1 >>'));
  obj(3, () => w('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>'));
  obj(4, () => {
    w(`<< /Length ${encContent.length} >>\nstream\n`);
    w(encContent);
    w('\nendstream');
  });
  obj(5, () => w('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'));
  obj(6, () => w(`<< /Filter /Standard /V 1 /R 2 /O <${hex(O)}> /U <${hex(U)}> /P ${P} >>`));
  const xref = pos;
  w('xref\n0 7\n0000000000 65535 f \n');
  for (let n = 1; n <= 6; n++) w(`${String(offsets[n]).padStart(10, '0')} 00000 n \n`);
  w(`trailer\n<< /Size 7 /Root 1 0 R /Encrypt 6 0 R /ID [<${hex(id)}> <${hex(id)}>] >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Uint8Array(Buffer.concat(chunks));
}
