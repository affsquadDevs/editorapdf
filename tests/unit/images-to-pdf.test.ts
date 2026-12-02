import { describe, it, expect } from 'vitest';
import sharp from 'sharp';
import { PDFDocument, PDFName, PDFDict, PDFRawStream, PDFArray, PDFNumber, decodePDFRawStream } from 'pdf-lib';
import { imagesToPdf, sniffImageFormat, readJpegOrientation } from '@/app/lib/pdf/imagesToPdf';
import { makePng, makeJpeg, toFile, loadPdf } from '../helpers/fixtures';

// ───────────────────────── local helpers ─────────────────────────

type M = [number, number, number, number, number, number];
const mul = (m: M, ctm: M): M => [
  m[0] * ctm[0] + m[1] * ctm[2],
  m[0] * ctm[1] + m[1] * ctm[3],
  m[2] * ctm[0] + m[3] * ctm[2],
  m[2] * ctm[1] + m[3] * ctm[3],
  m[4] * ctm[0] + m[5] * ctm[2] + ctm[4],
  m[4] * ctm[1] + m[5] * ctm[3] + ctm[5],
];

function contentOf(doc: PDFDocument, pageIndex: number): string {
  const page = doc.getPage(pageIndex);
  const contents = page.node.Contents();
  const streams: PDFRawStream[] = [];
  if (contents instanceof PDFArray) {
    for (let i = 0; i < contents.size(); i++) streams.push(doc.context.lookup(contents.get(i)) as PDFRawStream);
  } else if (contents) {
    streams.push(contents as unknown as PDFRawStream);
  }
  return streams
    .map((s) => {
      const anyS = s as any;
      const bytes: Uint8Array = anyS.contents ? decodePDFRawStream(s).decode() : anyS.getUnencodedContents();
      return Buffer.from(bytes).toString('latin1');
    })
    .join('\n');
}

interface Drawn { name: string; x: number; y: number; width: number; height: number }

/** Bounding boxes (in page space) of every `Do` in the page content. */
function drawnImages(doc: PDFDocument, pageIndex: number): Drawn[] {
  const tokens = contentOf(doc, pageIndex).split(/\s+/).filter(Boolean);
  const stack: M[] = [];
  let ctm: M = [1, 0, 0, 1, 0, 0];
  const out: Drawn[] = [];
  const operands: string[] = [];
  for (const t of tokens) {
    if (t === 'q') { stack.push(ctm); operands.length = 0; continue; }
    if (t === 'Q') { ctm = stack.pop() ?? ctm; operands.length = 0; continue; }
    if (t === 'cm') {
      const m = operands.slice(-6).map(Number) as M;
      ctm = mul(m, ctm);
      operands.length = 0;
      continue;
    }
    if (t === 'Do') {
      const name = operands[operands.length - 1];
      const xs = [ctm[4], ctm[0] + ctm[4], ctm[2] + ctm[4], ctm[0] + ctm[2] + ctm[4]];
      const ys = [ctm[5], ctm[1] + ctm[5], ctm[3] + ctm[5], ctm[1] + ctm[3] + ctm[5]];
      const x = Math.min(...xs);
      const y = Math.min(...ys);
      out.push({ name, x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y });
      operands.length = 0;
      continue;
    }
    if (/^[A-Za-z*'"]+$/.test(t)) { operands.length = 0; continue; }
    operands.push(t);
  }
  return out;
}

interface XImg { name: string; width: number; height: number; filter: string; hasSMask: boolean }

function pageXObjects(doc: PDFDocument, pageIndex: number): XImg[] {
  const res = doc.getPage(pageIndex).node.Resources();
  const xo = res?.lookupMaybe(PDFName.of('XObject'), PDFDict);
  if (!xo) return [];
  return xo.entries().map(([key, ref]) => {
    const stream = doc.context.lookup(ref) as PDFRawStream;
    const d = stream.dict;
    const filter = d.get(PDFName.of('Filter'));
    return {
      name: key.decodeText(),
      width: (d.lookup(PDFName.of('Width')) as PDFNumber).asNumber(),
      height: (d.lookup(PDFName.of('Height')) as PDFNumber).asNumber(),
      filter: String(filter),
      hasSMask: d.has(PDFName.of('SMask')),
    };
  });
}

const png = async (w: number, h: number) => toFile(await makePng(w, h), `img-${w}x${h}.png`, 'image/png');
const jpg = async (w: number, h: number) => toFile(await makeJpeg(w, h), `img-${w}x${h}.jpg`, 'image/jpeg');

// ───────────────────────── tests ─────────────────────────

describe('imagesToPdf - defaults used by the UI (A4 portrait, fit, no margin)', () => {
  it('creates one A4 page per image, in upload order', async () => {
    const out = await imagesToPdf([await png(120, 80), await jpg(100, 50), await png(60, 90)], {
      pageSize: 'A4', orientation: 'portrait', fitToPage: true, margin: 0,
    });
    const doc = await loadPdf(out);
    expect(doc.getPageCount()).toBe(3);
    for (const p of doc.getPages()) expect([p.getWidth(), p.getHeight()]).toEqual([595, 842]);
    expect(pageXObjects(doc, 0)).toMatchObject([{ width: 120, height: 80, filter: '/FlateDecode' }]);
    expect(pageXObjects(doc, 1)).toMatchObject([{ width: 100, height: 50, filter: '/DCTDecode' }]);
    expect(pageXObjects(doc, 2)).toMatchObject([{ width: 60, height: 90, filter: '/FlateDecode' }]);
  });

  it('small images are centred and not upscaled', async () => {
    const doc = await loadPdf(await imagesToPdf([await png(120, 80)]));
    const [d] = drawnImages(doc, 0);
    expect(d.width).toBeCloseTo(120, 3);
    expect(d.height).toBeCloseTo(80, 3);
    expect(d.x).toBeCloseTo((595 - 120) / 2, 3);
    expect(d.y).toBeCloseTo((842 - 80) / 2, 3);
  });

  it('large landscape image is scaled down to the page width, aspect ratio kept, fully inside the page', async () => {
    const doc = await loadPdf(await imagesToPdf([await jpg(3000, 2000)]));
    const [d] = drawnImages(doc, 0);
    expect(d.width).toBeCloseTo(595, 3);
    expect(d.height).toBeCloseTo(595 * (2000 / 3000), 3);
    expect(d.x).toBeCloseTo(0, 3);
    expect(d.y).toBeCloseTo((842 - d.height) / 2, 3);
    // original pixels are kept ("maintaining its original quality and resolution")
    expect(pageXObjects(doc, 0)[0]).toMatchObject({ width: 3000, height: 2000 });
  });

  it('tall image is limited by the page height', async () => {
    const doc = await loadPdf(await imagesToPdf([await png(500, 4000)]));
    const [d] = drawnImages(doc, 0);
    expect(d.height).toBeCloseTo(842, 3);
    expect(d.width).toBeCloseTo(842 * (500 / 4000), 3);
    expect(d.x + d.width).toBeLessThanOrEqual(595.001);
  });

  it('throws a clear error for an empty list', async () => {
    await expect(imagesToPdf([])).rejects.toThrow(/no image/i);
  });
});

describe('imagesToPdf - image flavours pdf-lib has to cope with', () => {
  it('PNG with alpha keeps its transparency (SMask)', async () => {
    const buf = await sharp({ create: { width: 50, height: 40, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 0.4 } } }).png().toBuffer();
    const doc = await loadPdf(await imagesToPdf([toFile(new Uint8Array(buf), 'alpha.png', 'image/png')]));
    expect(pageXObjects(doc, 0)[0].hasSMask).toBe(true);
  });

  it('palette, 16-bit, interlaced and grayscale PNGs embed', async () => {
    const base = sharp({ create: { width: 64, height: 48, channels: 3, background: { r: 10, g: 200, b: 90 } } });
    const variants: Array<[string, Buffer]> = [
      ['palette.png', await base.clone().png({ palette: true }).toBuffer()],
      ['interlaced.png', await base.clone().png({ progressive: true }).toBuffer()],
      ['gray.png', await base.clone().grayscale().png().toBuffer()],
      ['deep.png', await base.clone().toColourspace('rgb16').png().toBuffer()],
    ];
    const out = await imagesToPdf(variants.map(([n, b]) => toFile(new Uint8Array(b), n, 'image/png')));
    const doc = await loadPdf(out);
    expect(doc.getPageCount()).toBe(4);
    for (let i = 0; i < 4; i++) expect(pageXObjects(doc, i)[0]).toMatchObject({ width: 64, height: 48 });
  });

  it('progressive, grayscale and CMYK JPEGs embed', async () => {
    const base = sharp({ create: { width: 64, height: 48, channels: 3, background: { r: 10, g: 100, b: 190 } } });
    const variants: Array<[string, Buffer]> = [
      ['progressive.jpg', await base.clone().jpeg({ progressive: true }).toBuffer()],
      ['gray.jpg', await base.clone().grayscale().jpeg().toBuffer()],
      ['cmyk.jpg', await base.clone().toColourspace('cmyk').jpeg().toBuffer()],
    ];
    const doc = await loadPdf(await imagesToPdf(variants.map(([n, b]) => toFile(new Uint8Array(b), n, 'image/jpeg'))));
    expect(doc.getPageCount()).toBe(3);
  });

  it('file without a MIME type falls back to content sniffing (PNG, then JPEG)', async () => {
    const doc = await loadPdf(
      await imagesToPdf([toFile(await makeJpeg(30, 20), 'scan.jfif', ''), toFile(await makePng(30, 20), 'scan', '')]),
    );
    expect(doc.getPageCount()).toBe(2);
  });

  it('a JPEG that carries a .png name/MIME type (very common for downloaded images) still converts (magic bytes win)', async () => {
    // Browsers derive File.type from the extension, so "photo.png" with JPEG bytes arrives as image/png.
    const mislabeled = toFile(await makeJpeg(80, 60), 'photo.png', 'image/png');
    const doc = await loadPdf(await imagesToPdf([mislabeled]));
    expect(doc.getPageCount()).toBe(1);
    expect(pageXObjects(doc, 0)[0]).toMatchObject({ width: 80, height: 60 });
  });

  it('a PNG that carries a .jpg name/MIME type still converts (magic bytes win)', async () => {
    const mislabeled = toFile(await makePng(80, 60), 'screenshot.jpg', 'image/jpeg');
    const doc = await loadPdf(await imagesToPdf([mislabeled]));
    expect(doc.getPageCount()).toBe(1);
    expect(pageXObjects(doc, 0)[0]).toMatchObject({ width: 80, height: 60 });
  });

  it('a non-image file is rejected with the file name in the message', async () => {
    await expect(imagesToPdf([toFile('hello', 'notes.txt', 'text/plain')])).rejects.toThrow(/notes\.txt/);
  });
});

describe('imagesToPdf - library options (not exposed in the UI, but must work when wired up)', () => {
  it('Letter / landscape / margin', async () => {
    const doc = await loadPdf(
      await imagesToPdf([await jpg(3000, 1000)], { pageSize: 'Letter', orientation: 'landscape', margin: 36 }),
    );
    const p = doc.getPage(0);
    expect([p.getWidth(), p.getHeight()]).toEqual([792, 612]);
    const [d] = drawnImages(doc, 0);
    expect(d.x).toBeCloseTo(36, 3);
    expect(d.width).toBeCloseTo(792 - 72, 3);
    expect(d.y).toBeCloseTo((612 - d.height) / 2, 3);
  });

  it('fitToPage=false sizes the page to the image (+margin)', async () => {
    const doc = await loadPdf(await imagesToPdf([await png(300, 200)], { fitToPage: false, margin: 10 }));
    const p = doc.getPage(0);
    expect([p.getWidth(), p.getHeight()]).toEqual([320, 220]);
    const [d] = drawnImages(doc, 0);
    expect([d.x, d.y, d.width, d.height].map((n) => Math.round(n))).toEqual([10, 10, 300, 200]);
  });

  it('Custom page size', async () => {
    const doc = await loadPdf(
      await imagesToPdf([await png(100, 100)], { pageSize: 'Custom', customWidth: 400, customHeight: 300 }),
    );
    expect([doc.getPage(0).getWidth(), doc.getPage(0).getHeight()]).toEqual([400, 300]);
  });
});

describe('imagesToPdf - EXIF orientation (lossless: original JPEG bytes, rotated at draw time)', () => {
  async function exifJpeg(orientation: number, w = 400, h = 200) {
    return sharp({ create: { width: w, height: h, channels: 3, background: { r: 0, g: 0, b: 255 } } })
      .jpeg({ quality: 90 })
      .withMetadata({ orientation })
      .toBuffer();
  }

  it('reads the Orientation tag (II and MM byte order, absent tag)', async () => {
    expect(readJpegOrientation(new Uint8Array(await exifJpeg(6)))).toBe(6);
    expect(readJpegOrientation(new Uint8Array(await exifJpeg(8)))).toBe(8);
    expect(readJpegOrientation(new Uint8Array(await exifJpeg(3)))).toBe(3);
    expect(readJpegOrientation(await makeJpeg(10, 10))).toBe(1);
    // Hand-built APP1 in Motorola (MM) byte order: IFD0 with one SHORT Orientation=8 entry.
    const tiff = Buffer.from([0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 8, 0, 0, 0, 0, 0, 0]);
    const app1 = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
    const mm = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe1, (app1.length + 2) >> 8, (app1.length + 2) & 255]), app1, Buffer.from([0xff, 0xda])]);
    expect(readJpegOrientation(new Uint8Array(mm))).toBe(8);
    expect(readJpegOrientation(new Uint8Array([0xff, 0xd8, 0xff]))).toBe(1);
  });

  it('orientation 6 (phone portrait): drawn box is portrait, JPEG bytes kept (DCTDecode, 400x200 XObject)', async () => {
    const file = toFile(new Uint8Array(await exifJpeg(6)), 'IMG_0001.jpg', 'image/jpeg');
    const doc = await loadPdf(await imagesToPdf([file]));
    const [d] = drawnImages(doc, 0);
    expect(d.width).toBeCloseTo(200, 3);
    expect(d.height).toBeCloseTo(400, 3);
    expect(d.x).toBeCloseTo((595 - 200) / 2, 3);
    expect(d.y).toBeCloseTo((842 - 400) / 2, 3);
    expect(pageXObjects(doc, 0)[0]).toMatchObject({ width: 400, height: 200, filter: '/DCTDecode' });
  });

  it('orientation 8 and 3 keep the image inside the page box', async () => {
    for (const o of [8, 3]) {
      const file = toFile(new Uint8Array(await exifJpeg(o, 3000, 1000)), `o${o}.jpg`, 'image/jpeg');
      const doc = await loadPdf(await imagesToPdf([file]));
      const [d] = drawnImages(doc, 0);
      if (o === 8) {
        expect(d.height).toBeCloseTo(842, 3);
        expect(d.width).toBeCloseTo(842 / 3, 3);
      } else {
        expect(d.width).toBeCloseTo(595, 3);
        expect(d.height).toBeCloseTo(595 / 3, 3);
      }
      expect(d.x).toBeGreaterThanOrEqual(-0.001);
      expect(d.y).toBeGreaterThanOrEqual(-0.001);
      expect(d.x + d.width).toBeLessThanOrEqual(595.001);
      expect(d.y + d.height).toBeLessThanOrEqual(842.001);
    }
  });

  it('fitToPage=false uses the rotated (displayed) size for the page', async () => {
    const file = toFile(new Uint8Array(await exifJpeg(6)), 'o6.jpg', 'image/jpeg');
    const doc = await loadPdf(await imagesToPdf([file], { fitToPage: false }));
    expect([doc.getPage(0).getWidth(), doc.getPage(0).getHeight()]).toEqual([200, 400]);
  });
});

describe('imagesToPdf - format detection from magic bytes', () => {
  it('recognises PNG, JPEG, GIF, BMP, WebP, AVIF, SVG and unknown', async () => {
    expect(sniffImageFormat(await makePng(4, 4))).toBe('png');
    expect(sniffImageFormat(await makeJpeg(4, 4))).toBe('jpeg');
    expect(sniffImageFormat(new Uint8Array(await sharp({ create: { width: 4, height: 4, channels: 3, background: '#fff' } }).gif().toBuffer()))).toBe('gif');
    expect(sniffImageFormat(new Uint8Array(await sharp({ create: { width: 4, height: 4, channels: 3, background: '#fff' } }).webp().toBuffer()))).toBe('webp');
    expect(sniffImageFormat(new TextEncoder().encode('BM\0\0\0\0'))).toBe('bmp');
    expect(sniffImageFormat(new Uint8Array([0, 0, 0, 0x1c, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66]))).toBe('avif');
    expect(sniffImageFormat(new TextEncoder().encode('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBe('svg');
    expect(sniffImageFormat(new TextEncoder().encode('hello'))).toBe('unknown');
  });

  it('GIF/BMP in Node (no canvas) fail with a message naming the file, not "Unknown error"', async () => {
    const gif = new Uint8Array(await sharp({ create: { width: 4, height: 4, channels: 3, background: '#fff' } }).gif().toBuffer());
    await expect(imagesToPdf([toFile(gif, 'anim.gif', 'image/gif')])).rejects.toThrow(/anim\.gif: .*browser/);
  });

  it('corrupt PNG -> readable error naming the file (UPNG throws a string)', async () => {
    const bad = toFile(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]), 'bad.png', 'image/png');
    await expect(imagesToPdf([bad])).rejects.toThrow(/bad\.png: (?!Unknown error)/);
  });
});
