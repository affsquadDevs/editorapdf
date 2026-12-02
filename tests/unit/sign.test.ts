import { describe, it, expect } from 'vitest';
import { signPdf } from '@/app/lib/pdf/signPdf';
import {
  makePdf,
  makeFormPdf,
  makeAnnotatedPdf,
  makeOutlinePdf,
  makeOffsetBoxPdf,
  makePng,
  makeJpeg,
  toFile,
  loadPdf,
  pageTexts,
  A4,
  LETTER,
} from '../helpers/fixtures';
import {
  findSignature,
  addedContent,
  viewerNormalized,
  pngDataUrl,
  makeEncryptedLookingPdf,
  PDFName,
} from './security-a.shared';

const [W, H] = A4;

describe('signPdf - working behaviour', () => {
  it('typed signature is drawn on the requested page only, centred on the requested point', async () => {
    const input = await makePdf({ pages: 3 });
    const out = await signPdf(toFile(input, 'in.pdf'), {
      signatureType: 'type',
      signatureData: 'John Doe',
      pageNumber: 2,
      x: 0.25,
      y: 0.2,
      fontSize: 24,
    });
    const texts = await pageTexts(out);
    expect(texts[0]).not.toContain('John Doe');
    expect(texts[1]).toContain('John Doe');
    expect(texts[2]).not.toContain('John Doe');

    const box = await findSignature(out, 1, 'John Doe');
    expect(box).not.toBeNull();
    expect(box!.center.x).toBeCloseTo(0.25 * W, -1); // within ~5pt
    expect(Math.abs(box!.center.y - 0.8 * H)).toBeLessThan(8);
    expect(box!.height).toBeCloseTo(24, 0);
  });

  it('PNG signature is centred on the requested point and fits the requested box keeping aspect ratio', async () => {
    const input = await makePdf({ pages: 2 });
    const png = await makePng(800, 300);
    const out = await signPdf(toFile(input, 'in.pdf'), {
      signatureType: 'draw',
      signatureData: pngDataUrl(png),
      pageNumber: 1,
      x: 0.7,
      y: 0.9,
      width: 200,
      height: 80,
    });
    const box = await findSignature(out, 0);
    expect(box).not.toBeNull();
    expect(box!.center.x).toBeCloseTo(0.7 * W, 1);
    expect(box!.center.y).toBeCloseTo(0.1 * H, 1);
    expect(box!.width).toBeCloseTo(200, 1);
    expect(box!.height).toBeCloseTo(75, 1); // 800x300 -> 200x75
    // untouched page gets no image
    expect((await addedContent(out, 1)).filter((p) => p.kind === 'image')).toHaveLength(0);
  });

  it('JPEG upload is accepted (PNG embed fails, falls back to JPEG)', async () => {
    const input = await makePdf({ pages: 1 });
    const jpg = await makeJpeg(400, 160);
    const out = await signPdf(toFile(input, 'in.pdf'), {
      signatureType: 'image',
      signatureData: pngDataUrl(jpg, 'image/jpeg'),
      pageNumber: 1,
      x: 0.5,
      y: 0.5,
      width: 200,
      height: 80,
    });
    const box = await findSignature(out, 0);
    expect(box!.width).toBeCloseTo(200, 1);
    expect(box!.height).toBeCloseTo(80, 1);
  });

  it('uses the size of the chosen page when pages have mixed sizes', async () => {
    const input = await makePdf({ pages: 2, sizes: [A4, LETTER] });
    const out = await signPdf(toFile(input, 'in.pdf'), {
      signatureType: 'draw',
      signatureData: pngDataUrl(await makePng(800, 300)),
      pageNumber: 2,
      x: 1,
      y: 1,
    });
    const box = await findSignature(out, 1);
    expect(box!.center.x).toBeCloseTo(LETTER[0], 1);
    expect(box!.center.y).toBeCloseTo(0, 1);
  });

  it('rejects an empty signature, page 0 and a page beyond the document with clear messages', async () => {
    const file = toFile(await makePdf({ pages: 2 }), 'in.pdf');
    const base = { signatureType: 'type' as const, x: 0.5, y: 0.5 };
    await expect(signPdf(file, { ...base, signatureData: '   ', pageNumber: 1 })).rejects.toThrow(/Signature data is required/);
    await expect(signPdf(file, { ...base, signatureData: 'A', pageNumber: 0 })).rejects.toThrow(/at least 1/);
    await expect(signPdf(file, { ...base, signatureData: 'A', pageNumber: 3 })).rejects.toThrow(/exceeds total pages \(2\)/);
  });

  it('rejects an image that is neither PNG nor JPEG with a clear message', async () => {
    const file = toFile(await makePdf({ pages: 1 }), 'in.pdf');
    const gif = new Uint8Array(Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'));
    await expect(
      signPdf(file, { signatureType: 'image', signatureData: pngDataUrl(gif, 'image/gif'), pageNumber: 1, x: 0.5, y: 0.5 }),
    ).rejects.toThrow(/PNG or JPEG/);
  });

  it('keeps form fields, annotations, outlines and metadata of the source document', async () => {
    const sig = { signatureType: 'type' as const, signatureData: 'JD', pageNumber: 1, x: 0.5, y: 0.5 };

    const form = await loadPdf(await signPdf(toFile(await makeFormPdf(), 'f.pdf'), sig));
    expect(form.getForm().getFields().map((f) => f.getName()).sort()).toEqual([
      'applicant.agree',
      'applicant.country',
      'applicant.name',
    ]);
    expect(form.getForm().getTextField('applicant.name').getText()).toBe('Jane Doe');

    const annotated = await loadPdf(await signPdf(toFile(await makeAnnotatedPdf(), 'a.pdf'), sig));
    expect(annotated.getPage(0).node.Annots()?.size()).toBe(3);

    const outlined = await loadPdf(
      await signPdf(toFile(await makeOutlinePdf([{ title: 'One', pageIndex: 0 }], { title: 'Keep me' }), 'o.pdf'), sig),
    );
    expect(outlined.catalog.get(PDFName.of('Outlines'))).toBeDefined();
    expect(outlined.getTitle()).toBe('Keep me');
  });

  it('corrupt, zero-byte and encrypted inputs reject (no hang) ', async () => {
    const sig = { signatureType: 'type' as const, signatureData: 'JD', pageNumber: 1, x: 0.5, y: 0.5 };
    await expect(signPdf(toFile(new Uint8Array(0), 'empty.pdf'), sig)).rejects.toThrow();
    await expect(signPdf(toFile('this is not a pdf', 'fake.pdf'), sig)).rejects.toThrow();
    // shared friendly wording (pdfErrors PDF_ENCRYPTED) says "password-protected"; the e2e test accepts either word
    const encrypted = await signPdf(toFile(await makeEncryptedLookingPdf(), 'enc.pdf'), sig).then(
      () => 'resolved',
      (err: Error) => err.message,
    );
    expect(encrypted).toMatch(/encrypted|password/i);
    expect(encrypted).not.toMatch(/ignoreEncryption|PDFDocument\.load/);
  });
});

describe('signPdf - coordinate system bugs (position selector shows the pdf.js view: CropBox + /Rotate)', () => {
  // The UI (SignaturePositionSelector) hands signPdf a point normalised against the *viewer* page
  // (pdf.js viewport => rotated, cropped). The signature must therefore show up at that same
  // normalised point when the output is opened in a viewer, and it must be upright.
  const target = { x: 0.25, y: 0.2 };

  for (const rotation of [90, 180, 270]) {
    it(`page with /Rotate ${rotation} - image signature lands where the user clicked and is upright`, async () => {
      const input = await makePdf({ pages: 1, rotations: [rotation] });
      const out = await signPdf(toFile(input, 'rot.pdf'), {
        signatureType: 'draw',
        signatureData: pngDataUrl(await makePng(800, 300)),
        pageNumber: 1,
        ...target,
        width: 200,
        height: 80,
      });
      const box = await findSignature(out, 0);
      expect(box).not.toBeNull();
      const seen = await viewerNormalized(out, 0, box!);
      expect({ x: +seen.x.toFixed(2), y: +seen.y.toFixed(2) }).toEqual(target);
      // upright on screen: "right" points to +x, "up" points to -y
      expect(seen.right.x).toBeCloseTo(1, 2);
      expect(seen.right.y).toBeCloseTo(0, 2);
      expect(seen.up.x).toBeCloseTo(0, 2);
      expect(seen.up.y).toBeCloseTo(-1, 2);
    });
  }

  it('page with /Rotate 90 - typed signature lands where the user clicked and is upright', async () => {
    const input = await makePdf({ pages: 1, rotations: [90] });
    const out = await signPdf(toFile(input, 'rot.pdf'), {
      signatureType: 'type',
      signatureData: 'John Doe',
      pageNumber: 1,
      ...target,
      fontSize: 24,
    });
    const box = await findSignature(out, 0, 'John Doe');
    expect(box).not.toBeNull();
    const seen = await viewerNormalized(out, 0, box!);
    expect(Math.abs(seen.x - target.x)).toBeLessThan(0.02);
    expect(Math.abs(seen.y - target.y)).toBeLessThan(0.02);
    expect(seen.right.x).toBeCloseTo(1, 2);
    expect(seen.up.y).toBeCloseTo(-1, 2);
  });

  it('MediaBox/CropBox not starting at 0,0 - signature lands where the user clicked', async () => {
    const input = await makeOffsetBoxPdf(); // MediaBox [100 100 ...], CropBox [120 120 500 700]
    const out = await signPdf(toFile(input, 'offset.pdf'), {
      signatureType: 'draw',
      signatureData: pngDataUrl(await makePng(800, 300)),
      pageNumber: 1,
      ...target,
      width: 200,
      height: 80,
    });
    const box = await findSignature(out, 0);
    expect(box).not.toBeNull();
    const seen = await viewerNormalized(out, 0, box!);
    expect({ x: +seen.x.toFixed(2), y: +seen.y.toFixed(2) }).toEqual(target);
  });
});

describe('signPdf - size bugs', () => {
  it('an uploaded image smaller than the box fills the box like the preview does (object-fit: contain)', async () => {
    const input = await makePdf({ pages: 1 });
    const out = await signPdf(toFile(input, 'in.pdf'), {
      signatureType: 'image',
      signatureData: pngDataUrl(await makePng(100, 40)),
      pageNumber: 1,
      x: 0.5,
      y: 0.5,
      width: 200,
      height: 80,
    });
    const box = await findSignature(out, 0);
    expect({ w: Math.round(box!.width), h: Math.round(box!.height) }).toEqual({ w: 200, h: 80 });
  });
});

// ---------------------------------------------------------------------------
// Regression tests added with the fixes (security-a)
// ---------------------------------------------------------------------------
import { beforeAll, afterAll } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { dataUrlToBytes, TYPED_SIGNATURE_BOX_HEIGHT } from '@/app/lib/pdf/signPdf';
import { setUnicodeFontLoader, UNICODE_FONT_FILES, type UnicodeFontVariant } from '@/app/lib/pdf/unicodeText';
import { textItems } from './security-a.shared';
import { PDFDict } from 'pdf-lib';

/** /BaseFont names of every font dictionary in the file (object streams make a raw-byte grep useless). */
async function baseFonts(bytes: Uint8Array): Promise<string> {
  const doc = await loadPdf(bytes);
  const names: string[] = [];
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    const base = obj instanceof PDFDict ? obj.get(PDFName.of('BaseFont')) : undefined;
    if (base) names.push(base.toString());
  }
  return names.join(' ');
}

describe('signPdf - typed signatures (Unicode font, box-driven size)', () => {
  const FONT_DIR = path.resolve(__dirname, '..', '..', 'public', 'fonts');
  beforeAll(() => {
    if (!existsSync(path.join(FONT_DIR, 'DejaVuSans.ttf'))) {
      execFileSync('node', [path.resolve(__dirname, '..', '..', 'scripts', 'copy-static-assets.js')], { stdio: 'ignore' });
    }
    setUnicodeFontLoader(async (variant: UnicodeFontVariant) => new Uint8Array(readFileSync(path.join(FONT_DIR, UNICODE_FONT_FILES[variant]))));
  });
  afterAll(() => setUnicodeFontLoader(null));

  it('a Cyrillic name is drawn as real text with an embedded Unicode font, centred on the click', async () => {
    const out = await signPdf(toFile(await makePdf({ pages: 1 }), 'in.pdf'), {
      signatureType: 'type',
      signatureData: 'Ілля Чукін',
      pageNumber: 1,
      x: 0.3,
      y: 0.7,
      fontSize: 24,
    });
    expect((await pageTexts(out))[0]).toContain('Ілля Чукін');
    const box = await findSignature(out, 0, 'Ілля Чукін');
    expect(box).not.toBeNull();
    const seen = await viewerNormalized(out, 0, box!);
    expect(Math.abs(seen.x - 0.3)).toBeLessThan(0.02);
    expect(Math.abs(seen.y - 0.7)).toBeLessThan(0.02);
    // pure-Latin output still uses the standard font (no DejaVu embedded)
    const latin = await signPdf(toFile(await makePdf({ pages: 1 }), 'in.pdf'), { signatureType: 'type', signatureData: 'John Doe', pageNumber: 1, x: 0.5, y: 0.5 });
    expect(await baseFonts(latin)).not.toMatch(/DejaVu/);
    expect(await baseFonts(out)).toMatch(/DejaVuSans/);
  });

  it('characters no font can draw (CJK, emoji) are reported with UNSUPPORTED_CHARACTERS instead of a raw pdf-lib error', async () => {
    const result = await signPdf(toFile(await makePdf({ pages: 1 }), 'in.pdf'), {
      signatureType: 'type',
      signatureData: '山田 太郎',
      pageNumber: 1,
      x: 0.5,
      y: 0.5,
    }).then(
      () => ({ code: 'resolved', message: '' }),
      (err: Error & { code?: string; characters?: string[] }) => ({ code: err.code, message: err.message, characters: err.characters }),
    );
    expect(result.code).toBe('UNSUPPORTED_CHARACTERS');
    expect(result.message).not.toMatch(/WinAnsi/);
  });

  it('the box height from the position selector scales the typed signature (80pt box = Font Size, 160pt box = double)', async () => {
    const sign = (height?: number) =>
      signPdf(toFile(await_pdf, 'in.pdf'), { signatureType: 'type', signatureData: 'John Doe', pageNumber: 1, x: 0.5, y: 0.5, fontSize: 24, width: 200, height });
    const await_pdf = await makePdf({ pages: 1 });
    const base = await findSignature(await sign(TYPED_SIGNATURE_BOX_HEIGHT), 0, 'John Doe');
    const doubled = await findSignature(await sign(2 * TYPED_SIGNATURE_BOX_HEIGHT), 0, 'John Doe');
    const noBox = await findSignature(await sign(undefined), 0, 'John Doe');
    expect(base!.height).toBeCloseTo(24, 0);
    expect(noBox!.height).toBeCloseTo(24, 0);
    expect(doubled!.height).toBeCloseTo(48, 0);
    expect(doubled!.width / base!.width).toBeCloseTo(2, 1);
    // still centred on the click after scaling
    const seen = await viewerNormalized(await sign(2 * TYPED_SIGNATURE_BOX_HEIGHT), 0, doubled!);
    expect(Math.abs(seen.x - 0.5)).toBeLessThan(0.02);
    expect(Math.abs(seen.y - 0.5)).toBeLessThan(0.02);
  });

  it('typed Times / Courier families are honoured and the text run is extractable', async () => {
    for (const [family, fontName] of [['times', 'Times-Roman'], ['courier', 'Courier']] as const) {
      const out = await signPdf(toFile(await makePdf({ pages: 1 }), 'in.pdf'), {
        signatureType: 'type',
        signatureData: 'Jane Roe',
        pageNumber: 1,
        x: 0.5,
        y: 0.5,
        fontFamily: family,
      });
      expect(await baseFonts(out)).toContain(`/${fontName}`);
      expect((await textItems(out, 0)).some((it) => it.str.trim() === 'Jane Roe')).toBe(true);
    }
  });
});

describe('dataUrlToBytes - decodes without fetch (CSP connect-src has no data:)', () => {
  it('base64 and percent-encoded payloads round-trip; junk is rejected with a friendly message', async () => {
    const png = await makePng(8, 8);
    expect(Buffer.from(dataUrlToBytes(pngDataUrl(png))).equals(Buffer.from(png))).toBe(true);
    expect(new TextDecoder().decode(dataUrlToBytes('data:text/plain,hello%20world'))).toBe('hello world');
    expect(() => dataUrlToBytes('not a data url')).toThrow(/signature image is not valid/);
  });
});
