import { describe, it, expect } from 'vitest';
import { invertColors } from '@/app/lib/pdf/invertColors';
import { toFile, loadPdf, pageTexts } from '../helpers/fixtures';
import {
  makeColorPdf,
  makeRotatedMixedPdf,
  makeLinkedColorPdf,
  makeEncryptedLookingPdf,
  paintFingerprint,
  pageContent,
  pageBlendModes,
  visibleSize,
  runInNode,
} from './enhance-d.helpers';
import { PDFName, PDFArray } from 'pdf-lib';

describe('invertColors (lib)', () => {
  it('must change how a page is painted (currently returns the PDF untouched)', async (ctx) => {
    const input = await makeColorPdf();
    const out = await runInNode(() => invertColors(toFile(input, 'colour.pdf')));
    if (out === null) return ctx.skip(); // browser-only implementation => covered by tests/e2e/invert-colors.e2e.test.ts
    const before = await loadPdf(input);
    const after = await loadPdf(out);
    expect(paintFingerprint(after, 0)).not.toEqual(paintFingerprint(before, 0));
  });

  it('a white page with red fill still paints "1 0 0 rg" on an unpainted (white) background', async (ctx) => {
    const input = await makeColorPdf();
    const out = await runInNode(() => invertColors(toFile(input, 'colour.pdf')));
    if (out === null) return ctx.skip();
    const after = await loadPdf(out);
    const content = pageContent(after, 0);
    // /BM is looked up through the indirect ExtGState objects (see pageBlendModes)
    const invertedByBlend = pageBlendModes(after, 0).some((bm) => /^(Difference|Exclusion)$/.test(bm));
    const stillPureRed = /(^|\s)1 0 0 rg/.test(content);
    // Either an inverting blend overlay is present, or the red fill operator was rewritten (-> 0 1 1 rg).
    expect(invertedByBlend || !stillPureRed).toBe(true);
  });

  it('applies to every page, not only the first one', async (ctx) => {
    const input = await makeColorPdf(3);
    const out = await runInNode(() => invertColors(toFile(input, 'colour3.pdf')));
    if (out === null) return ctx.skip();
    const before = await loadPdf(input);
    const after = await loadPdf(out);
    expect(after.getPageCount()).toBe(3);
    for (let i = 0; i < 3; i++) {
      expect(paintFingerprint(after, i), `page ${i + 1} untouched`).not.toEqual(paintFingerprint(before, i));
    }
  });

  it('keeps page count, visible page sizes and rotation-equivalent geometry', async (ctx) => {
    const input = await makeRotatedMixedPdf();
    const out = await runInNode(() => invertColors(toFile(input, 'geometry.pdf')));
    if (out === null) return ctx.skip();
    const before = await loadPdf(input);
    const after = await loadPdf(out);
    expect(after.getPageCount()).toBe(before.getPageCount());
    before.getPages().forEach((p, i) => {
      const [w, h] = visibleSize(p);
      const [ow, oh] = visibleSize(after.getPage(i));
      expect(Math.abs(ow - w)).toBeLessThanOrEqual(1);
      expect(Math.abs(oh - h)).toBeLessThanOrEqual(1);
    });
  });

  it('keeps text selectable (promised in ToolInfo + FAQ), links, bookmarks and the title', async (ctx) => {
    const input = await makeLinkedColorPdf();
    const out = await runInNode(() => invertColors(toFile(input, 'linked.pdf')));
    if (out === null) return ctx.skip();
    const after = await loadPdf(out);
    expect((await pageTexts(out))[0]).toContain('Colour page 1');
    const annots = after.getPage(0).node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    expect(annots?.size() ?? 0).toBe(1);
    expect(after.catalog.get(PDFName.of('Outlines'))).toBeDefined();
    expect(after.getTitle()).toBe('Colour fixture');
  });

  it('rejects a zero-byte file and a non-PDF file instead of resolving', async () => {
    await expect(invertColors(toFile(new Uint8Array(), 'empty.pdf'))).rejects.toThrow();
    await expect(invertColors(toFile('just some text, not a pdf', 'fake.pdf'))).rejects.toThrow();
  });

  it('encrypted PDF error must be user-facing, not the pdf-lib developer hint', async () => {
    const enc = await makeEncryptedLookingPdf();
    const err = await invertColors(toFile(enc, 'locked.pdf')).then(
      () => null,
      (e: Error) => e,
    );
    expect(err).toBeInstanceOf(Error);
    expect(err!.message).not.toMatch(/PDFDocument\.load|ignoreEncryption/);
    expect(err!.message).toMatch(/password|encrypted|protected/i);
  });
});
