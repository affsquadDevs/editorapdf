/**
 * pdfToPptx renders pages on a <canvas>, so the real conversion is covered in
 * tests/e2e/pdf-to-pptx.e2e.test.ts. Node has no `document`, which makes EVERY page render fail -
 * a handy way to check what the lib does when rendering breaks.
 */
import { describe, it, expect } from 'vitest';
import JSZip from 'jszip';
import { pdfToPptx, isPageRenderError } from '@/app/lib/pdf/pdfToPptx';
import { makePdf, toFile } from '../helpers/fixtures';
import { passwordProtectedPdf } from './convert-c.fixtures';

describe('pdfToPptx (Node, no canvas)', () => {
  it('when no page can be rendered it rejects, instead of returning a "successful" deck of red "Error converting page N" slides', async () => {
    const outcome = await pdfToPptx(toFile(await makePdf({ pages: 2 }), 'deck.pdf')).then(
      async (bytes) => {
        const zip = await JSZip.loadAsync(bytes);
        const slide1 = await zip.file('ppt/slides/slide1.xml')!.async('string');
        return { resolved: true, slide1Text: Array.from(slide1.matchAll(/<a:t>([^<]*)<\/a:t>/g)).map((m) => m[1]) };
      },
      (err: Error) => ({ resolved: false, message: err.message }),
    );
    expect(outcome).toMatchObject({ resolved: false, message: expect.stringMatching(/page 1/i) });
  });

  it('the render failure is a PageRenderError naming the page (ToolView maps it to a localised message)', async () => {
    const err = await pdfToPptx(toFile(await makePdf({ pages: 2 }), 'deck.pdf'), { pageRange: '2' }).catch((e) => e);
    expect(isPageRenderError(err)).toBe(true);
    expect(err.pageNumber).toBe(2);
  });

  it('rejects zero-byte, corrupt and password-protected PDFs before doing any work', async () => {
    await expect(pdfToPptx(toFile(new Uint8Array(0), 'empty.pdf'))).rejects.toThrow();
    await expect(pdfToPptx(toFile(new TextEncoder().encode('%PDF-1.7\ngarbage'), 'corrupt.pdf'))).rejects.toThrow();
    await expect(pdfToPptx(toFile(await passwordProtectedPdf(), 'locked.pdf'))).rejects.toThrow(/password/i);
  });

  it('rejects page ranges that select nothing ("0", "abc", "9")', async () => {
    for (const pageRange of ['0', 'abc', '9', '7-9']) {
      await expect(pdfToPptx(toFile(await makePdf({ pages: 2 }), 'deck.pdf'), { pageRange })).rejects.toThrow(/page/i);
    }
  });
});
