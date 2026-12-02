import { describe, it, expect } from 'vitest';
import sharp from 'sharp';
import { PDFArray, PDFDocument, PDFName, PDFDict, PDFRawStream, PDFStream, StandardFonts, decodePDFRawStream, degrees } from 'pdf-lib';
import {
  parseSizeToBytes,
  formatBytes,
  splitBySize,
  splitBySizeDetailed,
  splitBySizeString,
} from '@/app/lib/pdf/splitBySize';
import { makePdf, makeOutlinePdf, makeFormPdf, makeOffsetBoxPdf, toFile, loadPdf, pageTexts } from '../helpers/fixtures';
import { makeEncryptFlaggedPdf } from '../e2e/organize-c.fixtures';

/** Deterministic pseudo random bytes (incompressible) so page weights are stable. */
function noise(length: number, seed: number): Buffer {
  const buf = Buffer.alloc(length);
  let s = seed >>> 0 || 1;
  for (let i = 0; i < length; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    buf[i] = s >>> 24;
  }
  return buf;
}

/**
 * PDF whose pages each carry their OWN incompressible image of roughly `kb` kilobytes,
 * so that the size of a part is (almost) the sum of the weights of its pages.
 */
async function makeHeavyPdf(pageKb: number[], rotations: number[] = []): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pageKb.length; i++) {
    const page = doc.addPage([595.28, 841.89]);
    page.drawText(`Page ${i + 1}`, { x: 50, y: 760, size: 24, font });
    const side = Math.max(8, Math.round(Math.sqrt((pageKb[i] * 1024) / 3)));
    const png = await sharp(noise(side * side * 3, i + 1), { raw: { width: side, height: side, channels: 3 } })
      .png({ compressionLevel: 0 })
      .toBuffer();
    const img = await doc.embedPng(png);
    page.drawImage(img, { x: 50, y: 300, width: 200, height: 200 });
    if (rotations[i]) page.setRotation(degrees(rotations[i]));
  }
  return doc.save();
}

/**
 * Same content as makeHeavyPdf, but laid out the way FPDF / TCPDF (and every producer that lets pages
 * inherit /Resources from the page tree) write files: ONE shared /Resources dictionary that lists the
 * images of all pages. Each page still only draws its own image.
 */
async function makeSharedResourcesPdf(pageKb: number[]): Promise<Uint8Array> {
  const doc = await PDFDocument.load(await makeHeavyPdf(pageKb));
  const shared = doc.context.obj({ XObject: {}, Font: {} }) as PDFDict;
  const sx = shared.get(PDFName.of('XObject')) as PDFDict;
  const sf = shared.get(PDFName.of('Font')) as PDFDict;
  for (const page of doc.getPages()) {
    const res = page.node.Resources()!;
    res.lookupMaybe(PDFName.of('XObject'), PDFDict)?.entries().forEach(([k, v]) => sx.set(k, v));
    res.lookupMaybe(PDFName.of('Font'), PDFDict)?.entries().forEach(([k, v]) => sf.set(k, v));
  }
  const sharedRef = doc.context.register(shared);
  for (const page of doc.getPages()) page.node.set(PDFName.of('Resources'), sharedRef);
  return doc.save();
}

async function labelsOf(parts: Uint8Array[]): Promise<string[][]> {
  const out: string[][] = [];
  for (const p of parts) out.push(await pageTexts(p));
  return out;
}

describe('parseSizeToBytes', () => {
  it('parses the preset labels used by the UI', () => {
    expect(parseSizeToBytes('5 MB')).toBe(5 * 1024 * 1024);
    expect(parseSizeToBytes('10 MB')).toBe(10 * 1024 * 1024);
    expect(parseSizeToBytes('25 MB')).toBe(25 * 1024 * 1024);
    expect(parseSizeToBytes('50 MB')).toBe(50 * 1024 * 1024);
    expect(parseSizeToBytes('100 MB')).toBe(100 * 1024 * 1024);
  });

  it('parses custom value + unit combinations (KB / MB / GB, decimals, case, spacing)', () => {
    expect(parseSizeToBytes('512 KB')).toBe(512 * 1024);
    expect(parseSizeToBytes('1.5 MB')).toBe(Math.floor(1.5 * 1024 * 1024));
    expect(parseSizeToBytes('2 GB')).toBe(2 * 1024 * 1024 * 1024);
    expect(parseSizeToBytes('10mb')).toBe(10 * 1024 * 1024);
    expect(parseSizeToBytes('  7   kb ')).toBe(7 * 1024);
    expect(parseSizeToBytes('2048')).toBe(2048);
  });

  it('rejects garbage', () => {
    for (const bad of ['', 'abc', '-5 MB', '10 TB', '1,5 MB', 'MB', '10 MB extra', '1e3 KB']) {
      expect(() => parseSizeToBytes(bad), bad).toThrow(/Invalid size format/);
    }
  });

  it('accepts a leading-dot decimal (".5 MB", what <input type=number> yields when the user types .5)', () => {
    expect(parseSizeToBytes('.5 MB')).toBe(512 * 1024);
    expect(parseSizeToBytes('.25MB')).toBe(256 * 1024);
  });

  it('rejects a size that rounds down to zero bytes (no limit a part could ever satisfy)', () => {
    expect(() => parseSizeToBytes('0.0001 KB')).toThrow(/Invalid size format/);
    expect(() => parseSizeToBytes('0 MB')).toThrow(/Invalid size format/);
  });
});

describe('formatBytes', () => {
  it('formats sizes', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1024)).toBe('1.00 KB');
    expect(formatBytes(1536)).toBe('1.50 KB');
    expect(formatBytes(10 * 1024 * 1024)).toBe('10.00 MB');
    expect(formatBytes(3 * 1024 * 1024 * 1024)).toBe('3.00 GB');
  });
});

describe('splitBySize', () => {
  it('returns a single part with every page when the PDF already fits', async () => {
    const file = toFile(await makePdf({ pages: 4 }), 'small.pdf');
    const parts = await splitBySize(file, 5 * 1024 * 1024);
    expect(parts).toHaveLength(1);
    expect(await pageTexts(parts[0])).toEqual(['Page 1', 'Page 2', 'Page 3', 'Page 4']);
  });

  it('splits into parts that are all <= the limit, without losing, duplicating or reordering pages', async () => {
    // 10 pages x ~60 KB, limit 200 KB -> 3 pages per part
    const file = toFile(await makeHeavyPdf(Array(10).fill(60)), 'heavy.pdf');
    const limit = 200 * 1024;
    const parts = await splitBySize(file, limit);
    expect(parts.length).toBeGreaterThan(1);
    for (const p of parts) expect(p.length).toBeLessThanOrEqual(limit);
    const labels = await labelsOf(parts);
    expect(labels.flat()).toEqual(Array.from({ length: 10 }, (_, i) => `Page ${i + 1}`));
    // greedy packing: no part could have taken the first page of the next part
    expect(labels.map((l) => l.length)).toEqual([3, 3, 3, 1]);
  });

  it('packs uneven pages greedily and keeps order', async () => {
    const file = toFile(await makeHeavyPdf([150, 20, 20, 150, 150, 20]), 'uneven.pdf');
    const limit = 200 * 1024;
    const parts = await splitBySize(file, limit);
    for (const p of parts) expect(p.length).toBeLessThanOrEqual(limit);
    expect(await labelsOf(parts)).toEqual([
      ['Page 1', 'Page 2', 'Page 3'],
      ['Page 4'],
      ['Page 5', 'Page 6'],
    ]);
  });

  it('splitBySizeString accepts the UI strings', async () => {
    const file = toFile(await makeHeavyPdf(Array(6).fill(60)), 'heavy.pdf');
    const parts = await splitBySizeString(file, '200 KB');
    expect(parts.length).toBe(2);
    for (const p of parts) expect(p.length).toBeLessThanOrEqual(200 * 1024);
  });

  it('a page that is bigger than the limit is emitted alone and no page is lost (documented fallback)', async () => {
    const file = toFile(await makeHeavyPdf([30, 30, 400, 30, 30]), 'bigpage.pdf');
    const limit = 100 * 1024;
    const parts = await splitBySize(file, limit);
    const labels = await labelsOf(parts);
    expect(labels).toEqual([['Page 1', 'Page 2'], ['Page 3'], ['Page 4', 'Page 5']]);
    expect(parts[0].length).toBeLessThanOrEqual(limit);
    expect(parts[2].length).toBeLessThanOrEqual(limit);
    expect(parts[1].length).toBeGreaterThan(limit); // unavoidable
  });

  it('single-page PDF larger than the limit -> one (oversized) part, not an endless loop', async () => {
    const file = toFile(await makeHeavyPdf([300]), 'one.pdf');
    const parts = await splitBySize(file, 50 * 1024);
    expect(parts).toHaveLength(1);
    expect((await loadPdf(parts[0])).getPageCount()).toBe(1);
  });

  it('keeps /Rotate and page boxes of the copied pages', async () => {
    const file = toFile(await makeHeavyPdf([60, 60, 60, 60], [90, 180, 270, 0]), 'rot.pdf');
    const parts = await splitBySize(file, 150 * 1024);
    const rotations: number[] = [];
    for (const p of parts) for (const pg of (await loadPdf(p)).getPages()) rotations.push(pg.getRotation().angle);
    expect(rotations).toEqual([90, 180, 270, 0]);

    const offset = toFile(await makeOffsetBoxPdf(), 'offset.pdf');
    const [only] = await splitBySize(offset, 5 * 1024 * 1024);
    const pg = (await loadPdf(only)).getPage(0);
    expect(pg.getMediaBox()).toMatchObject({ x: 100, y: 100 });
    expect(pg.getCropBox()).toMatchObject({ x: 120, y: 120, width: 500, height: 700 });
  });

  it('rejects a non-positive limit', async () => {
    const file = toFile(await makePdf({ pages: 2 }), 'a.pdf');
    await expect(splitBySize(file, 0)).rejects.toThrow(/greater than 0/);
    await expect(splitBySize(file, -1)).rejects.toThrow(/greater than 0/);
  });

  it('rejects zero-byte and non-PDF input with an error (no hang)', async () => {
    await expect(splitBySize(toFile(new Uint8Array(0), 'empty.pdf'), 1024)).rejects.toThrow();
    await expect(splitBySize(toFile('hello, I am not a pdf', 'fake.pdf'), 1024)).rejects.toThrow();
  });

  it('PDF with one shared /Resources dict (FPDF/TCPDF style): each part only carries the images its own pages draw', async () => {
    const bytes = await makeSharedResourcesPdf(Array(8).fill(55));
    const limit = 200 * 1024;
    expect(bytes.length).toBeGreaterThan(limit);
    const parts = await splitBySize(toFile(bytes, 'fpdf.pdf'), limit);
    console.log(`shared-resources: whole=${bytes.length} parts=[${parts.map((p) => p.length).join(', ')}]`);
    const labels = await labelsOf(parts);
    expect(labels.flat()).toEqual(Array.from({ length: 8 }, (_, i) => `Page ${i + 1}`));
    // each page only uses ~55 KB of image data, so 3 pages fit into 200 KB
    expect(labels.map((l) => l.length)).toEqual([3, 3, 2]);
    for (const p of parts) expect(p.length).toBeLessThanOrEqual(limit);
    const total = parts.reduce((n, p) => n + p.length, 0);
    expect(total).toBeLessThan(bytes.length * 1.5);
    // resources were pruned, not over-pruned: every output page still owns exactly the image it draws
    for (const p of parts) {
      for (const pg of (await loadPdf(p)).getPages()) {
        const xobjects = pg.node.Resources()!.lookup(PDFName.of('XObject'), PDFDict);
        const names = xobjects.keys().map((k) => k.decodeText());
        expect(names).toHaveLength(1);
        const contents = pg.node.Contents();
        const streams =
          contents instanceof PDFArray
            ? contents.asArray().map((r) => pg.doc.context.lookup(r, PDFStream))
            : [contents as PDFStream];
        const content = streams
          .map((s) => Buffer.from(decodePDFRawStream(s as PDFRawStream).decode()).toString('latin1'))
          .join('\n');
        expect(content).toContain(`/${names[0]} Do`);
      }
    }
  });

  it('encrypted PDF -> rejects with a user-facing message, not the pdf-lib developer hint', async () => {
    const file = toFile(await makeEncryptFlaggedPdf(), 'locked.pdf');
    const err = await splitBySize(file, 1024 * 1024).then(() => null, (e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err!.message).toMatch(/encrypted|password|protected/i);
    expect(err!.message).not.toMatch(/PDFDocument\.load|ignoreEncryption/);
  });

  it('a PDF that already fits the limit is returned unchanged (bookmarks, AcroForm and metadata kept)', async () => {
    const outlined = await makeOutlinePdf(
      [{ title: 'Chapter 1', pageIndex: 0 }, { title: 'Chapter 2', pageIndex: 2 }],
      { pages: 4, title: 'Quarterly report', author: 'Jane' },
    );
    const [part] = await splitBySize(toFile(outlined, 'outlined.pdf'), 10 * 1024 * 1024);
    const doc = await loadPdf(part);
    expect(doc.getTitle()).toBe('Quarterly report');
    expect(doc.catalog.get(PDFName.of('Outlines'))).toBeDefined();

    const [formPart] = await splitBySize(toFile(await makeFormPdf(), 'form.pdf'), 10 * 1024 * 1024);
    const formDoc = await loadPdf(formPart);
    expect(formDoc.getForm().getFields().map((f) => f.getName()).sort()).toEqual([
      'applicant.agree',
      'applicant.country',
      'applicant.name',
    ]);
  });

  it('a table-of-contents page whose /Link annotations point at other pages ([pageRef /Fit], Word / Acrobat / InDesign style) does not drag the linked pages into its part', async () => {
    const doc = await PDFDocument.load(await makeHeavyPdf(Array(8).fill(55)));
    const pages = doc.getPages();
    const annots = pages.slice(1).map((p, i) =>
      doc.context.register(
        doc.context.obj({
          Type: 'Annot',
          Subtype: 'Link',
          Rect: [50, 700 - i * 20, 300, 715 - i * 20],
          Border: [0, 0, 0],
          Dest: [p.ref, PDFName.of('Fit')],
        }),
      ),
    );
    pages[0].node.set(PDFName.of('Annots'), doc.context.obj(annots));
    const bytes = await doc.save();
    const limit = 200 * 1024;
    const parts = await splitBySize(toFile(bytes, 'toc.pdf'), limit);
    const labels = await labelsOf(parts);
    console.log(`toc-links: whole=${bytes.length} parts=[${parts.map((p) => p.length).join(', ')}] pages/part=${JSON.stringify(labels.map((l) => l.length))}`);
    expect(labels.flat()).toEqual(Array.from({ length: 8 }, (_, i) => `Page ${i + 1}`));
    // every page weighs ~55 KB, so each part (3 pages) fits comfortably into 200 KB
    for (const p of parts) expect(p.length).toBeLessThanOrEqual(limit);
  });

  it('handles a 240-page document in reasonable time (the page-by-page re-save loop is quadratic but fast enough)', async () => {
    const pages = 240;
    const bytes = await makeHeavyPdf(Array(pages).fill(12));
    const file = toFile(bytes, 'long.pdf');
    // limit just under the whole document -> first part holds almost every page
    const limit = Math.floor(bytes.length * 0.95);
    const t0 = Date.now();
    const parts = await splitBySize(file, limit);
    const ms = Date.now() - t0;
    console.log(`splitBySize(${pages} pages, ${(bytes.length / 1024 / 1024).toFixed(2)} MB) took ${ms} ms -> ${parts.length} parts`);
    for (const p of parts) expect(p.length).toBeLessThanOrEqual(limit);
    let total = 0;
    for (const p of parts) total += (await loadPdf(p)).getPageCount();
    expect(total).toBe(pages);
    // a single save of the whole doc takes a few dozen ms; 15 s is already >100x that
    expect(ms).toBeLessThan(15_000);
  }, 300_000);
});

describe('splitBySizeDetailed', () => {
  it('flags the parts whose single page alone exceeds the limit and lists their indices', async () => {
    const file = toFile(await makeHeavyPdf([30, 30, 400, 30, 30]), 'bigpage.pdf');
    const limit = 100 * 1024;
    const res = await splitBySizeDetailed(file, limit);
    expect(res.maxSizeBytes).toBe(limit);
    expect(res.parts.map((p) => p.pageIndices)).toEqual([[0, 1], [2], [3, 4]]);
    expect(res.parts.map((p) => p.oversized)).toEqual([false, true, false]);
    expect(res.oversized).toEqual([1]);
    expect(res.parts[1].bytes.length).toBeGreaterThan(limit);
  });

  it('reports no oversized part when every part fits', async () => {
    const file = toFile(await makeHeavyPdf(Array(10).fill(60)), 'heavy.pdf');
    const res = await splitBySizeDetailed(file, 200 * 1024);
    expect(res.oversized).toEqual([]);
    expect(res.parts.every((p) => !p.oversized && p.bytes.length <= 200 * 1024)).toBe(true);
    expect(res.parts.flatMap((p) => p.pageIndices)).toEqual(Array.from({ length: 10 }, (_, i) => i));
  });

  it('a file that fits as-is comes back as the original bytes in one part', async () => {
    const bytes = await makePdf({ pages: 3 });
    const res = await splitBySizeDetailed(toFile(bytes, 'small.pdf'), 10 * 1024 * 1024);
    expect(res.parts).toHaveLength(1);
    expect(Buffer.from(res.parts[0].bytes).equals(Buffer.from(bytes))).toBe(true);
    expect(res.parts[0].pageIndices).toEqual([0, 1, 2]);
  });
});
