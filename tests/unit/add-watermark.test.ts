import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { PDFDocument, PDFName, PDFDict, PDFNumber, PDFHexString } from 'pdf-lib';
import { addWatermark, resolveWatermarkCentre, isWatermarkError, type WatermarkConfig } from '@/app/lib/pdf/addWatermark';
import { setUnicodeFontLoader, UNICODE_FONT_FILES, type UnicodeFontVariant } from '@/app/lib/pdf/unicodeText';
import {
  makePdf,
  makeFormPdf,
  makeAnnotatedPdf,
  makeOutlinePdf,
  makeOffsetBoxPdf,
  makePng,
  makeJpeg,
  makeWebp,
  toFile,
  loadPdf,
  pageTexts,
  A4,
  LETTER,
} from '../helpers/fixtures';
import { findText, findImages, lastContentStream, isInside } from './enhance-b.helpers';

const WM = 'WATERMARK';

// The browser fetches /fonts/DejaVuSans*.ttf for non-Latin text; Node reads public/fonts instead.
const FONT_DIR = path.resolve(__dirname, '..', '..', 'public', 'fonts');
beforeAll(() => {
  setUnicodeFontLoader(async (variant: UnicodeFontVariant) => new Uint8Array(fs.readFileSync(path.join(FONT_DIR, UNICODE_FONT_FILES[variant]))));
});
afterAll(() => setUnicodeFontLoader(null));

/** Same object the UI creates when the user clicks "Add Watermark" (ToolView.tsx ~3797). */
function uiDefault(overrides: Partial<WatermarkConfig> = {}): WatermarkConfig {
  return {
    id: `watermark-${Math.random()}`,
    type: 'text',
    text: WM,
    position: 'diagonal',
    opacity: 30,
    rotation: -45,
    fontSize: 48,
    color: { r: 0.7, g: 0.7, b: 0.7 },
    scale: 0.5,
    ...overrides,
  };
}

const isWm = (s: string) => s.includes(WM);

/** Keeps assertion output small (a resolved Uint8Array would otherwise be dumped byte by byte). */
async function outcome(p: Promise<Uint8Array>): Promise<string> {
  try {
    const bytes = await p;
    return `resolved with ${bytes.length} bytes`;
  } catch (e) {
    return `rejected: ${e instanceof Error ? e.message : String(e)}`;
  }
}

/** What WatermarkPreview shows: centre at (x, 1 - y) of the visible page, CSS rotate(rotation). */
const PREVIEW_POS: Record<string, { x: number; y: number }> = {
  center: { x: 0.5, y: 0.5 },
  diagonal: { x: 0.5, y: 0.5 },
  'top-left': { x: 0.1, y: 0.1 },
  'top-right': { x: 0.9, y: 0.1 },
  'bottom-left': { x: 0.1, y: 0.9 },
  'bottom-right': { x: 0.9, y: 0.9 },
};

async function extGStateOpacities(bytes: Uint8Array, pageIndex = 0): Promise<number[]> {
  const doc = await PDFDocument.load(bytes);
  const res = doc.getPage(pageIndex).node.Resources();
  const gs = res?.lookupMaybe(PDFName.of('ExtGState'), PDFDict);
  const out: number[] = [];
  if (gs) {
    for (const [, v] of gs.entries()) {
      const d = doc.context.lookup(v, PDFDict);
      const ca = d.lookupMaybe(PDFName.of('ca'), PDFNumber);
      if (ca) out.push(ca.asNumber());
    }
  }
  return out;
}

describe('addWatermark - working behaviour', () => {
  it('draws an unrotated text watermark centred on every page (mixed page sizes)', async () => {
    const file = toFile(await makePdf({ pages: 3, sizes: [A4, LETTER, [300, 300]] }), 'in.pdf');
    const out = await addWatermark(file, { watermarks: [uiDefault({ position: 'center', rotation: 0 })] });
    const doc = await loadPdf(out);
    expect(doc.getPageCount()).toBe(3);
    for (let i = 0; i < 3; i++) {
      const hits = await findText(out, i, isWm);
      expect(hits, `page ${i + 1}`).toHaveLength(1);
      expect(hits[0].normCenter.x).toBeCloseTo(0.5, 1);
      expect(hits[0].normCenter.y).toBeCloseTo(0.5, 1);
      expect(Math.abs(hits[0].cssAngle)).toBeLessThan(0.5);
      expect(hits[0].fontSize).toBeCloseTo(48, 0);
    }
    // original text survives
    expect((await pageTexts(out))[0]).toContain('Page 1');
  });

  it.each(['top-left', 'top-right', 'bottom-left', 'bottom-right'] as const)(
    'unrotated text at %s lands where the preview shows it',
    async (position) => {
      const file = toFile(await makePdf({ pages: 1 }), 'in.pdf');
      const out = await addWatermark(file, {
        watermarks: [uiDefault({ position, rotation: 0, fontSize: 20, text: WM })],
      });
      const [hit] = await findText(out, 0, isWm);
      expect(hit.normCenter.x).toBeCloseTo(PREVIEW_POS[position].x, 1);
      expect(hit.normCenter.y).toBeCloseTo(PREVIEW_POS[position].y, 1);
    },
  );

  it('custom position (dragged in the preview) is honoured: customY is measured from the bottom', async () => {
    const file = toFile(await makePdf({ pages: 1 }), 'in.pdf');
    const out = await addWatermark(file, {
      watermarks: [uiDefault({ position: 'custom', customX: 0.3, customY: 0.8, rotation: 0, fontSize: 20 })],
    });
    const [hit] = await findText(out, 0, isWm);
    expect(hit.normCenter.x).toBeCloseTo(0.3, 1);
    expect(hit.normCenter.y).toBeCloseTo(0.2, 1);
  });

  it('per-watermark `pages` restricts the pages, several watermarks are all drawn', async () => {
    const file = toFile(await makePdf({ pages: 3 }), 'in.pdf');
    const out = await addWatermark(file, {
      watermarks: [
        uiDefault({ id: 'a', text: 'ALPHA', rotation: 0, position: 'top-left', pages: [2] }),
        uiDefault({ id: 'b', text: 'BRAVO', rotation: 0, position: 'bottom-right' }),
      ],
    });
    const texts = await pageTexts(out);
    expect(texts[0]).not.toContain('ALPHA');
    expect(texts[1]).toContain('ALPHA');
    expect(texts[2]).not.toContain('ALPHA');
    for (const t of texts) expect(t).toContain('BRAVO');
  });

  it('pageRange option limits pages', async () => {
    const file = toFile(await makePdf({ pages: 4 }), 'in.pdf');
    const out = await addWatermark(file, { watermarks: [uiDefault({ rotation: 0 })], pageRange: '2-3' });
    const texts = await pageTexts(out);
    expect(texts.map((t) => t.includes(WM))).toEqual([false, true, true, false]);
  });

  it('opacity and font size are passed through', async () => {
    const file = toFile(await makePdf({ pages: 1 }), 'in.pdf');
    const out = await addWatermark(file, { watermarks: [uiDefault({ rotation: 0, opacity: 65, fontSize: 100 })] });
    expect(await extGStateOpacities(out)).toEqual([0.65]);
    const [hit] = await findText(out, 0, isWm);
    expect(hit.fontSize).toBeCloseTo(100, 0);
  });

  it('non-zero colour channels are passed through (custom grey/orange)', async () => {
    const file = toFile(await makePdf({ pages: 1 }), 'in.pdf');
    const out = await addWatermark(file, {
      watermarks: [uiDefault({ rotation: 0, color: { r: 1, g: 0.5, b: 0.25 } })],
    });
    expect(await lastContentStream(out, 0)).toMatch(/\b1 0\.5 0\.25 rg\b/);
  });

  it('PNG and JPEG image watermarks are embedded from imageFile (unrotated => centred, scaled)', async () => {
    for (const [bytes, type, name] of [
      [await makePng(200, 100), 'image/png', 'logo.png'],
      [await makeJpeg(200, 100), 'image/jpeg', 'logo.jpg'],
    ] as const) {
      const file = toFile(await makePdf({ pages: 2 }), 'in.pdf');
      const out = await addWatermark(file, {
        watermarks: [
          uiDefault({ type: 'image', text: undefined, imageFile: toFile(bytes, name, type), rotation: 0, position: 'center', scale: 0.5 }),
        ],
      });
      for (const pageIndex of [0, 1]) {
        const imgs = await findImages(out, pageIndex);
        expect(imgs).toHaveLength(1);
        expect(imgs[0].normCenter.x).toBeCloseTo(0.5, 2);
        expect(imgs[0].normCenter.y).toBeCloseTo(0.5, 2);
        expect(imgs[0].bounds.right - imgs[0].bounds.left).toBeCloseTo(100, 0);
        expect(imgs[0].bounds.bottom - imgs[0].bounds.top).toBeCloseTo(50, 0);
      }
    }
  });

  it('image watermark restored from localStorage (imageDataUrl only, no imageFile) is embedded', async () => {
    const png = await makePng(120, 80);
    const jpg = await makeJpeg(120, 80);
    const file = toFile(await makePdf({ pages: 1 }), 'in.pdf');
    const out = await addWatermark(file, {
      watermarks: [
        uiDefault({ id: 'p', type: 'image', text: undefined, rotation: 0, position: 'top-left', imageDataUrl: `data:image/png;base64,${Buffer.from(png).toString('base64')}` }),
        uiDefault({ id: 'j', type: 'image', text: undefined, rotation: 0, position: 'bottom-right', imageDataUrl: `data:image/jpeg;base64,${Buffer.from(jpg).toString('base64')}` }),
      ],
    });
    expect(await findImages(out, 0)).toHaveLength(2);
  });

  it('rejects an unsupported image type with a readable message', async () => {
    const file = toFile(await makePdf({ pages: 1 }), 'in.pdf');
    await expect(
      addWatermark(file, {
        watermarks: [uiDefault({ type: 'image', imageFile: toFile(await makeWebp(), 'x.webp', 'image/webp') })],
      }),
    ).rejects.toThrow(/PNG or JPEG/);
  });

  it('keeps form fields, annotations and bookmarks of the source document', async () => {
    const form = await addWatermark(toFile(await makeFormPdf(), 'f.pdf'), { watermarks: [uiDefault()] });
    const formDoc = await loadPdf(form);
    expect(formDoc.getForm().getFields().map((f) => f.getName()).sort()).toEqual([
      'applicant.agree',
      'applicant.country',
      'applicant.name',
    ]);
    expect(formDoc.getForm().getTextField('applicant.name').getText()).toBe('Jane Doe');

    const annotated = await addWatermark(toFile(await makeAnnotatedPdf(), 'a.pdf'), { watermarks: [uiDefault()] });
    const annots = (await loadPdf(annotated)).getPage(0).node.Annots();
    expect(annots?.size()).toBe(3);

    const outlined = await addWatermark(
      toFile(await makeOutlinePdf([{ title: 'One', pageIndex: 0 }, { title: 'Two', pageIndex: 1 }]), 'o.pdf'),
      { watermarks: [uiDefault()] },
    );
    expect((await loadPdf(outlined)).catalog.get(PDFName.of('Outlines'))).toBeDefined();
  });

  it('gives an error (not a crash) for corrupt, empty and encrypted input', async () => {
    await expect(addWatermark(toFile(new Uint8Array([1, 2, 3, 4]), 'bad.pdf'), { watermarks: [uiDefault()] })).rejects.toThrow();
    await expect(addWatermark(toFile(new Uint8Array(0), 'empty.pdf'), { watermarks: [uiDefault()] })).rejects.toThrow();
    const enc = await PDFDocument.create();
    enc.addPage(A4);
    (enc.context.trailerInfo as any).Encrypt = enc.context.register(
      enc.context.obj({ Filter: 'Standard', V: 1, R: 2, P: -44, O: PDFHexString.of('00'.repeat(32)), U: PDFHexString.of('00'.repeat(32)) }),
    );
    await expect(addWatermark(toFile(await enc.save({ useObjectStreams: false }), 'enc.pdf'), { watermarks: [uiDefault()] })).rejects.toThrow(/password-protected|encrypted/i);
  });
});

describe('addWatermark - fixed defects (regression)', () => {
  it('colour: "Black" quick colour {0,0,0} must produce black text, not 70% grey', async () => {
    const file = toFile(await makePdf({ pages: 1 }), 'in.pdf');
    const out = await addWatermark(file, { watermarks: [uiDefault({ rotation: 0, color: { r: 0, g: 0, b: 0 } })] });
    const stream = await lastContentStream(out, 0);
    const rg = stream.match(/([\d.]+) ([\d.]+) ([\d.]+) rg/);
    expect(rg?.slice(1, 4).map(Number)).toEqual([0, 0, 0]);
  });

  it.each([
    ['Red', { r: 1, g: 0, b: 0 }],
    ['Blue', { r: 0, g: 0, b: 1 }],
    ['Green', { r: 0, g: 1, b: 0 }],
  ])('colour: "%s" quick colour keeps its zero channels (no pastel wash-out)', async (_name, color) => {
    const file = toFile(await makePdf({ pages: 1 }), 'in.pdf');
    const out = await addWatermark(file, { watermarks: [uiDefault({ rotation: 0, color })] });
    const stream = await lastContentStream(out, 0);
    const rg = stream.match(/([\d.]+) ([\d.]+) ([\d.]+) rg/);
    expect(rg?.slice(1, 4).map(Number)).toEqual([color.r, color.g, color.b]);
  });

  it('rotation pivot: the default watermark (diagonal, -45deg, 48pt) must stay centred on the page like in the preview', async () => {
    const file = toFile(await makePdf({ pages: 1 }), 'in.pdf');
    const out = await addWatermark(file, { watermarks: [uiDefault()] });
    const [hit] = await findText(out, 0, isWm);
    const dx = hit.center.x - hit.viewport.width / 2;
    const dy = hit.center.y - hit.viewport.height / 2;
    // allow 12pt for font-metric approximations; today it is ~115pt off
    expect(Math.hypot(dx, dy)).toBeLessThan(12);
  });

  it('rotation direction: rotation -45 must read bottom-left -> top-right, as the preview (CSS rotate(-45deg)) shows', async () => {
    const file = toFile(await makePdf({ pages: 1 }), 'in.pdf');
    const out = await addWatermark(file, { watermarks: [uiDefault()] });
    const [hit] = await findText(out, 0, isWm);
    expect(hit.cssAngle).toBeCloseTo(-45, 0);
  });

  it('rotation pivot: a large rotated watermark must not be pushed off the page (120pt, +60deg, centre)', async () => {
    const file = toFile(await makePdf({ pages: 1 }), 'in.pdf');
    const out = await addWatermark(file, {
      watermarks: [uiDefault({ text: 'DRAFT', fontSize: 120, rotation: 60, position: 'center' })],
    });
    const [hit] = await findText(out, 0, (s) => s.includes('DRAFT'));
    expect(Math.hypot(hit.center.x - hit.viewport.width / 2, hit.center.y - hit.viewport.height / 2)).toBeLessThan(20);
    expect(isInside(hit.bounds, hit.viewport)).toBe(true);
  });

  it('rotation pivot (image): a rotated image watermark must stay centred on its anchor', async () => {
    const file = toFile(await makePdf({ pages: 1 }), 'in.pdf');
    const out = await addWatermark(file, {
      watermarks: [
        uiDefault({ type: 'image', text: undefined, imageFile: toFile(await makePng(400, 200), 'l.png', 'image/png'), position: 'center', rotation: -45, scale: 1 }),
      ],
    });
    const [img] = await findImages(out, 0);
    expect(Math.hypot(img.center.x - img.viewport.width / 2, img.center.y - img.viewport.height / 2)).toBeLessThan(5);
  });

  it.each([90, 180, 270])(
    '/Rotate %i page: "top-left" unrotated watermark must appear upright in the visual top-left corner',
    async (rot) => {
      const file = toFile(await makePdf({ pages: 1, rotations: [rot] }), 'in.pdf');
      const out = await addWatermark(file, {
        watermarks: [uiDefault({ position: 'top-left', rotation: 0, fontSize: 20 })],
      });
      const [hit] = await findText(out, 0, isWm);
      expect(Math.abs(hit.cssAngle)).toBeLessThan(1);
      expect(hit.normCenter.x).toBeCloseTo(0.1, 1);
      expect(hit.normCenter.y).toBeCloseTo(0.1, 1);
    },
  );

  it('offset MediaBox/CropBox: "center" must be the centre of the visible page', async () => {
    const file = toFile(await makeOffsetBoxPdf(), 'in.pdf');
    const out = await addWatermark(file, { watermarks: [uiDefault({ position: 'center', rotation: 0, fontSize: 20 })] });
    const [hit] = await findText(out, 0, isWm);
    expect(hit.normCenter.x).toBeCloseTo(0.5, 1);
    expect(hit.normCenter.y).toBeCloseTo(0.5, 1);
  });

  it('offset MediaBox/CropBox: "bottom-left" watermark must be visible (inside the CropBox)', async () => {
    const file = toFile(await makeOffsetBoxPdf(), 'in.pdf');
    const out = await addWatermark(file, {
      watermarks: [uiDefault({ position: 'bottom-left', rotation: 0, fontSize: 12, text: 'WM' })],
    });
    // pdfjs drops text runs that lie outside the visible page box, so "not found" == "not visible"
    const hits = await findText(out, 0, (s) => s === 'WM');
    expect(hits.length, 'watermark text visible inside the CropBox').toBe(1);
    expect(isInside(hits[0].bounds, hits[0].viewport)).toBe(true);
  });

  it.each([
    ['Cyrillic', 'КОНФІДЕНЦІЙНО'],
    ['Latin-2 (Polish/Czech)', 'Poufność ČŘŽ'],
    ['Greek', 'ΕΜΠΙΣΤΕΥΤΙΚΟ'],
  ])('non-Latin text: %s watermark is stamped with the embedded Unicode font, centred like Latin text', async (_name, text) => {
    const file = toFile(await makePdf({ pages: 1 }), 'in.pdf');
    const out = await addWatermark(file, { watermarks: [uiDefault({ text, rotation: 0, position: 'center' })] });
    const hits = await findText(out, 0, (s) => s.includes(text));
    expect(hits, 'text extractable from the PDF').toHaveLength(1);
    expect(hits[0].normCenter.x).toBeCloseTo(0.5, 1);
    expect(hits[0].normCenter.y).toBeCloseTo(0.5, 1);
    expect(hits[0].fontSize).toBeCloseTo(48, 0);
  });

  it('non-Latin text: CJK (not in DejaVu) gives a readable error outside the browser, never the raw WinAnsi message', async () => {
    // In the browser the lib rasterises such text on a canvas (asserted by the e2e suite).
    const file = toFile(await makePdf({ pages: 1 }), 'in.pdf');
    const result = await outcome(addWatermark(file, { watermarks: [uiDefault({ text: '機密', rotation: 0 })] }));
    expect(result).toMatch(/^rejected/);
    expect(result).not.toMatch(/WinAnsi cannot encode/);
    expect(result).toMatch(/characters/i);
  });

  it('mixed Latin + Cyrillic watermarks share one font decision (both drawn)', async () => {
    const file = toFile(await makePdf({ pages: 1 }), 'in.pdf');
    const out = await addWatermark(file, {
      watermarks: [
        uiDefault({ id: 'a', text: 'DRAFT', rotation: 0, position: 'top-left', fontSize: 20 }),
        uiDefault({ id: 'b', text: 'ЧЕРНЕТКА', rotation: 0, position: 'bottom-right', fontSize: 20 }),
      ],
    });
    const text = (await pageTexts(out))[0];
    expect(text).toContain('DRAFT');
    expect(text).toContain('ЧЕРНЕТКА');
  });

  it.each(['top-left', 'top-right', 'bottom-left', 'bottom-right'] as const)(
    'corner preset %s: the default watermark text (WATERMARK, 48pt, upright) must not be cut off by the page edge',
    async (position) => {
      const file = toFile(await makePdf({ pages: 1 }), 'in.pdf');
      const out = await addWatermark(file, { watermarks: [uiDefault({ position, rotation: 0 })] });
      // pdfjs only reports glyphs that are inside the visible page box, so clipped text shows up truncated
      const visible = (await findText(out, 0, () => true)).map((r) => r.text).join('|');
      expect(visible, 'visible text runs on the page').toContain(WM);
    },
  );

  it('silent no-op: an "image" watermark without any image must not report success with an untouched PDF', async () => {
    const src = await makePdf({ pages: 1 });
    const file = toFile(src, 'in.pdf');
    // user switched the type to Image and never picked a file (ToolView.tsx keeps text:"WATERMARK")
    expect(await outcome(addWatermark(file, { watermarks: [uiDefault({ type: 'image' })] }))).toMatch(/^rejected/);
  });

  it('silent no-op: a text watermark whose text was cleared must not report success with an untouched PDF', async () => {
    const file = toFile(await makePdf({ pages: 1 }), 'in.pdf');
    expect(await outcome(addWatermark(file, { watermarks: [uiDefault({ text: '' })] }))).toMatch(/^rejected/);
  });

  it('stale page filter: watermark restored with pages:[3] applied to a 1-page PDF must not silently do nothing', async () => {
    const file = toFile(await makePdf({ pages: 1 }), 'in.pdf');
    let drawn = false;
    let threw = false;
    try {
      const out = await addWatermark(file, { watermarks: [uiDefault({ rotation: 0, pages: [3] })] });
      drawn = (await pageTexts(out))[0].includes(WM);
    } catch {
      threw = true;
    }
    expect(drawn || threw).toBe(true);
  });

  it('stale page filter: pages outside the document are dropped, the remaining ones are honoured', async () => {
    const file = toFile(await makePdf({ pages: 2 }), 'in.pdf');
    const out = await addWatermark(file, { watermarks: [uiDefault({ rotation: 0, pages: [2, 7, 9] })] });
    expect((await pageTexts(out)).map((t) => t.includes(WM))).toEqual([false, true]);
  });

  it('validation errors carry a code and the 1-based watermark number for the UI', async () => {
    const file = toFile(await makePdf({ pages: 1 }), 'in.pdf');
    for (const [config, code] of [
      [uiDefault({ id: 'ok', rotation: 0 }), null],
      [uiDefault({ type: 'image' }), 'WATERMARK_NO_IMAGE'],
      [uiDefault({ text: '   ' }), 'WATERMARK_NO_TEXT'],
      [uiDefault({ pages: [5] }), 'WATERMARK_NO_PAGES'],
    ] as const) {
      if (!code) continue;
      try {
        await addWatermark(file, { watermarks: [uiDefault({ id: 'first' }), config] });
        throw new Error('did not throw');
      } catch (e) {
        expect(isWatermarkError(e), String(e)).toBe(true);
        if (isWatermarkError(e)) {
          expect(e.code).toBe(code);
          expect(e.index).toBe(2);
        }
      }
    }
    await expect(addWatermark(file, {})).rejects.toMatchObject({ code: 'WATERMARK_NONE' });
  });

  it('corner clamp is identical for the lib and the preview: resolveWatermarkCentre', () => {
    // 312pt wide text at the top-left preset of an A4 page: centre pulled in to half width + margin
    const c = resolveWatermarkCentre(595.28, 841.89, { position: 'top-left', rotation: 0 }, 312, 48);
    expect(c.x).toBeCloseTo(312 / 2 + 10, 5);
    expect(c.y).toBeCloseTo(0.1 * 841.89, 5);
    // a small mark is not moved at all
    const small = resolveWatermarkCentre(595.28, 841.89, { position: 'bottom-right', rotation: 0 }, 40, 12);
    expect(small.x).toBeCloseTo(0.9 * 595.28, 5);
    expect(small.y).toBeCloseTo(0.9 * 841.89, 5);
    // rotated marks use the rotated bounding box
    const rot = resolveWatermarkCentre(595.28, 841.89, { position: 'bottom-left', rotation: 90 }, 300, 48);
    expect(rot.y).toBeCloseTo(841.89 - 300 / 2 - 10, 5);
    // wider than the page: centred on that axis; centre/custom are never clamped
    expect(resolveWatermarkCentre(300, 300, { position: 'top-right', rotation: 0 }, 400, 20).x).toBeCloseTo(150, 5);
    expect(resolveWatermarkCentre(300, 300, { position: 'custom', customX: 0.02, customY: 0.02, rotation: 0 }, 400, 20)).toEqual({ x: 6, y: 294 });
  });

  it('page range option is validated strictly (no silent clamping to the wrong page)', async () => {
    const file = toFile(await makePdf({ pages: 2 }), 'in.pdf');
    await expect(addWatermark(file, { watermarks: [uiDefault()], pageRange: '5' })).rejects.toThrow(/page/i);
    await expect(addWatermark(file, { watermarks: [uiDefault()], pageRange: 'abc' })).rejects.toThrow(/page/i);
  });

  it('rotated watermark on a /Rotate 90 page keeps the preview angle and centre (default diagonal)', async () => {
    const file = toFile(await makePdf({ pages: 1, rotations: [90] }), 'in.pdf');
    const out = await addWatermark(file, { watermarks: [uiDefault()] });
    const [hit] = await findText(out, 0, isWm);
    expect(hit.cssAngle).toBeCloseTo(-45, 0);
    expect(hit.normCenter.x).toBeCloseTo(0.5, 1);
    expect(hit.normCenter.y).toBeCloseTo(0.5, 1);
  });
});
