import { describe, it, expect } from 'vitest';
import { grayscalePdf } from '@/app/lib/pdf/grayscalePdf';
import { toFile, loadPdf, pageTexts } from '../helpers/fixtures';
import {
  makeColorPdf,
  makeRotatedMixedPdf,
  makeLinkedColorPdf,
  makeEncryptedLookingPdf,
  paintFingerprint,
  pageContent,
  pageImages,
  pageBlendModes,
  visibleSize,
  runInNode,
} from './enhance-d.helpers';
import { PDFName, PDFArray } from 'pdf-lib';

describe('grayscalePdf (lib)', () => {
  it('must change how a coloured page is painted (currently returns the PDF untouched)', async (ctx) => {
    const input = await makeColorPdf();
    const out = await runInNode(() => grayscalePdf(toFile(input, 'colour.pdf')));
    if (out === null) return ctx.skip(); // browser-only implementation => covered by tests/e2e/grayscale.e2e.test.ts
    const before = await loadPdf(input);
    const after = await loadPdf(out);
    // A real conversion has to touch at least one of: content stream operators, blend-mode ExtGState,
    // image colour spaces / data. A plain load()+save() leaves all of them identical.
    expect(paintFingerprint(after, 0)).not.toEqual(paintFingerprint(before, 0));
  });

  it('pure-colour fill operators and RGB images survive unmodified and un-neutralised', async (ctx) => {
    const input = await makeColorPdf();
    const out = await runInNode(() => grayscalePdf(toFile(input, 'colour.pdf')));
    if (out === null) return ctx.skip();
    const after = await loadPdf(out);
    const content = pageContent(after, 0);
    // /BM is looked up through the indirect ExtGState objects (see pageBlendModes)
    const neutralisedByBlend = pageBlendModes(after, 0).some((bm) => /^(Saturation|Color|Luminosity)$/.test(bm));
    const hasPureRed = /(^|\s)1 0 0 rg/.test(content);
    const hasRgbImages = pageImages(after, 0).some((im) => /DeviceRGB/.test(im.colorSpace));
    // Either the colour instructions are gone/rewritten, or a desaturating blend overlay neutralises them.
    expect(neutralisedByBlend || (!hasPureRed && !hasRgbImages)).toBe(true);
  });

  it('keeps page count, visible page sizes and rotation-equivalent geometry', async (ctx) => {
    const input = await makeRotatedMixedPdf();
    const out = await runInNode(() => grayscalePdf(toFile(input, 'geometry.pdf')));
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

  it('keeps text extractable, links, bookmarks and the document title', async (ctx) => {
    const input = await makeLinkedColorPdf();
    const out = await runInNode(() => grayscalePdf(toFile(input, 'linked.pdf')));
    if (out === null) return ctx.skip();
    const after = await loadPdf(out);
    expect((await pageTexts(out))[0]).toContain('Colour page 1');
    const annots = after.getPage(0).node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    expect(annots?.size() ?? 0).toBe(1);
    expect(after.catalog.get(PDFName.of('Outlines'))).toBeDefined();
    expect(after.getTitle()).toBe('Colour fixture');
  });

  it('rejects a zero-byte file and a non-PDF file instead of resolving', async () => {
    await expect(grayscalePdf(toFile(new Uint8Array(), 'empty.pdf'))).rejects.toThrow();
    await expect(grayscalePdf(toFile('just some text, not a pdf', 'fake.pdf'))).rejects.toThrow();
  });

  it('encrypted PDF error must be user-facing, not the pdf-lib developer hint', async () => {
    const enc = await makeEncryptedLookingPdf();
    const err = await grayscalePdf(toFile(enc, 'locked.pdf')).then(
      () => null,
      (e: Error) => e,
    );
    expect(err).toBeInstanceOf(Error);
    expect(err!.message).not.toMatch(/PDFDocument\.load|ignoreEncryption/);
    expect(err!.message).toMatch(/password|encrypted|protected/i);
  });
});
