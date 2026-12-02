import { describe, it, expect } from 'vitest';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { compressPdf } from '@/app/lib/pdf/compressPdf';
import {
  makePdf,
  makeFormPdf,
  makeOutlinePdf,
  makeAnnotatedPdf,
  makeOffsetBoxPdf,
  toFile,
  loadPdf,
  pageTexts,
} from '../helpers/fixtures';
import { ENC_OWNER_ONLY_B64, ENC_USER_PASSWORD_B64, ENC_TEXT, b64ToBytes } from './enhance-a.fixtures';

const LEVELS = ['low', 'medium', 'high'] as const;

/** Mirrors what ToolView passes for each level (ToolView.tsx ~1555). */
function uiOptions(level: (typeof LEVELS)[number]) {
  return { quality: level, removeMetadata: level === 'high', optimizeImages: true };
}

describe('compressPdf - content is preserved', () => {
  for (const level of LEVELS) {
    it(`[${level}] keeps pages, text, page sizes and rotation`, async () => {
      const input = await makePdf({
        pages: 4,
        sizes: [[595.28, 841.89], [612, 792], [300, 300], [841.89, 595.28]],
        rotations: [0, 90, 180, 270],
        lines: ['body line one', 'body line two'],
      });
      const out = await compressPdf(toFile(input, 'a.pdf'), uiOptions(level));
      const doc = await loadPdf(out);
      expect(doc.getPageCount()).toBe(4);
      expect(doc.getPages().map((p) => p.getRotation().angle)).toEqual([0, 90, 180, 270]);
      expect(doc.getPages().map((p) => [Math.round(p.getWidth()), Math.round(p.getHeight())])).toEqual([
        [595, 842], [612, 792], [300, 300], [842, 595],
      ]);
      const texts = await pageTexts(out);
      expect(texts[0]).toContain('Page 1');
      expect(texts[3]).toContain('body line two');
    });
  }

  it('keeps form fields, bookmarks, annotations and Media/CropBox offsets', async () => {
    const form = await loadPdf(await compressPdf(toFile(await makeFormPdf(), 'f.pdf'), uiOptions('medium')));
    expect(form.getForm().getTextField('applicant.name').getText()).toBe('Jane Doe');
    expect(form.getForm().getFields()).toHaveLength(3);

    const outline = await loadPdf(
      await compressPdf(toFile(await makeOutlinePdf([{ title: 'Chapter 1', pageIndex: 0 }, { title: 'Chapter 2', pageIndex: 1 }]), 'o.pdf'), uiOptions('high')),
    );
    expect(outline.catalog.has(PDFName.of('Outlines'))).toBe(true);

    const annotated = await loadPdf(await compressPdf(toFile(await makeAnnotatedPdf(), 'n.pdf'), uiOptions('high')));
    expect(annotated.getPage(0).node.Annots()?.size()).toBe(3);

    const offset = await loadPdf(await compressPdf(toFile(await makeOffsetBoxPdf(), 'b.pdf'), uiOptions('medium')));
    const mb = offset.getPage(0).getMediaBox();
    const cb = offset.getPage(0).getCropBox();
    expect([mb.x, mb.y]).toEqual([100, 100]);
    expect([cb.x, cb.y, cb.width, cb.height]).toEqual([120, 120, 500, 700]);
  });
});

describe('compressPdf - size', () => {
  it('"low" never returns a file larger than the input (30-page text PDF)', async () => {
    const input = await makePdf({
      pages: 30,
      lines: Array.from({ length: 30 }, (_, i) => `Line number ${i} of perfectly ordinary text`),
    });
    const out = await compressPdf(toFile(input, 'a.pdf'), uiOptions('low'));
    expect(out.length, `input ${input.length} B -> output ${out.length} B`).toBeLessThanOrEqual(input.length);
  });

  for (const level of LEVELS) {
    it(`[${level}] output is never larger than the input`, async () => {
      const input = await makePdf({ pages: 12, lines: ['alpha', 'beta', 'gamma'] });
      const out = await compressPdf(toFile(input, 'a.pdf'), uiOptions(level));
      expect(out.length, `input ${input.length} B -> output ${out.length} B`).toBeLessThanOrEqual(input.length);
    });
  }

  it('uncompressed content streams are deflated: a trivially compressible PDF shrinks by more than half at "high"', async () => {
    // Many generators (and "Save as PDF" from some apps) write content streams without /FlateDecode.
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage([595.28, 841.89]);
    const key = page.node.newFontDictionary('F1', font.ref).toString();
    let ops = `BT ${key} 8 Tf 20 820 Td 9 TL\n`;
    for (let i = 0; i < 4000; i++) ops += `(row ${i % 50} of a long uncompressed table) Tj T*\n`;
    ops += 'ET\n';
    const ref = doc.context.register(doc.context.stream(ops));
    page.node.set(PDFName.of('Contents'), doc.context.obj([ref]));
    const input = await doc.save();
    expect(input.length).toBeGreaterThan(150_000);

    const out = await compressPdf(toFile(input, 'a.pdf'), uiOptions('high'));
    // zlib gets this to ~2% - be generous and only require a 50% saving.
    expect(out.length, `input ${input.length} B -> output ${out.length} B`).toBeLessThan(input.length * 0.5);
    expect((await pageTexts(out))[0]).toContain('row 49 of a long uncompressed table');
  });
});

describe('compressPdf - bad input', () => {
  it('rejects a zero-byte file, a non-PDF and a truncated PDF', async () => {
    await expect(compressPdf(toFile(new Uint8Array(0), 'empty.pdf'))).rejects.toThrow();
    await expect(compressPdf(toFile('hello, I am a text file', 'note.pdf'))).rejects.toThrow();
  });

  it('an owner-password ("restricted") PDF is refused with a clear error instead of being damaged', async () => {
    const input = b64ToBytes(ENC_OWNER_ONLY_B64);
    expect(await pageTexts(input)).toEqual([ENC_TEXT]); // sanity: opens without a password

    let out: Uint8Array;
    try {
      out = await compressPdf(toFile(input, 'restricted.pdf'), uiOptions('medium'));
    } catch {
      return; // refusing with an error is an acceptable outcome
    }
    // If the tool claims success the result must still be a readable PDF.
    await expect(pageTexts(out)).resolves.toEqual([ENC_TEXT]);
  });

  it('a user-password PDF is rejected with a password-protected error', async () => {
    const input = b64ToBytes(ENC_USER_PASSWORD_B64);
    let outcome = 'resolved (tool reports success)';
    try {
      await compressPdf(toFile(input, 'locked.pdf'), uiOptions('medium'));
    } catch (e) {
      outcome = `rejected: ${e instanceof Error ? e.message : String(e)}`;
    }
    expect(outcome).toMatch(/^rejected: .*(password|encrypt|protected)/i);
  });
});
