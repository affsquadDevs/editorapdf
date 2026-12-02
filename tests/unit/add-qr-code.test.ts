import { describe, it, expect } from 'vitest';
import { PDFName } from 'pdf-lib';
import { addQrCode, MM_TO_PT } from '@/app/lib/pdf/addQrCode';
import {
  makePdf,
  makeFormPdf,
  makeAnnotatedPdf,
  makeOutlinePdf,
  makeOffsetBoxPdf,
  toFile,
  loadPdf,
  pageTexts,
  A4,
  LETTER,
} from '../helpers/fixtures';
import { cropPages } from '@/app/lib/pdf/cropPages';
import { visualImages, makeEncryptedPdf } from './content-a.helpers';

const SIZE = 30 * MM_TO_PT; // UI default: 30 mm

describe('addQrCode - units', () => {
  it('MM_TO_PT converts millimetres to PDF points', () => {
    expect(MM_TO_PT).toBeCloseTo(2.834645, 5);
    expect(25.4 * MM_TO_PT).toBeCloseTo(72, 9);
  });
});

describe('addQrCode - placement on ordinary pages', () => {
  it('draws exactly one square QR of the requested size on every page when pageRange is empty', async () => {
    const file = toFile(await makePdf({ pages: 3 }), 'in.pdf');
    const out = await addQrCode(file, { content: 'https://example.com', size: SIZE, position: { x: 0.5, y: 0.5 } });
    const pages = await visualImages(out);
    expect(pages).toHaveLength(3);
    for (const p of pages) {
      expect(p.images).toHaveLength(1);
      expect(p.images[0].width).toBeCloseTo(SIZE, 2);
      expect(p.images[0].height).toBeCloseTo(SIZE, 2);
      expect(p.images[0].upright).toBe(true);
    }
    // original content is untouched
    expect(await pageTexts(out)).toEqual(['Page 1', 'Page 2', 'Page 3']);
  });

  it('anchors the QR by its CENTRE on the normalized position, y measured from the TOP of the page', async () => {
    const file = toFile(await makePdf({ pages: 1 }), 'in.pdf');
    const out = await addQrCode(file, { content: 'x', size: 100, position: { x: 0.25, y: 0.1 } });
    const [p] = await visualImages(out);
    expect(p.images[0].cx).toBeCloseTo(0.25 * A4[0], 2);
    expect(p.images[0].cy).toBeCloseTo(0.1 * A4[1], 2); // near the TOP
  });

  it('uses each page own size when pages have mixed sizes', async () => {
    const file = toFile(await makePdf({ pages: 2, sizes: [A4, [LETTER[1], LETTER[0]]] }), 'in.pdf');
    const out = await addQrCode(file, { content: 'x', size: 72, position: { x: 0.88, y: 0.9 } });
    const pages = await visualImages(out);
    for (const p of pages) {
      expect(p.images[0].nx).toBeCloseTo(0.88, 3);
      expect(p.images[0].ny).toBeCloseTo(0.9, 3);
    }
  });

  it('embeds a QR bitmap with enough pixels for print (>= 128 px, 4 px per pt)', async () => {
    const file = toFile(await makePdf({ pages: 1 }), 'in.pdf');
    const out = await addQrCode(file, { content: 'https://example.com', size: SIZE });
    const [p] = await visualImages(out);
    expect(p.images[0].pxWidth).toBe(p.images[0].pxHeight);
    expect(p.images[0].pxWidth).toBeGreaterThanOrEqual(128);
  });

  it('works on a single-page PDF', async () => {
    const file = toFile(await makePdf({ pages: 1 }), 'in.pdf');
    const out = await addQrCode(file, { content: 'x', size: SIZE });
    expect((await visualImages(out))[0].images).toHaveLength(1);
  });
});

describe('addQrCode - page range', () => {
  const run = async (pageRange: string | undefined, pages = 4) => {
    const file = toFile(await makePdf({ pages }), 'in.pdf');
    const out = await addQrCode(file, { content: 'x', size: SIZE, pageRange });
    return (await visualImages(out)).map((p) => p.images.length);
  };

  it('undefined / empty / whitespace / "all" / "ALL" = every page', async () => {
    expect(await run(undefined)).toEqual([1, 1, 1, 1]);
    expect(await run('')).toEqual([1, 1, 1, 1]);
    expect(await run('   ')).toEqual([1, 1, 1, 1]);
    expect(await run('all')).toEqual([1, 1, 1, 1]);
    expect(await run('ALL')).toEqual([1, 1, 1, 1]);
  });

  it('"1,3" only stamps pages 1 and 3', async () => {
    expect(await run('1,3')).toEqual([1, 0, 1, 0]);
  });

  it('tolerates spaces: " 1 - 2 , 4 "', async () => {
    expect(await run(' 1 - 2 , 4 ')).toEqual([1, 1, 0, 1]);
  });

  it('duplicates do not stamp a page twice: "2,2,1-2"', async () => {
    expect(await run('2,2,1-2')).toEqual([1, 1, 0, 0]);
  });

  it('reversed range "3-1" is rejected with a clear message', async () => {
    await expect(run('3-1')).rejects.toThrow(/invalid range/i);
  });

  it('garbage "abc" is rejected with a clear message', async () => {
    await expect(run('abc')).rejects.toThrow(/invalid/i);
  });

  it('page "9" of a 4-page PDF is rejected (never silently stamps the last page)', async () => {
    // Expected: either a clear "out of range" error, or the page is simply skipped. Never a QR on a page the user did not ask for.
    let counts: number[] | null = null;
    try {
      counts = await run('9');
    } catch (e) {
      expect(String(e)).toMatch(/range|page/i);
      return;
    }
    expect(counts).toEqual([0, 0, 0, 0]);
  });

  it('page "0" is rejected (never silently stamps page 1)', async () => {
    let counts: number[] | null = null;
    try {
      counts = await run('0');
    } catch (e) {
      expect(String(e)).toMatch(/range|page/i);
      return;
    }
    expect(counts).toEqual([0, 0, 0, 0]);
  });

  it('a range whose END is past the last page is clamped: "2-99" => pages 2..4', async () => {
    expect(await run('2-99')).toEqual([0, 1, 1, 1]);
  });

  it('"8-9" (completely outside a 4-page PDF) is rejected', async () => {
    let counts: number[] | null = null;
    try {
      counts = await run('8-9');
    } catch (e) {
      expect(String(e)).toMatch(/range|page/i);
      return;
    }
    expect(counts).toEqual([0, 0, 0, 0]);
  });
});

describe('addQrCode - content', () => {
  it('rejects empty content', async () => {
    const file = toFile(await makePdf({ pages: 1 }), 'in.pdf');
    await expect(addQrCode(file, { content: '' })).rejects.toThrow(/content is required/i);
  });

  it('accepts Cyrillic, CJK and emoji content (QR byte mode is UTF-8, no WinAnsi limitation)', async () => {
    const file = toFile(await makePdf({ pages: 1 }), 'in.pdf');
    const out = await addQrCode(file, { content: 'Привіт, світе! 你好 🚀', size: SIZE });
    expect((await visualImages(out))[0].images).toHaveLength(1);
  });

  it('content beyond the QR capacity is rejected with an understandable message (no silent truncation)', async () => {
    const file = toFile(await makePdf({ pages: 1 }), 'in.pdf');
    await expect(addQrCode(file, { content: 'a'.repeat(5000), size: SIZE })).rejects.toThrow(/too big|too long|capacity/i);
  });

  it('a 2000-character URL still fits', async () => {
    const file = toFile(await makePdf({ pages: 1 }), 'in.pdf');
    const out = await addQrCode(file, { content: 'https://example.com/?q=' + 'a'.repeat(2000), size: SIZE });
    expect((await visualImages(out))[0].images).toHaveLength(1);
  });
});

describe('addQrCode - rotated pages (/Rotate)', () => {
  for (const rot of [90, 180, 270]) {
    it(`on a /Rotate ${rot} page the QR appears where the preview shows it (normalized to the VISIBLE page) and upright`, async () => {
      const file = toFile(await makePdf({ pages: 1, rotations: [rot] }), 'in.pdf');
      const out = await addQrCode(file, { content: 'https://example.com', size: SIZE, position: { x: 0.88, y: 0.9 } });
      const [p] = await visualImages(out);
      expect(p.rotation).toBe(rot);
      expect(p.images).toHaveLength(1);
      const img = p.images[0];
      expect({ nx: +img.nx.toFixed(3), ny: +img.ny.toFixed(3) }).toEqual({ nx: 0.88, ny: 0.9 });
      expect(img.width).toBeCloseTo(SIZE, 1);
      expect(img.height).toBeCloseTo(SIZE, 1);
      expect(img.upright).toBe(true);
    });
  }
});

describe('addQrCode - MediaBox / CropBox not at 0,0', () => {
  it('the QR lands at the requested spot of the VISIBLE page (CropBox), not relative to 0,0', async () => {
    const file = toFile(await makeOffsetBoxPdf(), 'offset.pdf');
    const out = await addQrCode(file, { content: 'https://example.com', size: SIZE, position: { x: 0.5, y: 0.5 } });
    const pages = await visualImages(out);
    for (const p of pages) {
      expect(p.images).toHaveLength(1);
      expect({ nx: +p.images[0].nx.toFixed(3), ny: +p.images[0].ny.toFixed(3) }).toEqual({ nx: 0.5, ny: 0.5 });
    }
  });

  it('with the UI default position (bottom right) the QR is inside the visible page', async () => {
    const file = toFile(await makeOffsetBoxPdf(), 'offset.pdf');
    const out = await addQrCode(file, { content: 'https://example.com', size: SIZE, position: { x: 0.88, y: 0.9 } });
    const [p] = await visualImages(out);
    const img = p.images[0];
    expect(img.left).toBeGreaterThanOrEqual(0);
    expect(img.top).toBeGreaterThanOrEqual(0);
    expect(img.right).toBeLessThanOrEqual(p.width + 0.01);
    expect(img.bottom).toBeLessThanOrEqual(p.height + 0.01);
  });
});

describe('addQrCode - PDF that was cropped with this site\'s own Crop tool (CropBox only)', () => {
  it('the QR sits at the requested spot of the cropped (visible) page - the preview works in CropBox space', async () => {
    const cropped = await cropPages(toFile(await makePdf({ pages: 1 }), 'in.pdf'), {
      margins: { top: 100, right: 100, bottom: 100, left: 100 },
    });
    const out = await addQrCode(toFile(cropped, 'cropped.pdf'), { content: 'https://example.com', size: SIZE, position: { x: 0.88, y: 0.9 } });
    const [p] = await visualImages(out);
    expect(p.width).toBeCloseTo(A4[0] - 200, 1);
    const img = p.images[0];
    expect({ nx: +img.nx.toFixed(3), ny: +img.ny.toFixed(3) }).toEqual({ nx: 0.88, ny: 0.9 });
    expect(img.right).toBeLessThanOrEqual(p.width + 0.01);
    expect(img.bottom).toBeLessThanOrEqual(p.height + 0.01);
  });
});

describe('addQrCode - keeps the rest of the document', () => {
  it('keeps AcroForm fields and their values', async () => {
    const out = await addQrCode(toFile(await makeFormPdf(), 'form.pdf'), { content: 'x', size: SIZE });
    const form = (await loadPdf(out)).getForm();
    expect(form.getFields().map((f) => f.getName()).sort()).toEqual(['applicant.agree', 'applicant.country', 'applicant.name']);
    expect(form.getTextField('applicant.name').getText()).toBe('Jane Doe');
  });

  it('keeps annotations (link, note, highlight)', async () => {
    const out = await addQrCode(toFile(await makeAnnotatedPdf(), 'annot.pdf'), { content: 'x', size: SIZE });
    const doc = await loadPdf(out);
    const annots = doc.getPage(0).node.Annots();
    expect(annots?.size()).toBe(3);
  });

  it('keeps bookmarks and metadata', async () => {
    const src = await makeOutlinePdf([{ title: 'One', pageIndex: 0 }, { title: 'Two', pageIndex: 1 }], { pages: 2, title: 'My Title', author: 'Me' });
    const out = await addQrCode(toFile(src, 'outline.pdf'), { content: 'x', size: SIZE });
    const doc = await loadPdf(out);
    expect(doc.catalog.has(PDFName.of('Outlines'))).toBe(true);
    expect(doc.getTitle()).toBe('My Title');
    expect(doc.getAuthor()).toBe('Me');
  });
});

describe('addQrCode - bad input files', () => {
  it('zero-byte file rejects (no hang)', async () => {
    await expect(addQrCode(toFile(new Uint8Array(0), 'empty.pdf'), { content: 'x' })).rejects.toThrow();
  });

  it('non-PDF file rejects (no hang)', async () => {
    await expect(addQrCode(toFile('hello world', 'note.pdf'), { content: 'x' })).rejects.toThrow();
  });

  it('password-protected PDF produces a user-facing message, not pdf-lib developer advice', async () => {
    const err = await addQrCode(toFile(await makeEncryptedPdf(), 'locked.pdf'), { content: 'x' }).then(
      () => null,
      (e) => e as Error,
    );
    expect(err).toBeInstanceOf(Error);
    expect(err!.message).toMatch(/password|encrypted|protected/i);
    expect(err!.message).not.toMatch(/PDFDocument\.load|ignoreEncryption/);
  });
});
