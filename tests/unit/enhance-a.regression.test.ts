/**
 * Regression tests for the enhance-a fixes (shared image engine, compress, optimize-images,
 * remove-images) that the audit suites do not already pin down.
 */
import { describe, it, expect } from 'vitest';
import sharp from 'sharp';
import { PDFDocument, PDFDict, PDFName, PDFRawStream, StandardFonts, decodePDFRawStream } from 'pdf-lib';
import {
  inspectJpeg,
  undoPngPredictor,
  collectImageXObjects,
  walkResourceHolders,
  deflateUnfilteredStreams,
  recodeImagesInDocument,
} from '@/app/lib/pdf/imageRecode';
import { compressPdfDetailed, compressPdf } from '@/app/lib/pdf/compressPdf';
import { optimizeImagesDetailed } from '@/app/lib/pdf/optimizeImages';
import { removeImagesDetailed, stripImagePainting } from '@/app/lib/pdf/removeImages';
import { isPdfToolError } from '@/app/lib/pdf/pdfErrors';
import { makePdf, makeImagePdf, toFile, loadPdf, pageTexts } from '../helpers/fixtures';
import {
  ENC_USER_PASSWORD_B64,
  b64ToBytes,
  photoJpeg,
  makeImageStampAnnotationPdf,
  pageImages,
  imageStreamsInFile,
  danglingDoOperators,
} from './enhance-a.fixtures';

function latin1(str: string): Uint8Array {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 0xff;
  return out;
}

function text(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return s;
}

/* ------------------------------------------------------------------------------------------ */
/* imageRecode helpers                                                                          */
/* ------------------------------------------------------------------------------------------ */

describe('imageRecode: JPEG inspection', () => {
  it('reports dimensions + component count and strips the EXIF segment (orientation gone, pixels kept)', async () => {
    const raw = Buffer.alloc(40 * 30 * 3, 90);
    const jpg = await sharp(raw, { raw: { width: 40, height: 30, channels: 3 } }).withMetadata({ orientation: 6 }).jpeg().toBuffer();
    expect((await sharp(jpg).metadata()).orientation).toBe(6);
    const info = inspectJpeg(new Uint8Array(jpg));
    expect(info).not.toBeNull();
    expect([info!.width, info!.height, info!.components]).toEqual([40, 30, 3]);
    const meta = await sharp(Buffer.from(info!.withoutExif)).metadata();
    expect(meta.orientation).toBeUndefined();
    expect([meta.width, meta.height]).toEqual([40, 30]);
    expect(info!.withoutExif.length).toBeLessThan(jpg.length);
  });

  it('distinguishes gray (1) and CMYK (4) JPEGs and rejects non-JPEG bytes', async () => {
    const gray = await sharp(Buffer.alloc(16 * 16, 120), { raw: { width: 16, height: 16, channels: 1 } }).toColourspace('b-w').jpeg().toBuffer();
    const cmyk = await sharp({ create: { width: 16, height: 16, channels: 3, background: { r: 200, g: 20, b: 20 } } })
      .toColourspace('cmyk').jpeg().toBuffer();
    expect(inspectJpeg(new Uint8Array(gray))!.components).toBe(1);
    expect(inspectJpeg(new Uint8Array(cmyk))!.components).toBe(4);
    expect(inspectJpeg(latin1('%PDF-1.4 not a jpeg'))).toBeNull();
    expect(inspectJpeg(new Uint8Array([0xff, 0xd8, 0xff]))).toBeNull();
  });
});

describe('imageRecode: PNG predictors', () => {
  it('undoes None / Sub / Up / Average / Paeth rows', () => {
    // 2 colours x 8 bit, 3 columns => 6 bytes per row; filter type byte in front of each row.
    const rows = [
      [0, 1, 2, 3, 4, 5, 6],          // None
      [1, 10, 10, 1, 1, 1, 1],        // Sub: 10 10 11 11 12 12
      [2, 1, 1, 1, 1, 1, 1],          // Up:  11 11 12 12 13 13
      [3, 0, 0, 0, 0, 0, 0],          // Average of (left, up)
      [4, 0, 0, 0, 0, 0, 0],          // Paeth
    ];
    const data = new Uint8Array(rows.flat());
    const out = undoPngPredictor(data, 2, 8, 3)!;
    expect(Array.from(out.subarray(0, 6))).toEqual([1, 2, 3, 4, 5, 6]);
    expect(Array.from(out.subarray(6, 12))).toEqual([10, 10, 11, 11, 12, 12]);
    expect(Array.from(out.subarray(12, 18))).toEqual([11, 11, 12, 12, 13, 13]);
    // Average: floor((left + up) / 2) with left = 0 for the first pixel
    expect(Array.from(out.subarray(18, 24))).toEqual([5, 5, 8, 8, 10, 10]);
    // Paeth with zero deltas reproduces the predictor
    expect(out.subarray(24, 30).every((v) => v > 0)).toBe(true);
    expect(undoPngPredictor(new Uint8Array([9, 1, 2]), 1, 8, 2), 'unknown filter type').toBeNull();
  });
});

async function makePatternImagePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([300, 300]);
  page.drawText('Pattern page', { x: 20, y: 260, size: 18, font });
  const img = await doc.embedJpg(await photoJpeg(40, 40, 80));
  const ctx = doc.context;
  const pattern = ctx.stream('q 50 0 0 50 0 0 cm /Im0 Do Q', {
    Type: 'Pattern',
    PatternType: 1,
    PaintType: 1,
    TilingType: 1,
    BBox: [0, 0, 50, 50],
    XStep: 50,
    YStep: 50,
    Resources: { XObject: { Im0: img.ref } },
  });
  const patternRef = ctx.register(pattern);
  const res = page.node.Resources()!;
  res.set(PDFName.of('Pattern'), ctx.obj({ P0: patternRef }));
  page.node.addContentStream(ctx.register(ctx.stream('/Pattern cs /P0 scn 20 20 200 200 re f')));
  return doc.save();
}

describe('imageRecode: resource walking', () => {
  it('finds images inside tiling patterns and (optionally) annotation appearance streams, deduped by ref', async () => {
    const pattern = await PDFDocument.load(await makePatternImagePdf());
    const kinds: string[] = [];
    walkResourceHolders(pattern, {}, (h) => kinds.push(h.kind));
    expect(kinds).toEqual(['page', 'pattern']);
    expect(collectImageXObjects(pattern)).toHaveLength(1);

    const stamp = await PDFDocument.load(await makeImageStampAnnotationPdf());
    expect(collectImageXObjects(stamp, { includeAnnotations: true })).toHaveLength(1);
    expect(collectImageXObjects(stamp, { includeAnnotations: false })).toHaveLength(0);

    const shared = await PDFDocument.load(await makeImagePdf(3)); // same 2 images on 3 pages
    expect(collectImageXObjects(shared)).toHaveLength(2);
  });

  it('outside a browser every image is reported as skipped and nothing changes', async () => {
    const doc = await PDFDocument.load(await makeImagePdf(1, [40, 30]));
    const before = await doc.save();
    const report = await recodeImagesInDocument(doc, { quality: 0.5, maxLongestSide: 10 });
    expect(report).toMatchObject({ found: 2, recoded: 0, skipped: 2 });
    expect((await doc.save()).length).toBe(before.length);
  });
});

describe('imageRecode: deflateUnfilteredStreams', () => {
  it('deflates raw content streams but leaves XMP metadata uncompressed', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([200, 200]);
    const ctx = doc.context;
    const content = ctx.stream('0 0 m 100 100 l S\n'.repeat(200));
    page.node.set(PDFName.of('Contents'), ctx.obj([ctx.register(content)]));
    const xmp = ctx.stream('<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?>'.repeat(10), { Type: 'Metadata', Subtype: 'XML' });
    doc.catalog.set(PDFName.of('Metadata'), ctx.register(xmp));
    const reloaded = await PDFDocument.load(await doc.save());

    expect(deflateUnfilteredStreams(reloaded)).toBe(1);
    const pageStream = reloaded.getPage(0).node.Contents()!.lookup(0) as PDFRawStream;
    expect(pageStream.dict.lookup(PDFName.of('Filter'))).toBe(PDFName.of('FlateDecode'));
    const meta = reloaded.catalog.lookup(PDFName.of('Metadata')) as PDFRawStream;
    expect(meta.dict.has(PDFName.of('Filter'))).toBe(false);
  });
});

/* ------------------------------------------------------------------------------------------ */
/* compress                                                                                     */
/* ------------------------------------------------------------------------------------------ */

describe('compressPdfDetailed', () => {
  it('keeps Producer / dates untouched and reports sizes; a second pass returns the original unchanged', async () => {
    const input = await makePdf({ pages: 2, title: 'T', producer: 'Fixture Producer' });
    const first = await compressPdfDetailed(toFile(input, 'a.pdf'), { quality: 'high' });
    expect(first.originalSize).toBe(input.length);
    expect(first.compressedSize).toBe(first.bytes.length);
    expect(first.compressedSize).toBeLessThanOrEqual(input.length);
    // updateMetadata:false - pdf-lib's default load stamps its own Producer/ModDate, which would mask the check.
    const doc = await PDFDocument.load(first.bytes, { updateMetadata: false });
    expect(doc.getProducer()).toBe('Fixture Producer');
    expect(doc.getTitle()).toBe('T');
    const inDoc = await PDFDocument.load(input, { updateMetadata: false });
    expect(doc.getModificationDate()?.getTime()).toBe(inDoc.getModificationDate()?.getTime());
    expect(doc.getCreationDate()?.getTime()).toBe(inDoc.getCreationDate()?.getTime());

    const second = await compressPdfDetailed(first.bytes, { quality: 'high' });
    expect(second.unchanged).toBe(true);
    expect(second.bytes).toBe(first.bytes);
  });

  it('removeMetadata clears the text properties but never touches the dates', async () => {
    const input = await makePdf({ pages: 1, title: 'Secret', author: 'Me' });
    const inDoc = await loadPdf(input);
    const out = await loadPdf(await compressPdf(toFile(input, 'a.pdf'), { removeMetadata: true }));
    expect([out.getTitle(), out.getAuthor()]).toEqual(['', '']);
    expect(out.getCreationDate()?.getTime()).toBe(inDoc.getCreationDate()?.getTime());
  });

  it('rejects an encrypted PDF with a PdfToolError PDF_ENCRYPTED', async () => {
    let caught: unknown;
    try {
      await compressPdf(toFile(b64ToBytes(ENC_USER_PASSWORD_B64), 'locked.pdf'));
    } catch (e) {
      caught = e;
    }
    expect(isPdfToolError(caught) && caught.code).toBe('PDF_ENCRYPTED');
  });
});

/* ------------------------------------------------------------------------------------------ */
/* optimize-images                                                                              */
/* ------------------------------------------------------------------------------------------ */

describe('optimizeImagesDetailed', () => {
  it('without a browser canvas no image changes and the original bytes come back (unchanged: true)', async () => {
    const input = await makeImagePdf(1, [60, 40]);
    const r = await optimizeImagesDetailed(input, { profile: 'screen' });
    expect(r.images).toMatchObject({ found: 2, recoded: 0 });
    expect(r.unchanged).toBe(true);
    expect(r.bytes).toBe(input);
    expect(r.optimizedSize).toBe(input.length);
  });

  it('a PDF without images reports found: 0 and is returned unchanged', async () => {
    const input = await makePdf({ pages: 1 });
    const r = await optimizeImagesDetailed(input);
    expect(r.images.found).toBe(0);
    expect(r.unchanged).toBe(true);
  });

  it('rejects an encrypted PDF with a friendly message', async () => {
    await expect(optimizeImagesDetailed(b64ToBytes(ENC_USER_PASSWORD_B64))).rejects.toThrow(/password/i);
  });
});

/* ------------------------------------------------------------------------------------------ */
/* remove-images: tokenizer                                                                      */
/* ------------------------------------------------------------------------------------------ */

describe('stripImagePainting (content-stream tokenizer)', () => {
  it('strips only Do operators of the given names, resolving #xx escapes, and leaves strings / hex / comments alone', () => {
    // "/Im age Do" is the name "Im" followed by the operator "age": not the image, so it must stay.
    const src = latin1('q /Im#20age Do Q /Fm0 Do (/Im age Do) Tj <2F496D2061676520446F> Tj % /Im age Do\n/Im age Do\n');
    const r = stripImagePainting(src, new Set(['Im age']));
    expect(r.removedDo).toBe(1);
    expect(text(r.bytes)).toBe('q   Q /Fm0 Do (/Im age Do) Tj <2F496D2061676520446F> Tj % /Im age Do\n/Im age Do\n');
  });

  it('removes an inline image with an explicit /L and a filtered one without it, keeping the operators around them', () => {
    const withL = latin1('q BI /W 2 /H 2 /BPC 8 /CS /G /F /AHx /L 9 ID\n00ff EI > EI Q 1 0 0 RG');
    const r1 = stripImagePainting(withL, new Set());
    expect(r1.removedInline).toBe(1);
    expect(text(r1.bytes)).toBe('q   Q 1 0 0 RG');

    const noL = latin1('q BI /W 2 /H 2 /BPC 8 /CS /G /F /AHx ID\n00ff ff00>\nEI\nQ BT (EI) Tj ET');
    const r2 = stripImagePainting(noL, new Set());
    expect(r2.removedInline).toBe(1);
    expect(text(r2.bytes)).toBe('q  \nQ BT (EI) Tj ET');
  });

  it('leaves a BI without a findable EI untouched instead of eating the rest of the stream', () => {
    const src = latin1('BI /W 1 /H 1 /BPC 8 /CS /G ID\n\x80 EX BT (keep) Tj ET');
    const r = stripImagePainting(src, new Set());
    expect(r.changed).toBe(false);
    expect(r.bytes).toBe(src);
  });
});

/* ------------------------------------------------------------------------------------------ */
/* remove-images: document structures                                                           */
/* ------------------------------------------------------------------------------------------ */

describe('removeImagesDetailed', () => {
  it('reports the number of distinct images removed and the size drop (two images shared by three pages)', async () => {
    const input = await makeImagePdf(3, [400, 300]);
    const r = await removeImagesDetailed(input);
    expect(r.imagesRemoved).toBe(2);
    expect(r.inlineImagesRemoved).toBe(0);
    expect(r.resultSize).toBe(r.bytes.length);
    expect(r.resultSize).toBeLessThan(r.originalSize);
    expect(await imageStreamsInFile(r.bytes)).toEqual([]);
    expect(await danglingDoOperators(r.bytes)).toEqual([[], [], []]);
  });

  it('removes an image painted through a tiling pattern', async () => {
    const input = await makePatternImagePdf();
    const r = await removeImagesDetailed(input);
    expect(r.imagesRemoved).toBe(1);
    expect(await imageStreamsInFile(r.bytes)).toEqual([]);
    expect(await pageTexts(r.bytes)).toEqual(['Pattern page']);
    const doc = await loadPdf(r.bytes);
    const patterns = doc.getPage(0).node.Resources()!.lookup(PDFName.of('Pattern'), PDFDict);
    const p = patterns.lookup(PDFName.of('P0')) as PDFRawStream;
    expect(p.dict.lookup(PDFName.of('PatternType'))).toBeDefined();
    expect(p.getContentsString()).not.toMatch(/\bDo\b/);
  });

  it('a Form XObject without its own /Resources paints with the page resources: its Do is stripped, no empty /Resources is added', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage([300, 300]);
    const img = await doc.embedJpg(await photoJpeg(40, 40, 80));
    const imgName = page.node.newXObject('Im', img.ref).toString();
    const key = page.node.newFontDictionary('F1', font.ref).toString();
    const form = doc.context.stream(`q 40 0 0 40 10 10 cm ${imgName} Do Q BT ${key} 14 Tf 20 200 Td (FORM TEXT) Tj ET`, {
      Type: 'XObject',
      Subtype: 'Form',
      BBox: [0, 0, 300, 300],
    });
    const formName = page.node.newXObject('Fm', doc.context.register(form)).toString();
    const content = doc.context.stream(`BT ${key} 14 Tf 20 250 Td (PAGE TEXT) Tj ET ${formName} Do`);
    page.node.set(PDFName.of('Contents'), doc.context.obj([doc.context.register(content)]));
    const input = await doc.save();
    expect((await pageImages(input))[0]).toHaveLength(1);

    const r = await removeImagesDetailed(input);
    expect(r.imagesRemoved).toBe(1);
    expect(await pageTexts(r.bytes)).toEqual(['PAGE TEXT FORM TEXT']);
    const out = await loadPdf(r.bytes);
    const xo = out.getPage(0).node.Resources()!.lookup(PDFName.of('XObject'), PDFDict);
    const f = xo.lookup(PDFName.of(formName.slice(1))) as PDFRawStream;
    expect(f.dict.has(PDFName.of('Resources'))).toBe(false);
    expect(f.dict.lookup(PDFName.of('Subtype'))).toBe(PDFName.of('Form'));
    const formContent = text((decodePDFRawStream(f) as unknown as { decode(): Uint8Array }).decode());
    expect(formContent).not.toMatch(/\bDo\b/);
    expect(formContent).toContain('FORM TEXT');
  });

  it('a content stream shared by two pages (same ref) is cleaned for both', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const img = await doc.embedJpg(await photoJpeg(40, 40, 80));
    const p1 = doc.addPage([300, 300]);
    const p2 = doc.addPage([300, 300]);
    const key = p1.node.newFontDictionary('F1', font.ref).toString();
    const n1 = p1.node.newXObject('Im', img.ref).toString();
    p2.node.set(PDFName.of('Resources'), p1.node.Resources()!);
    const shared = doc.context.register(doc.context.stream(`BT ${key} 14 Tf 20 250 Td (SHARED) Tj ET q 40 0 0 40 10 10 cm ${n1} Do Q`));
    p1.node.set(PDFName.of('Contents'), doc.context.obj([shared]));
    p2.node.set(PDFName.of('Contents'), doc.context.obj([shared]));
    const input = await doc.save();

    const r = await removeImagesDetailed(input);
    expect(await danglingDoOperators(r.bytes)).toEqual([[], []]);
    expect(await pageTexts(r.bytes)).toEqual(['SHARED', 'SHARED']);
    expect(await imageStreamsInFile(r.bytes)).toEqual([]);
  });

  it('includeAnnotations: false leaves image stamps in place', async () => {
    const input = await makeImageStampAnnotationPdf();
    const kept = await removeImagesDetailed(input, { includeAnnotations: false });
    expect(kept.imagesRemoved).toBe(0);
    expect(await imageStreamsInFile(kept.bytes)).toHaveLength(1);
    const removed = await removeImagesDetailed(input);
    expect(removed.imagesRemoved).toBe(1);
    expect(await imageStreamsInFile(removed.bytes)).toHaveLength(0);
  });
});
