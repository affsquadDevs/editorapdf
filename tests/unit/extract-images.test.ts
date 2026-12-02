import { describe, it, expect } from 'vitest';
import sharp from 'sharp';
import { PDFDocument, PDFName, degrees, drawImage as drawImageOps } from 'pdf-lib';
import { pageImageDrawOrder, extractedImageFileName } from '@/app/lib/pdf/extractImages';
import { makePng, makeJpeg, makeImagePdf } from '../helpers/fixtures';

// extractImages() itself needs pdf.js bitmaps + <canvas> (tests/e2e/extract-images.e2e.test.ts).
// The lossless JPEG path matches pdf.js's decoded images to the original DCTDecode streams by
// drawing order; that mapping is pure pdf-lib and is checked here.

describe('extract-images: original JPEG streams in drawing order', () => {
  it('lists image XObjects in content order; only plain RGB/Gray JPEGs are candidates', async () => {
    const doc = await PDFDocument.load(await makeImagePdf(1, [300, 200]));
    const order = pageImageDrawOrder(doc, 0);
    // makeImagePdf draws the PNG first, then the JPEG
    expect(order).toHaveLength(2);
    expect(order[0]).toBeNull();
    expect(order[1]).toMatchObject({ width: 300, height: 200 });
    expect(order[1]!.bytes[0]).toBe(0xff);
    expect(order[1]!.bytes[1]).toBe(0xd8);
    expect((await sharp(Buffer.from(order[1]!.bytes)).metadata()).format).toBe('jpeg');
  });

  it('repeated draws of one XObject occupy one slot; images inside a Form XObject are expanded in place', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([400, 400]);
    const jpgA = await doc.embedJpg(await makeJpeg(50, 40));
    const png = await doc.embedPng(await makePng(30, 30));
    const jpgB = await doc.embedJpg(await makeJpeg(60, 20));
    const place = { x: 0, y: 0, width: 60, height: 20, rotate: degrees(0), xSkew: degrees(0), ySkew: degrees(0) };
    const form = doc.context.formXObject(drawImageOps('FormImg', { ...place, width: 60, height: 20 }), {
      Resources: { XObject: { FormImg: jpgB.ref } },
      BBox: [0, 0, 100, 100],
    });
    page.node.setXObject(PDFName.of('MyForm'), doc.context.register(form));

    page.drawImage(jpgA, { x: 0, y: 0, width: 50, height: 40 });
    page.drawImage(jpgA, { x: 100, y: 0, width: 50, height: 40 }); // repeat -> no new slot
    page.drawImage(png, { x: 0, y: 100, width: 30, height: 30 });
    page.pushOperators(...drawImageOps('MyForm', { ...place, width: 1, height: 1, y: 200 }));

    const loaded = await PDFDocument.load(await doc.save());
    const order = pageImageDrawOrder(loaded, 0);
    expect(order.map((c) => (c ? `${c.width}x${c.height}` : null))).toEqual(['50x40', null, '60x20']);
  });

  it('CMYK JPEGs and masked images are not raw candidates (pdf.js must decode them)', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([300, 300]);
    const cmyk = await sharp({ create: { width: 20, height: 10, channels: 3, background: { r: 0, g: 160, b: 0 } } }).toColourspace('cmyk').jpeg().toBuffer();
    const alpha = await sharp({ create: { width: 7, height: 4, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 0.5 } } }).png().toBuffer();
    page.drawImage(await doc.embedJpg(cmyk), { x: 0, y: 0, width: 20, height: 10 });
    page.drawImage(await doc.embedPng(alpha), { x: 0, y: 50, width: 7, height: 4 });
    const loaded = await PDFDocument.load(await doc.save());
    expect(pageImageDrawOrder(loaded, 0)).toEqual([null, null]);
  });

  it('names extracted files after the PDF, page and running number', () => {
    const base = { dataUrl: '', pageNumber: 3, index: 2, mimeType: 'image/png' as const, width: 1, height: 1, source: 'canvas' as const };
    expect(extractedImageFileName('catalog', { ...base, format: 'PNG' })).toBe('catalog_page_3_img_2.png');
    expect(extractedImageFileName('catalog', { ...base, format: 'JPEG', mimeType: 'image/jpeg' })).toBe('catalog_page_3_img_2.jpg');
  });
});
