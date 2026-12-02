/**
 * Fixtures + inspection helpers shared by the enhance-a group tests
 * (compress, optimize-images, remove-images). Not a test file.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {
  PDFDocument,
  PDFName,
  PDFDict,
  PDFArray,
  PDFRef,
  PDFRawStream,
  PDFNumber,
  PDFString,
  StandardFonts,
  decodePDFRawStream,
} from 'pdf-lib';

/* ------------------------------------------------------------------ */
/* Encrypted PDFs (made with pypdf, RC4-128, one page: "Confidential owner text") */
/* ------------------------------------------------------------------ */

/** Owner password only (empty user password): every viewer opens it without asking for a password. */
export const ENC_OWNER_ONLY_B64 =
  'JVBERi0xLjcKJeLjz9MKMSAwIG9iago8PAovUHJvZHVjZXIgPGU2MTIzMTFjOTQ+Cj4+CmVuZG9iagoyIDAgb2JqCjw8Ci9UeXBlIC9QYWdlcwovQ291bnQgMQovS2lkcyBbIDQgMCBSIF0KPj4KZW5kb2JqCjMgMCBvYmoKPDwKL1R5cGUgL0NhdGFsb2cKL1BhZ2VzIDIgMCBSCj4+CmVuZG9iago0IDAgb2JqCjw8Ci9UeXBlIC9QYWdlCi9SZXNvdXJjZXMgPDwKL0ZvbnQgPDwKL0hlbHZldGljYS03MDk4NDgwNzg5IDUgMCBSCj4+Ci9YT2JqZWN0IDw8Cj4+Ci9FeHRHU3RhdGUgPDwKPj4KPj4KL01lZGlhQm94IFsgMCAwIDMwMCAyMDAgXQovQW5ub3RzIFsgXQovQ29udGVudHMgWyA2IDAgUiBdCi9QYXJlbnQgMiAwIFIKPj4KZW5kb2JqCjUgMCBvYmoKPDwKL1R5cGUgL0ZvbnQKL1N1YnR5cGUgL1R5cGUxCi9CYXNlRm9udCAvSGVsdmV0aWNhCi9FbmNvZGluZyAvV2luQW5zaUVuY29kaW5nCj4+CmVuZG9iago2IDAgb2JqCjw8Ci9GaWx0ZXIgL0ZsYXRlRGVjb2RlCi9MZW5ndGggMTE4Cj4+CnN0cmVhbQrd68IHNkLky66ufI4F0miTrxP/Yyrgq6hYpbWg1K3BtbiuyhTTAqEFc2/ofBiTujLDGCpM673L3LAjWvcq3CJfnOL3peu8lhXsmhdRCieVfierjMMkiCfTEbOIUMgJMDy1Q/HiCMrH5XJ+Z2X2QnPcw2zJ5xgJCmVuZHN0cmVhbQplbmRvYmoKNyAwIG9iago8PAovViAyCi9SIDMKL0xlbmd0aCAxMjgKL1AgNDI5NDk2NzI5MgovRmlsdGVyIC9TdGFuZGFyZAovTyA8NWEwYzBiNTVkZWRhNzIzZDZhMWE3N2NhMDIwZTBiZjkxMjczZDAyNzMzYzQ3NDhjNzAwZDllYjlhNmQ2OGEwOT4KL1UgPGExNDZmYzVhNTMxOGMxZmNlMDYyODQwOTYzYzUwYzAwMjhiZjRlNWU0ZTc1OGE0MTY0MDA0ZTU2ZmZmYTAxMDg+Cj4+CmVuZG9iagp4cmVmCjAgOAowMDAwMDAwMDAwIDY1NTM1IGYgCjAwMDAwMDAwMTUgMDAwMDAgbiAKMDAwMDAwMDA1OSAwMDAwMCBuIAowMDAwMDAwMTE4IDAwMDAwIG4gCjAwMDAwMDAxNjcgMDAwMDAgbiAKMDAwMDAwMDM2MSAwMDAwMCBuIAowMDAwMDAwNDU4IDAwMDAwIG4gCjAwMDAwMDA2NDggMDAwMDAgbiAKdHJhaWxlcgo8PAovU2l6ZSA4Ci9Sb290IDMgMCBSCi9JbmZvIDEgMCBSCi9JRCBbIDw2NjM0NjEzMzMyNjM2NTMxMzAzNzY1MzEzNjY1NjE2NDM5NjEzNzM2NjIzNDY2NjQ2MzMyMzYzOTY1MzgzNjY0PiA8NjYzNDYxMzMzMjYzNjUzMTMwMzc2NTMxMzY2NTYxNjQzOTYxMzczNjYyMzQ2NjY0NjMzMjM2Mzk2NTM4MzY2ND4gXQovRW5jcnlwdCA3IDAgUgo+PgpzdGFydHhyZWYKODYzCiUlRU9GCg==';

/** User password "secret": cannot be opened without the password. */
export const ENC_USER_PASSWORD_B64 =
  'JVBERi0xLjcKJeLjz9MKMSAwIG9iago8PAovUHJvZHVjZXIgPGY1YjM1M2M4MjM+Cj4+CmVuZG9iagoyIDAgb2JqCjw8Ci9UeXBlIC9QYWdlcwovQ291bnQgMQovS2lkcyBbIDQgMCBSIF0KPj4KZW5kb2JqCjMgMCBvYmoKPDwKL1R5cGUgL0NhdGFsb2cKL1BhZ2VzIDIgMCBSCj4+CmVuZG9iago0IDAgb2JqCjw8Ci9UeXBlIC9QYWdlCi9SZXNvdXJjZXMgPDwKL0ZvbnQgPDwKL0hlbHZldGljYS03MDk4NDgwNzg5IDUgMCBSCj4+Ci9YT2JqZWN0IDw8Cj4+Ci9FeHRHU3RhdGUgPDwKPj4KPj4KL01lZGlhQm94IFsgMCAwIDMwMCAyMDAgXQovQW5ub3RzIFsgXQovQ29udGVudHMgWyA2IDAgUiBdCi9QYXJlbnQgMiAwIFIKPj4KZW5kb2JqCjUgMCBvYmoKPDwKL1R5cGUgL0ZvbnQKL1N1YnR5cGUgL1R5cGUxCi9CYXNlRm9udCAvSGVsdmV0aWNhCi9FbmNvZGluZyAvV2luQW5zaUVuY29kaW5nCj4+CmVuZG9iago2IDAgb2JqCjw8Ci9GaWx0ZXIgL0ZsYXRlRGVjb2RlCi9MZW5ndGggMTE4Cj4+CnN0cmVhbQp05pfWXiRqwaZIObczXDaefvpPlRa//dZ+ma/mr31k7d5VamtNFdfcKDND1mvVgdVmKSJJnx+eoS8Rrdr7365lOSUc6NeZX2ymDhjv+JWzQvUZIifeEtkhFQeaeOX2yHYLFpBmNNN8LFMwvcCFJ68tOTDrWrwkCmVuZHN0cmVhbQplbmRvYmoKNyAwIG9iago8PAovViAyCi9SIDMKL0xlbmd0aCAxMjgKL1AgNDI5NDk2NzI5MgovRmlsdGVyIC9TdGFuZGFyZAovTyA8MDFkNjI2NzlmNWRiZDBjMzQwNDQ3N2U5NzdiNTZlZjE3MjBiMmY2YmUyYTQ2NDIyNWZiN2U3MmZmYzA1Y2M3Zj4KL1UgPDVkZGZmODY5YTljZjNkNDdjNWQ1NTZhNzY5MzEwMDRiMjhiZjRlNWU0ZTc1OGE0MTY0MDA0ZTU2ZmZmYTAxMDg+Cj4+CmVuZG9iagp4cmVmCjAgOAowMDAwMDAwMDAwIDY1NTM1IGYgCjAwMDAwMDAwMTUgMDAwMDAgbiAKMDAwMDAwMDA1OSAwMDAwMCBuIAowMDAwMDAwMTE4IDAwMDAwIG4gCjAwMDAwMDAxNjcgMDAwMDAgbiAKMDAwMDAwMDM2MSAwMDAwMCBuIAowMDAwMDAwNDU4IDAwMDAwIG4gCjAwMDAwMDA2NDggMDAwMDAgbiAKdHJhaWxlcgo8PAovU2l6ZSA4Ci9Sb290IDMgMCBSCi9JbmZvIDEgMCBSCi9JRCBbIDw2NjM0NjEzMzMyNjM2NTMxMzAzNzY1MzEzNjY1NjE2NDM5NjEzNzM2NjIzNDY2NjQ2MzMyMzYzOTY1MzgzNjY0PiA8NjYzNDYxMzMzMjYzNjUzMTMwMzc2NTMxMzY2NTYxNjQzOTYxMzczNjYyMzQ2NjY0NjMzMjM2Mzk2NTM4MzY2ND4gXQovRW5jcnlwdCA3IDAgUgo+PgpzdGFydHhyZWYKODYzCiUlRU9GCg==';

export const ENC_TEXT = 'Confidential owner text';

export function b64ToBytes(b64: string): Uint8Array {
  return new Uint8Array(Buffer.from(b64, 'base64'));
}

/* ------------------------------------------------------------------ */
/* Photo-like raster data (does not collapse to nothing like a flat colour) */
/* ------------------------------------------------------------------ */

function photoRaw(w: number, h: number, seed = 1): Buffer {
  const raw = Buffer.alloc(w * h * 3);
  let s = seed >>> 0 || 1;
  const rnd = () => {
    // xorshift32 - deterministic noise
    s ^= s << 13; s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5; s >>>= 0;
    return s / 0xffffffff;
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 3;
      const n = rnd() * 36;
      raw[i] = Math.max(0, Math.min(255, 128 + 90 * Math.sin(x / 37) + n));
      raw[i + 1] = Math.max(0, Math.min(255, 128 + 90 * Math.cos(y / 53) + n));
      raw[i + 2] = Math.max(0, Math.min(255, 128 + 90 * Math.sin((x + y) / 71) + n));
    }
  }
  return raw;
}

export async function photoJpeg(w: number, h: number, quality = 92, seed = 1): Promise<Uint8Array> {
  return new Uint8Array(
    await sharp(photoRaw(w, h, seed), { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality }).toBuffer(),
  );
}

export async function photoPng(w: number, h: number, seed = 1): Promise<Uint8Array> {
  return new Uint8Array(
    await sharp(photoRaw(w, h, seed), { raw: { width: w, height: h, channels: 3 } }).png().toBuffer(),
  );
}

/** PNG with a real alpha channel: left half opaque red-ish photo, right half fully transparent. */
export async function alphaPng(w: number, h: number): Promise<Uint8Array> {
  const rgb = photoRaw(w, h, 7);
  const rgba = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      rgba[i * 4] = rgb[i * 3];
      rgba[i * 4 + 1] = rgb[i * 3 + 1];
      rgba[i * 4 + 2] = rgb[i * 3 + 2];
      rgba[i * 4 + 3] = x < w / 2 ? 255 : 0;
    }
  }
  return new Uint8Array(await sharp(rgba, { raw: { width: w, height: h, channels: 4 } }).png().toBuffer());
}

export interface PhotoPdfOptions {
  pages?: number;
  px?: [number, number];
  quality?: number;
  kind?: 'jpeg' | 'png';
  title?: string;
  author?: string;
}

/** Text + one big photo per page (each page gets its own image so nothing is shared). */
export async function makePhotoPdf(opts: PhotoPdfOptions = {}): Promise<Uint8Array> {
  const { pages = 2, px = [1600, 1200], quality = 92, kind = 'jpeg' } = opts;
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pages; i++) {
    const page = doc.addPage([595.28, 841.89]);
    page.drawText(`Photo page ${i + 1}`, { x: 50, y: 780, size: 24, font });
    const img =
      kind === 'jpeg'
        ? await doc.embedJpg(await photoJpeg(px[0], px[1], quality, i + 1))
        : await doc.embedPng(await photoPng(px[0], px[1], i + 1));
    page.drawImage(img, { x: 50, y: 300, width: 480, height: (480 * px[1]) / px[0] });
  }
  if (opts.title) doc.setTitle(opts.title);
  if (opts.author) doc.setAuthor(opts.author);
  return doc.save();
}

/* ------------------------------------------------------------------ */
/* Structural fixtures for remove-images                                 */
/* ------------------------------------------------------------------ */

/**
 * A page whose visible content is drawn through a Form XObject (what `embedPdf`/`drawPage`,
 * InDesign, LaTeX \includegraphics{x.pdf}, watermark tools … produce).
 * `withImage` additionally nests an image inside that form.
 */
export async function makeFormXObjectPdf(withImage = false): Promise<Uint8Array> {
  const src = await PDFDocument.create();
  const sfont = await src.embedFont(StandardFonts.Helvetica);
  const sp = src.addPage([400, 300]);
  sp.drawText('FORM XOBJECT TEXT', { x: 30, y: 250, size: 20, font: sfont });
  if (withImage) {
    const img = await src.embedJpg(await photoJpeg(200, 150, 80));
    sp.drawImage(img, { x: 30, y: 50, width: 200, height: 150 });
  }
  const srcBytes = await src.save();

  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const [embedded] = await doc.embedPdf(srcBytes, [0]);
  const page = doc.addPage([595.28, 841.89]);
  page.drawText('DIRECT PAGE TEXT', { x: 50, y: 780, size: 20, font });
  page.drawPage(embedded, { x: 50, y: 400 });
  return doc.save();
}

/**
 * FPDF/TCPDF-style document: ONE resources dictionary (with every image of the document)
 * shared by all pages. `inherited` puts it on the /Pages node instead of on each page.
 */
export async function makeSharedResourcesPdf(inherited = false): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const pages = [doc.addPage([595.28, 841.89]), doc.addPage([595.28, 841.89])];
  for (let i = 0; i < pages.length; i++) {
    pages[i].drawText(`Shared resources page ${i + 1}`, { x: 50, y: 780, size: 20, font });
    const img = await doc.embedJpg(await photoJpeg(300, 200, 80, i + 1));
    pages[i].drawImage(img, { x: 50, y: 400, width: 300, height: 200 });
  }
  const ctx = doc.context;
  const fonts = ctx.obj({}) as PDFDict;
  const xobjs = ctx.obj({}) as PDFDict;
  for (const p of pages) {
    const res = p.node.Resources()!;
    const f = res.lookupMaybe(PDFName.of('Font'), PDFDict);
    const x = res.lookupMaybe(PDFName.of('XObject'), PDFDict);
    f?.entries().forEach(([k, v]) => fonts.set(k, v));
    x?.entries().forEach(([k, v]) => xobjs.set(k, v));
  }
  const shared = ctx.obj({}) as PDFDict;
  shared.set(PDFName.of('Font'), fonts);
  shared.set(PDFName.of('XObject'), xobjs);
  const sharedRef = ctx.register(shared);
  if (inherited) {
    for (const p of pages) p.node.delete(PDFName.of('Resources'));
    const pagesNode = doc.catalog.Pages();
    pagesNode.set(PDFName.of('Resources'), sharedRef);
  } else {
    for (const p of pages) p.node.set(PDFName.of('Resources'), sharedRef);
  }
  return doc.save();
}

/** Page whose /Contents is an INDIRECT reference to an array of streams (legal, some producers write it). */
export async function makeIndirectContentsArrayPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595.28, 841.89]);
  page.drawText('Indirect contents page', { x: 50, y: 780, size: 20, font });
  const img = await doc.embedJpg(await photoJpeg(300, 200, 80));
  page.drawImage(img, { x: 50, y: 400, width: 300, height: 200 });
  const contents = page.node.Contents();
  if (!(contents instanceof PDFArray)) throw new Error('fixture: expected a direct /Contents array');
  page.node.set(PDFName.of('Contents'), doc.context.register(contents));
  return doc.save();
}

function latin1(str: string): Uint8Array {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 0xff;
  return out;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

/**
 * One page, one uncompressed content stream: text, a 4x4 8-bit gray INLINE image, text.
 * `tricky` puts the byte sequence " EI " inside the image data (legal - the data is binary).
 */
export async function makeInlineImagePdf(tricky = false): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([300, 300]);
  const key = page.node.newFontDictionary('F1', font.ref).toString();
  const data = new Uint8Array(16);
  for (let i = 0; i < 16; i++) data[i] = 0x80 + i * 7; // never whitespace / 'E' / 'I'
  if (tricky) data.set([0x20, 0x45, 0x49, 0x20], 4);
  const content = concat(
    latin1(`BT ${key} 18 Tf 20 250 Td (Before inline) Tj ET\nq 64 0 0 64 20 150 cm\nBI /W 4 /H 4 /BPC 8 /CS /G ID `),
    data,
    latin1(`\nEI\nQ\nBT ${key} 18 Tf 20 100 Td (After inline) Tj ET\n`),
  );
  const ref = doc.context.register(doc.context.stream(content));
  page.node.set(PDFName.of('Contents'), doc.context.obj([ref]));
  return doc.save();
}

/** Literal-string text that happens to contain the words "BI" and, later, "EI". No images at all. */
export async function makeBiEiTextPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([400, 300]);
  const key = page.node.newFontDictionary('F1', font.ref).toString();
  const content = latin1(
    `BT ${key} 14 Tf 20 250 Td (Power BI report) Tj 0 -24 Td (KEEP THIS LINE) Tj 0 -24 Td (Dept EI budget) Tj ET\n`,
  );
  const ref = doc.context.register(doc.context.stream(content));
  page.node.set(PDFName.of('Contents'), doc.context.obj([ref]));
  return doc.save();
}

/** Page with a /Stamp annotation whose appearance stream paints a JPEG (image stamp / scanned signature). */
export async function makeImageStampAnnotationPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([400, 300]);
  page.drawText('Stamped page', { x: 20, y: 250, size: 18, font });
  const img = await doc.embedJpg(await photoJpeg(120, 80, 80));
  const ctx = doc.context;
  const ap = ctx.stream('q 120 0 0 80 0 0 cm /Im0 Do Q', {
    Type: 'XObject',
    Subtype: 'Form',
    BBox: [0, 0, 120, 80],
    Resources: { XObject: { Im0: img.ref } },
  });
  const apRef = ctx.register(ap);
  const annot = ctx.obj({
    Type: 'Annot',
    Subtype: 'Stamp',
    Rect: [20, 100, 140, 180],
    F: 4,
    Contents: PDFString.of('image stamp'),
    AP: { N: apRef },
  });
  page.node.set(PDFName.of('Annots'), ctx.obj([ctx.register(annot)]));
  return doc.save();
}

/** JPEG photo with a soft mask (left half opaque, right half transparent) drawn over a text line. */
export async function makeSMaskJpegPdf(px: [number, number] = [1400, 1000]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595.28, 841.89]);
  page.drawText('Soft mask page', { x: 50, y: 780, size: 24, font });
  const img = await doc.embedJpg(await photoJpeg(px[0], px[1], 92));
  page.drawImage(img, { x: 50, y: 300, width: 480, height: (480 * px[1]) / px[0] });
  await doc.flush();
  const ctx = doc.context;
  const mw = 64;
  const mh = 64;
  const mask = new Uint8Array(mw * mh);
  for (let y = 0; y < mh; y++) for (let x = 0; x < mw; x++) mask[y * mw + x] = x < mw / 2 ? 255 : 0;
  const smask = ctx.flateStream(mask, {
    Type: 'XObject',
    Subtype: 'Image',
    Width: mw,
    Height: mh,
    ColorSpace: 'DeviceGray',
    BitsPerComponent: 8,
  });
  const smaskRef = ctx.register(smask);
  const imgStream = ctx.lookup(img.ref) as PDFRawStream;
  imgStream.dict.set(PDFName.of('SMask'), smaskRef);
  return doc.save();
}

/** CMYK JPEG (what print-oriented PDFs carry): a flat, strongly coloured block. */
export async function makeCmykJpegPdf(px: [number, number] = [1400, 1000]): Promise<Uint8Array> {
  const jpg = await sharp({ create: { width: px[0], height: px[1], channels: 3, background: { r: 230, g: 40, b: 40 } } })
    .toColourspace('cmyk')
    .jpeg({ quality: 95 })
    .toBuffer();
  const doc = await PDFDocument.create();
  const page = doc.addPage([595.28, 841.89]);
  const img = await doc.embedJpg(new Uint8Array(jpg));
  page.drawImage(img, { x: 0, y: 0, width: 595.28, height: 841.89 });
  return doc.save();
}

/** PNG with an alpha channel (pdf-lib stores it as Flate RGB + Flate gray /SMask) over a text line. */
export async function makeAlphaPngPdf(px: [number, number] = [1400, 1000]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595.28, 841.89]);
  page.drawText('Alpha PNG page', { x: 50, y: 780, size: 24, font });
  const img = await doc.embedPng(await alphaPng(px[0], px[1]));
  page.drawImage(img, { x: 50, y: 300, width: 480, height: (480 * px[1]) / px[0] });
  return doc.save();
}

/**
 * Phone-style JPEG carrying EXIF Orientation=6. PDF viewers ignore EXIF inside DCT streams, browsers'
 * createImageBitmap()/<img> honour it - re-encoding through a canvas must not rotate the picture.
 * Left half black, right half light grey so a rotation is obvious.
 */
export async function makeExifRotatedJpegPdf(px: [number, number] = [1200, 800]): Promise<Uint8Array> {
  const [w, h] = px;
  const raw = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const v = x < w / 2 ? 10 : 220;
      raw.fill(v, (y * w + x) * 3, (y * w + x) * 3 + 3);
    }
  }
  const jpg = await sharp(raw, { raw: { width: w, height: h, channels: 3 } })
    .withMetadata({ orientation: 6 })
    .jpeg({ quality: 92 })
    .toBuffer();
  const doc = await PDFDocument.create();
  const page = doc.addPage([595.28, 841.89]);
  const img = await doc.embedJpg(new Uint8Array(jpg));
  page.drawImage(img, { x: 50, y: 300, width: 480, height: (480 * h) / w });
  return doc.save();
}

/** Grayscale JPEG photo. */
export async function makeGrayJpegPdf(px: [number, number] = [1400, 1000]): Promise<Uint8Array> {
  const jpg = await sharp(Buffer.from(await photoJpeg(px[0], px[1], 95))).greyscale().jpeg({ quality: 92 }).toBuffer();
  const doc = await PDFDocument.create();
  const page = doc.addPage([595.28, 841.89]);
  const img = await doc.embedJpg(new Uint8Array(jpg));
  page.drawImage(img, { x: 50, y: 300, width: 480, height: (480 * px[1]) / px[0] });
  return doc.save();
}

/* ------------------------------------------------------------------ */
/* Inspection helpers                                                    */
/* ------------------------------------------------------------------ */

export interface ImageInfo {
  ref: string;
  width: number;
  height: number;
  filter: string;
  colorSpace: string;
  bytes: number;
  hasSMask: boolean;
}

/** Every image stream that physically exists in the file (referenced or not). */
export async function imageStreamsInFile(bytes: Uint8Array): Promise<ImageInfo[]> {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const out: ImageInfo[] = [];
  for (const [ref, obj] of doc.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue;
    if (obj.dict.lookup(PDFName.of('Subtype')) !== PDFName.of('Image')) continue;
    const num = (k: string) => (obj.dict.lookup(PDFName.of(k)) as PDFNumber | undefined)?.asNumber() ?? 0;
    out.push({
      ref: ref.toString(),
      width: num('Width'),
      height: num('Height'),
      filter: String(obj.dict.lookup(PDFName.of('Filter')) ?? ''),
      colorSpace: String(obj.dict.lookup(PDFName.of('ColorSpace')) ?? ''),
      bytes: obj.getContents().length,
      hasSMask: obj.dict.has(PDFName.of('SMask')),
    });
  }
  return out;
}

/** Images reachable from page resources (recursing into Form XObjects), per page. */
export async function pageImages(bytes: Uint8Array): Promise<ImageInfo[][]> {
  const doc = await PDFDocument.load(bytes);
  const ctx = doc.context;
  const result: ImageInfo[][] = [];
  const walk = (resources: PDFDict | undefined, acc: ImageInfo[], seen: Set<PDFRawStream>) => {
    const xo = resources?.lookupMaybe(PDFName.of('XObject'), PDFDict);
    if (!xo) return;
    for (const [, v] of xo.entries()) {
      const obj = v instanceof PDFRef ? ctx.lookup(v) : v;
      if (!(obj instanceof PDFRawStream) || seen.has(obj)) continue;
      seen.add(obj);
      const subtype = obj.dict.lookup(PDFName.of('Subtype'));
      const num = (k: string) => (obj.dict.lookup(PDFName.of(k)) as PDFNumber | undefined)?.asNumber() ?? 0;
      if (subtype === PDFName.of('Image')) {
        acc.push({
          ref: v instanceof PDFRef ? v.toString() : '',
          width: num('Width'),
          height: num('Height'),
          filter: String(obj.dict.lookup(PDFName.of('Filter')) ?? ''),
          colorSpace: String(obj.dict.lookup(PDFName.of('ColorSpace')) ?? ''),
          bytes: obj.getContents().length,
          hasSMask: obj.dict.has(PDFName.of('SMask')),
        });
      } else if (subtype === PDFName.of('Form')) {
        walk(obj.dict.lookupMaybe(PDFName.of('Resources'), PDFDict), acc, seen);
      }
    }
  };
  for (const page of doc.getPages()) {
    const acc: ImageInfo[] = [];
    const resDictOrRef = page.node.getInheritableAttribute(PDFName.of('Resources'));
    walk(ctx.lookupMaybe(resDictOrRef, PDFDict), acc, new Set());
    result.push(acc);
  }
  return result;
}

function decodeStream(stream: PDFRawStream): Uint8Array {
  return (decodePDFRawStream(stream) as unknown as { decode(): Uint8Array }).decode();
}

function bytesToLatin1(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return s;
}

/** Decoded page content (all content streams concatenated) as a latin-1 string, per page. */
export async function pageContents(bytes: Uint8Array): Promise<string[]> {
  const doc = await PDFDocument.load(bytes);
  const ctx = doc.context;
  return doc.getPages().map((page) => {
    const c = page.node.get(PDFName.of('Contents'));
    const resolved = c instanceof PDFRef ? ctx.lookup(c) : c;
    const streams: PDFRawStream[] = [];
    if (resolved instanceof PDFRawStream) streams.push(resolved);
    else if (resolved instanceof PDFArray) {
      for (let i = 0; i < resolved.size(); i++) {
        const s = ctx.lookup(resolved.get(i));
        if (s instanceof PDFRawStream) streams.push(s);
      }
    }
    return streams.map((s) => bytesToLatin1(decodeStream(s))).join('\n');
  });
}

/** `/Name Do` operators on each page that point at a name missing from the page's /XObject resources. */
export async function danglingDoOperators(bytes: Uint8Array): Promise<string[][]> {
  const doc = await PDFDocument.load(bytes);
  const contents = await pageContents(bytes);
  return doc.getPages().map((page, i) => {
    const resDictOrRef = page.node.getInheritableAttribute(PDFName.of('Resources'));
    const res = doc.context.lookupMaybe(resDictOrRef, PDFDict);
    const xo = res?.lookupMaybe(PDFName.of('XObject'), PDFDict);
    const known = new Set((xo ? xo.keys() : []).map((k) => k.toString()));
    const used: string[] = [];
    const re = /(\/[^\s/<>\[\]()]+)\s+Do\b/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(contents[i])) !== null) used.push(m[1]);
    return used.filter((n) => !known.has(n));
  });
}

/** Form XObjects reachable from each page's resources: their dictionary keys (to check /Subtype, /BBox … survive). */
export async function pageFormXObjects(bytes: Uint8Array): Promise<Array<Array<{ name: string; subtype: string; hasBBox: boolean; hasResources: boolean }>>> {
  const doc = await PDFDocument.load(bytes);
  return doc.getPages().map((page) => {
    const res = page.node.Resources();
    const xo = res?.lookupMaybe(PDFName.of('XObject'), PDFDict);
    if (!xo) return [];
    const out: Array<{ name: string; subtype: string; hasBBox: boolean; hasResources: boolean }> = [];
    for (const [k, v] of xo.entries()) {
      const obj = v instanceof PDFRef ? doc.context.lookup(v) : v;
      if (!(obj instanceof PDFRawStream)) continue;
      const subtype = String(obj.dict.lookup(PDFName.of('Subtype')) ?? '');
      if (subtype === '/Image') continue;
      out.push({
        name: k.toString(),
        subtype,
        hasBBox: obj.dict.has(PDFName.of('BBox')),
        hasResources: obj.dict.has(PDFName.of('Resources')),
      });
    }
    return out;
  });
}

/* ------------------------------------------------------------------ */
/* Rendering with poppler (optional - tests skip themselves when it is missing) */
/* ------------------------------------------------------------------ */

export function findPdftoppm(): string | null {
  for (const p of ['/opt/homebrew/bin/pdftoppm', '/usr/local/bin/pdftoppm', '/usr/bin/pdftoppm']) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

/** Renders page 1 at 36 dpi and returns raw RGB pixels. */
export async function renderFirstPage(bytes: Uint8Array): Promise<{ width: number; height: number; data: Buffer }> {
  const bin = findPdftoppm();
  if (!bin) throw new Error('pdftoppm not available');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'enhance-a-'));
  try {
    const pdfPath = path.join(dir, 'in.pdf');
    fs.writeFileSync(pdfPath, bytes);
    execFileSync(bin, ['-r', '36', '-f', '1', '-l', '1', '-png', pdfPath, path.join(dir, 'out')], { stdio: 'pipe' });
    const png = fs.readdirSync(dir).find((f) => f.endsWith('.png'));
    if (!png) throw new Error('pdftoppm produced no output');
    const { data, info } = await sharp(path.join(dir, png)).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    return { width: info.width, height: info.height, data };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Mean absolute per-channel difference (0-255) between two same-sized renders. */
export function meanAbsDiff(a: { data: Buffer }, b: { data: Buffer }): number {
  const n = Math.min(a.data.length, b.data.length);
  let sum = 0;
  for (let i = 0; i < n; i++) sum += Math.abs(a.data[i] - b.data[i]);
  return sum / n;
}

export function pixelAt(r: { width: number; height: number; data: Buffer }, fx: number, fy: number): [number, number, number] {
  const x = Math.min(r.width - 1, Math.round(fx * r.width));
  const y = Math.min(r.height - 1, Math.round(fy * r.height));
  const i = (y * r.width + x) * 3;
  return [r.data[i], r.data[i + 1], r.data[i + 2]];
}
