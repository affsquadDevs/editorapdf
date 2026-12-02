/**
 * Unit tests for the full-page editor's exporter (app/lib/pdf/exportPdf.ts).
 *
 * Overlay coordinates in the store are normalised (0..1) to what the user SEES in the
 * viewer, i.e. to the pdf.js viewport of the page (CropBox, /Rotate applied, origin top-left).
 * Every position assertion therefore reads the exported PDF back with pdf.js and compares
 * viewport coordinates with the normalised overlay position (see edit-helpers.ts).
 *
 * Tests whose name starts with "BUG:" encode the expected behaviour and FAIL on the current code.
 */
import { describe, it, expect } from 'vitest';
import { PDFName } from 'pdf-lib';
import { exportPdf } from '@/app/lib/pdf/exportPdf';
import type { PdfPage, TextOverlay, ShapeOverlay, ImageOverlay } from '@/app/store/pdfStore';
import {
  makePdf,
  makeOffsetBoxPdf,
  makeAnnotatedPdf,
  makeFormPdf,
  makeOutlinePdf,
  makePng,
  makeJpeg,
  makeWebp,
  toFile,
  loadPdf,
  pageTexts,
  A4,
  LETTER,
} from '../helpers/fixtures';
import { pdfjs, placedTexts, placedBoxes, pageContent, imageXObjectCount, extGStateOpacities, makeOwnerEncryptedPdf } from './edit-helpers';

/** What UploadArea stores for each page: pdf.js viewport size at scale 1. */
async function storePagesFor(bytes: Uint8Array): Promise<PdfPage[]> {
  const lib = await pdfjs();
  const doc = await lib.getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
  const pages: PdfPage[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const vp = (await doc.getPage(i)).getViewport({ scale: 1 });
    pages.push({ id: `page-${i - 1}`, index: i - 1, rotation: 0, deleted: false, overlays: [], images: [], shapes: [], width: vp.width, height: vp.height });
  }
  await doc.destroy();
  return pages;
}

function text(pageId: string, partial: Partial<TextOverlay>): TextOverlay {
  return {
    id: `overlay-${Math.random()}`,
    pageId,
    x: 0.1,
    y: 0.1,
    text: 'Hello',
    fontSize: 16,
    color: '#000000',
    fontFamily: 'Helvetica',
    fontWeight: 'normal',
    fontStyle: 'normal',
    textAlign: 'left',
    ...partial,
  };
}

function shape(pageId: string, partial: Partial<ShapeOverlay>): ShapeOverlay {
  return { id: `shape-${Math.random()}`, pageId, type: 'rectangle', x: 0.1, y: 0.1, width: 0.2, height: 0.1, color: '#ff0000', lineWidth: 2, ...partial };
}

function image(pageId: string, url: string, partial: Partial<ImageOverlay> = {}): ImageOverlay {
  return { id: `image-${Math.random()}`, pageId, x: 0.1, y: 0.1, width: 0.2, height: 0.1, dataUrl: url, ...partial };
}

function dataUrl(bytes: Uint8Array, mime: string): string {
  return `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`;
}

// ---------- page operations ----------------------------------------------------------

describe('exportPdf - page operations', () => {
  it('keeps every page, in order, when nothing was edited', async () => {
    const src = await makePdf({ pages: 3 });
    const out = await exportPdf(toFile(src, 'a.pdf'), await storePagesFor(src));
    expect(await pageTexts(out)).toEqual(['Page 1', 'Page 2', 'Page 3']);
  });

  it('applies reorder + delete + rotate', async () => {
    const src = await makePdf({ pages: 4 });
    const pages = await storePagesFor(src);
    const reordered = [pages[2], pages[0], pages[1], pages[3]];
    reordered[2] = { ...reordered[2], deleted: true };
    reordered[3] = { ...reordered[3], rotation: 90 };
    reordered[0] = { ...reordered[0], rotation: 270 };
    const out = await exportPdf(toFile(src, 'a.pdf'), reordered);
    expect(await pageTexts(out)).toEqual(['Page 3', 'Page 1', 'Page 4']);
    const doc = await loadPdf(out);
    expect(doc.getPages().map((p) => p.getRotation().angle)).toEqual([270, 0, 90]);
  });

  it('adds the user rotation on top of an existing /Rotate', async () => {
    const src = await makePdf({ pages: 1, rotations: [90] });
    const pages = await storePagesFor(src);
    pages[0].rotation = 90;
    const doc = await loadPdf(await exportPdf(toFile(src, 'a.pdf'), pages));
    expect(doc.getPage(0).getRotation().angle).toBe(180);
  });

  it('BUG: /Rotate is written as a legal value 0/90/180/270 (source 270 + user 180 is written as /Rotate 450)', async () => {
    const src = await makePdf({ pages: 1, rotations: [270] });
    const pages = await storePagesFor(src);
    pages[0].rotation = 180;
    const doc = await loadPdf(await exportPdf(toFile(src, 'a.pdf'), pages));
    expect(doc.getPage(0).getRotation().angle).toBe(90);
  });

  it('keeps mixed page sizes', async () => {
    const src = await makePdf({ pages: 2, sizes: [A4, [LETTER[1], LETTER[0]]] });
    const doc = await loadPdf(await exportPdf(toFile(src, 'a.pdf'), await storePagesFor(src)));
    expect(doc.getPage(0).getSize().width).toBeCloseTo(A4[0], 1);
    expect(doc.getPage(1).getSize().width).toBeCloseTo(LETTER[1], 1);
  });

  it('keeps link annotations of the source pages', async () => {
    const src = await makeAnnotatedPdf();
    const doc = await loadPdf(await exportPdf(toFile(src, 'a.pdf'), await storePagesFor(src)));
    expect(doc.getPage(0).node.Annots()?.size()).toBe(3);
  });

  it('BUG: exporting a form PDF must keep its fillable form fields (AcroForm is dropped)', async () => {
    const src = await makeFormPdf();
    const doc = await loadPdf(await exportPdf(toFile(src, 'form.pdf'), await storePagesFor(src)));
    const names = doc.getForm().getFields().map((f) => f.getName()).sort();
    expect(names).toEqual(['applicant.agree', 'applicant.country', 'applicant.name']);
  });

  it('BUG: exporting must keep the bookmarks of the source (outline is dropped)', async () => {
    const src = await makeOutlinePdf([
      { title: 'Chapter 1', pageIndex: 0 },
      { title: 'Chapter 2', pageIndex: 1 },
    ]);
    const doc = await loadPdf(await exportPdf(toFile(src, 'a.pdf'), await storePagesFor(src)));
    expect(doc.catalog.get(PDFName.of('Outlines'))).toBeDefined();
  });

  it('BUG: exporting must keep document metadata (title/author are dropped)', async () => {
    const src = await makePdf({ pages: 1, title: 'Quarterly report', author: 'Jane' });
    const doc = await loadPdf(await exportPdf(toFile(src, 'a.pdf'), await storePagesFor(src)));
    expect(doc.getTitle()).toBe('Quarterly report');
    expect(doc.getAuthor()).toBe('Jane');
  });

  it('permission-protected PDF (owner password only): pdf.js opens it, exportPdf rejects with an "encrypted" error (the UI flow is covered in edit-basics.e2e)', async () => {
    const src = makeOwnerEncryptedPdf();
    expect(await pageTexts(src)).toEqual(['Encrypted page']); // the viewer side opens it with no password
    const pages = await storePagesFor(src);
    pages[0].overlays.push(text(pages[0].id, { text: 'note' }));
    await expect(exportPdf(toFile(src, 'statement.pdf'), pages)).rejects.toThrow(/encrypted/i);
  });
});

// ---------- text overlays ------------------------------------------------------------

describe('exportPdf - text overlays', () => {
  it('draws added text on the right page at the clicked position (plain A4 page)', async () => {
    const src = await makePdf({ pages: 2 });
    const pages = await storePagesFor(src);
    pages[1].overlays.push(text(pages[1].id, { x: 0.25, y: 0.5, text: 'Added here', fontSize: 20 }));
    const out = await exportPdf(toFile(src, 'a.pdf'), pages);

    expect((await pageTexts(out))[0]).toBe('Page 1');
    const added = (await placedTexts(out, 2)).find((i) => i.str === 'Added here')!;
    expect(added).toBeDefined();
    expect(added.vx).toBeGreaterThan(0.25 * added.viewport.width - 1);
    expect(added.vx).toBeLessThan(0.25 * added.viewport.width + 8);
    expect(added.vy).toBeGreaterThan(0.5 * added.viewport.height);
    expect(added.vy).toBeLessThan(0.5 * added.viewport.height + 30);
    expect(added.size).toBeCloseTo(20, 1);
  });

  it('maps font family / bold / italic onto the standard fonts', async () => {
    const src = await makePdf({ pages: 1 });
    const pages = await storePagesFor(src);
    pages[0].overlays.push(text(pages[0].id, { text: 'Serif bold', fontFamily: 'Georgia', fontWeight: 'bold', y: 0.3 }));
    pages[0].overlays.push(text(pages[0].id, { text: 'Mono italic', fontFamily: 'Courier', fontStyle: 'italic', y: 0.4 }));
    const doc = await loadPdf(await exportPdf(toFile(src, 'a.pdf'), pages));
    const fontNames = new Set<string>();
    for (const [, obj] of doc.context.enumerateIndirectObjects()) {
      const base = (obj as any).get?.(PDFName.of('BaseFont'));
      if (base) fontNames.add(String(base));
    }
    expect([...fontNames]).toContain('/Times-Bold');
    expect([...fontNames]).toContain('/Courier-Oblique');
  });

  it('draws the text colour and the background box', async () => {
    const src = await makePdf({ pages: 1 });
    const pages = await storePagesFor(src);
    pages[0].overlays.push(text(pages[0].id, { text: 'Red', color: '#ff0000', backgroundColor: '#00ff00', boxWidth: 0.2, boxHeight: 0.04 }));
    const out = await exportPdf(toFile(src, 'a.pdf'), pages);
    const content = pageContent(await loadPdf(out), 0);
    expect(content).toMatch(/1 0 0 rg/);
    expect(content).toMatch(/0 1 0 rg/);
    const box = (await placedBoxes(out)).find((b) => b.kind === 'path')!;
    expect(box.left / box.viewport.width).toBeCloseTo(0.1, 2);
    expect(box.top / box.viewport.height).toBeCloseTo(0.1, 2);
    expect(box.width / box.viewport.width).toBeCloseTo(0.2, 2);
    expect(box.height / box.viewport.height).toBeCloseTo(0.04, 2);
  });

  it('a TAB or a garbage colour does not abort the export', async () => {
    const src = await makePdf({ pages: 1 });
    const pages = await storePagesFor(src);
    pages[0].overlays.push(text(pages[0].id, { text: 'Name:\tJohn' }));
    pages[0].shapes.push(shape(pages[0].id, { color: 'red' }));
    const out = await exportPdf(toFile(src, 'a.pdf'), pages);
    expect(pageContent(await loadPdf(out), 0)).not.toMatch(/NaN/);
  });

  it('BUG: Cyrillic text typed by the user must export (WinAnsi StandardFonts throw -> "Export failed")', async () => {
    const src = await makePdf({ pages: 1 });
    const pages = await storePagesFor(src);
    pages[0].overlays.push(text(pages[0].id, { text: 'Привіт, світе' }));
    const out = await exportPdf(toFile(src, 'a.pdf'), pages);
    expect((await pageTexts(out))[0]).toContain('Привіт, світе');
  });

  it('BUG: CJK / emoji / arrows / Polish diacritics must not abort the whole export', async () => {
    const src = await makePdf({ pages: 1 });
    for (const sample of ['日本語のテキスト', 'Done ✅', 'Total ≤ 5 → ok', 'Zażółć gęślą jaźń']) {
      const pages = await storePagesFor(src);
      pages[0].overlays.push(text(pages[0].id, { text: sample }));
      await expect(exportPdf(toFile(src, 'a.pdf'), pages), `text: ${sample}`).resolves.toBeInstanceOf(Uint8Array);
    }
  });

  it('BUG: text on a source page with /Rotate 90 must land where the user placed it, upright', async () => {
    const src = await makePdf({ pages: 1, rotations: [90] });
    const pages = await storePagesFor(src);
    expect(pages[0].width).toBeCloseTo(A4[1], 0); // the viewer shows it landscape
    pages[0].overlays.push(text(pages[0].id, { x: 0.1, y: 0.1, text: 'Stamp', fontSize: 16 }));
    const out = await exportPdf(toFile(src, 'a.pdf'), pages);
    const added = (await placedTexts(out)).find((i) => i.str === 'Stamp')!;
    expect(added).toBeDefined();
    expect(added.vx / added.viewport.width).toBeGreaterThan(0.09);
    expect(added.vx / added.viewport.width).toBeLessThan(0.13);
    expect(added.vy / added.viewport.height).toBeGreaterThan(0.1);
    expect(added.vy / added.viewport.height).toBeLessThan(0.16);
    expect(added.dirX).toBeCloseTo(1, 1); // reads left-to-right, not sideways
    expect(added.dirY).toBeCloseTo(0, 1);
  });

  it('BUG: text on a source page with /Rotate 180 must land where the user placed it, upright', async () => {
    const src = await makePdf({ pages: 1, rotations: [180] });
    const pages = await storePagesFor(src);
    pages[0].overlays.push(text(pages[0].id, { x: 0.1, y: 0.1, text: 'Stamp', fontSize: 16 }));
    const out = await exportPdf(toFile(src, 'a.pdf'), pages);
    const added = (await placedTexts(out)).find((i) => i.str === 'Stamp')!;
    expect(added.vx / added.viewport.width).toBeLessThan(0.13);
    expect(added.vy / added.viewport.height).toBeLessThan(0.16);
    expect(added.dirX).toBeCloseTo(1, 1);
  });

  it('BUG: text on a page with an offset MediaBox + CropBox must land where the user placed it', async () => {
    const src = await makeOffsetBoxPdf();
    const pages = await storePagesFor(src);
    expect(pages[0].width).toBeCloseTo(500, 0); // the viewer shows the CropBox (500 x 700)
    expect(pages[0].height).toBeCloseTo(700, 0);
    pages[0].overlays.push(text(pages[0].id, { x: 0.5, y: 0.5, text: 'Centre', fontSize: 16 }));
    const out = await exportPdf(toFile(src, 'a.pdf'), pages);
    const added = (await placedTexts(out)).find((i) => i.str === 'Centre')!;
    expect(added).toBeDefined();
    expect(added.vx / added.viewport.width).toBeGreaterThan(0.49);
    expect(added.vx / added.viewport.width).toBeLessThan(0.53);
    expect(added.vy / added.viewport.height).toBeGreaterThan(0.5);
    expect(added.vy / added.viewport.height).toBeLessThan(0.55);
  });

  it('BUG: multi-line text must use the editor line spacing (line-height 1) so it stays inside its white box', async () => {
    const src = await makePdf({ pages: 1 });
    const pages = await storePagesFor(src);
    const fontSize = 20;
    // Most generous box the editor can auto-fit: lines * fontSize (CSS line-height: 1) + padding.
    const boxHeightPt = 3 * fontSize + fontSize * 0.375;
    pages[0].overlays.push(
      text(pages[0].id, { x: 0.1, y: 0.2, text: 'line one\nline two\nline three', fontSize, backgroundColor: '#ffffff', boxWidth: 0.4, boxHeight: boxHeightPt / pages[0].height }),
    );
    const out = await exportPdf(toFile(src, 'a.pdf'), pages);
    const last = (await placedTexts(out)).find((i) => i.str === 'line three')!;
    const boxBottom = 0.2 * pages[0].height + boxHeightPt;
    expect(last.vy).toBeLessThanOrEqual(boxBottom);
  });
});

// ---------- shapes -------------------------------------------------------------------

describe('exportPdf - shapes', () => {
  it('draws rectangle / ellipse / highlight at the normalised position', async () => {
    const src = await makePdf({ pages: 1 });
    for (const type of ['rectangle', 'circle', 'highlight'] as const) {
      const pages = await storePagesFor(src);
      pages[0].shapes.push(shape(pages[0].id, { type, x: 0.1, y: 0.2, width: 0.3, height: 0.1, fillColor: '#ffff00' }));
      const out = await exportPdf(toFile(src, 'a.pdf'), pages);
      const box = (await placedBoxes(out)).find((b) => b.kind === 'path')!;
      expect(box, type).toBeDefined();
      expect(box.left / box.viewport.width, type).toBeCloseTo(0.1, 2);
      expect(box.top / box.viewport.height, type).toBeCloseTo(0.2, 2);
      expect(box.width / box.viewport.width, type).toBeCloseTo(0.3, 2);
      expect(box.height / box.viewport.height, type).toBeCloseTo(0.1, 2);
    }
  });

  it('line and arrow run from the top-left to the bottom-right corner of their box, like the preview', async () => {
    const src = await makePdf({ pages: 1 });
    const pages = await storePagesFor(src);
    pages[0].shapes.push(shape(pages[0].id, { type: 'line', x: 0.1, y: 0.2, width: 0.3, height: 0.1 }));
    const out = await exportPdf(toFile(src, 'a.pdf'), pages);
    const line = (await placedBoxes(out)).find((b) => b.kind === 'path')!;
    const [start, end] = [line.points[0], line.points[line.points.length - 1]];
    expect(start[0] / line.viewport.width).toBeCloseTo(0.1, 2);
    expect(start[1] / line.viewport.height).toBeCloseTo(0.2, 2);
    expect(end[0] / line.viewport.width).toBeCloseTo(0.4, 2);
    expect(end[1] / line.viewport.height).toBeCloseTo(0.3, 2);
  });

  it('highlight is exported as a 30% translucent fill', async () => {
    const src = await makePdf({ pages: 1 });
    const pages = await storePagesFor(src);
    pages[0].shapes.push(shape(pages[0].id, { type: 'highlight', color: '#ffff0080', fillColor: '#ffff0080', fillEnabled: true, strokeEnabled: false }));
    const doc = await loadPdf(await exportPdf(toFile(src, 'a.pdf'), pages));
    expect(pageContent(doc, 0)).toMatch(/1 1 0 rg/);
    expect(extGStateOpacities(doc)).toContain(0.3);
  });

  it('BUG: "Dashed"/"Dotted" line style chosen in Shape Settings must be exported (dashArray is ignored)', async () => {
    const src = await makePdf({ pages: 1 });
    const pages = await storePagesFor(src);
    pages[0].shapes.push(shape(pages[0].id, { type: 'line', dashArray: [5, 5] }));
    pages[0].shapes.push(shape(pages[0].id, { type: 'rectangle', y: 0.5, dashArray: [2, 2] }));
    const content = pageContent(await loadPdf(await exportPdf(toFile(src, 'a.pdf'), pages)), 0);
    expect(content).toMatch(/\[\s*5 5\s*\]\s*0 d/);
    expect(content).toMatch(/\[\s*2 2\s*\]\s*0 d/);
  });

  it('BUG: a shape drawn on a /Rotate 90 source page lands where the user drew it', async () => {
    const src = await makePdf({ pages: 1, rotations: [90] });
    const pages = await storePagesFor(src);
    pages[0].shapes.push(shape(pages[0].id, { x: 0.05, y: 0.1, width: 0.2, height: 0.1 }));
    const out = await exportPdf(toFile(src, 'a.pdf'), pages);
    const box = (await placedBoxes(out)).find((b) => b.kind === 'path')!;
    expect(box.left / box.viewport.width).toBeCloseTo(0.05, 2);
    expect(box.top / box.viewport.height).toBeCloseTo(0.1, 2);
    expect(box.width / box.viewport.width).toBeCloseTo(0.2, 2);
    expect(box.height / box.viewport.height).toBeCloseTo(0.1, 2);
  });

  it('BUG: a shape drawn on a page with offset MediaBox/CropBox lands where the user drew it', async () => {
    const src = await makeOffsetBoxPdf();
    const pages = await storePagesFor(src);
    pages[0].shapes.push(shape(pages[0].id, { x: 0.05, y: 0.1, width: 0.2, height: 0.1 }));
    const out = await exportPdf(toFile(src, 'a.pdf'), pages);
    const box = (await placedBoxes(out)).find((b) => b.kind === 'path')!;
    expect(box.left / box.viewport.width).toBeCloseTo(0.05, 2);
    expect(box.top / box.viewport.height).toBeCloseTo(0.1, 2);
    expect(box.width / box.viewport.width).toBeCloseTo(0.2, 2);
    expect(box.height / box.viewport.height).toBeCloseTo(0.1, 2);
  });
});

// ---------- images -------------------------------------------------------------------

describe('exportPdf - images', () => {
  it('embeds PNG and JPEG overlays at the normalised box, skips deleted ones', async () => {
    const src = await makePdf({ pages: 1 });
    const pages = await storePagesFor(src);
    pages[0].images.push(image(pages[0].id, dataUrl(await makePng(), 'image/png'), { x: 0.1, y: 0.1, width: 0.2, height: 0.1 }));
    pages[0].images.push(image(pages[0].id, dataUrl(await makeJpeg(), 'image/jpeg'), { y: 0.4 }));
    pages[0].images.push(image(pages[0].id, dataUrl(await makePng(), 'image/png'), { y: 0.7, deleted: true }));
    const out = await exportPdf(toFile(src, 'a.pdf'), pages);
    expect(imageXObjectCount(await loadPdf(out))).toBe(2);
    const first = (await placedBoxes(out)).filter((b) => b.kind === 'image')[0];
    expect(first.left / first.viewport.width).toBeCloseTo(0.1, 2);
    expect(first.top / first.viewport.height).toBeCloseTo(0.1, 2);
    expect(first.width / first.viewport.width).toBeCloseTo(0.2, 2);
    expect(first.height / first.viewport.height).toBeCloseTo(0.1, 2);
  });

  it('BUG: a WebP image (accepted by the image picker and shown in the editor) must not silently vanish from the export', async () => {
    const src = await makePdf({ pages: 1 });
    const pages = await storePagesFor(src);
    pages[0].images.push(image(pages[0].id, dataUrl(await makeWebp(), 'image/webp')));
    let threw = false;
    let count = 0;
    try {
      count = imageXObjectCount(await loadPdf(await exportPdf(toFile(src, 'a.pdf'), pages)));
    } catch {
      threw = true;
    }
    // Acceptable: the image is there, or the user is told. NOT acceptable: "Export complete!" without it.
    expect(threw || count === 1).toBe(true);
  });

  it('BUG: an image rotated in Image Settings must still be in the export (page.pushGraphicsState is not a function -> image dropped)', async () => {
    const src = await makePdf({ pages: 1 });
    const pages = await storePagesFor(src);
    pages[0].images.push(image(pages[0].id, dataUrl(await makePng(), 'image/png'), { rotation: 90 }));
    const out = await exportPdf(toFile(src, 'a.pdf'), pages);
    expect(imageXObjectCount(await loadPdf(out))).toBe(1);
    expect((await placedBoxes(out)).filter((b) => b.kind === 'image')).toHaveLength(1);
  });

  it('BUG: image rotation must be clockwise around the box centre, like the CSS rotate() preview', async () => {
    const src = await makePdf({ pages: 1 });
    const pages = await storePagesFor(src);
    pages[0].images.push(image(pages[0].id, dataUrl(await makePng(), 'image/png'), { x: 0.4, y: 0.4, width: 0.2, height: 0.1, rotation: 30 }));
    const out = await exportPdf(toFile(src, 'a.pdf'), pages);
    const img = (await placedBoxes(out)).find((b) => b.kind === 'image')!;
    expect(img, 'rotated image missing from export').toBeDefined();
    // points = unit square corners (0,0) (1,0) (1,1) (0,1) in viewport space (y DOWN).
    // image x-axis = bottom-left -> bottom-right. CSS rotate(30deg) is clockwise on screen => dy > 0.
    const [bl, br] = img.points;
    const angle = (Math.atan2(br[1] - bl[1], br[0] - bl[0]) * 180) / Math.PI;
    expect(angle).toBeCloseTo(30, 0);
    // centre stays at the centre of the box
    const cx = (img.left + img.right) / 2 / img.viewport.width;
    const cy = (img.top + img.bottom) / 2 / img.viewport.height;
    expect(cx).toBeCloseTo(0.5, 2);
    expect(cy).toBeCloseTo(0.45, 2);
  });
});

// ---------- robustness ---------------------------------------------------------------

describe('exportPdf - robustness', () => {
  it('rejects (does not hang) on a corrupt source file', async () => {
    const pages: PdfPage[] = [{ id: 'page-0', index: 0, rotation: 0, deleted: false, overlays: [], images: [], shapes: [], width: 595, height: 842 }];
    await expect(exportPdf(toFile(new TextEncoder().encode('not a pdf'), 'x.pdf'), pages)).rejects.toBeDefined();
  });
});
