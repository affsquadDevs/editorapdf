/**
 * Extra regression test written by the adversarial verifier of the "enhance-c" group
 * (crop, resize, flatten, remove-annotations). All cases pass with the enhance-c fixes.
 *
 * Same root cause as "resize-landscape-forced-portrait" (target size is always applied as
 * portrait in UNROTATED space), but for the much more common scanner layout where the page is
 * stored sideways: landscape MediaBox + /Rotate 90|270 => the viewer shows a PORTRAIT page.
 */
import { describe, it, expect } from 'vitest';
import { PDFDocument, PDFName, PDFString, PDFRawStream, StandardFonts, decodePDFRawStream, degrees } from 'pdf-lib';
import { resizePages } from '@/app/lib/pdf/resizePages';
import { removeAnnotations } from '@/app/lib/pdf/removeAnnotations';
import { makePdfDoc, toFile, loadPdf, A4 } from '../helpers/fixtures';

interface TextPos { str: string; x: number; y: number; size: number }

async function textPositions(bytes: Uint8Array, pageNumber = 1): Promise<TextPos[]> {
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.js');
  const lib = pdfjs.getDocument ? pdfjs : pdfjs.default;
  const doc = await lib.getDocument({ data: new Uint8Array(bytes), verbosity: 0, useSystemFonts: true }).promise;
  const page = await doc.getPage(pageNumber);
  const content = await page.getTextContent();
  const out = content.items
    .filter((it: any) => it.str && it.str.trim())
    .map((it: any) => ({ str: it.str, x: it.transform[4], y: it.transform[5], size: Math.hypot(it.transform[2], it.transform[3]) }));
  await doc.destroy();
  return out;
}

/** Size of the page as DISPLAYED (takes /Rotate into account). */
function displayedSize(doc: PDFDocument, index: number): [number, number] {
  const page = doc.getPage(index);
  const { width, height } = page.getSize();
  const rot = ((page.getRotation().angle % 360) + 360) % 360;
  return rot === 90 || rot === 270 ? [Math.round(height), Math.round(width)] : [Math.round(width), Math.round(height)];
}

describe('resizePages - pages stored sideways (landscape MediaBox + /Rotate = displayed portrait)', () => {
  it.each([90, 270])('a page DISPLAYED as portrait A4 (/Rotate %d) stays portrait A4 with full-size content when resized to A4', async (rot) => {
    const d = await makePdfDoc({ pages: 1, size: [A4[1], A4[0]] });
    d.getPage(0).setRotation(degrees(rot));
    const src = await d.save();
    expect(displayedSize(await loadPdf(src), 0)).toEqual([595, 842]);

    const out = await resizePages(toFile(src, 'scan.pdf'), { pageSize: 'A4' });
    const doc = await loadPdf(out);
    // Same paper format in, same paper format out: displayed orientation and content size must not change.
    expect(displayedSize(doc, 0)).toEqual([595, 842]);
    const [label] = await textPositions(out, 1);
    expect(label.size).toBeCloseTo(24, 0);
  });
});

/** Decoded bytes of every stream in the file, as latin1 text. */
function allStreamText(doc: PDFDocument): string {
  let out = '';
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (obj instanceof PDFRawStream) {
      try {
        out += Buffer.from(decodePDFRawStream(obj).decode()).toString('latin1') + '\n';
      } catch {
        /* undecodable stream - ignore */
      }
    }
  }
  return out;
}

describe('removeAnnotations - appearance streams of removed annotations', () => {
  it('the text of a FreeText comment does not survive in an orphaned /AP stream', async () => {
    // pdf-lib serialises EVERY indirect object of the context, reachable or not. Deleting only the
    // annotation dictionary leaves its appearance stream (which paints the comment text) in the file.
    const doc = await makePdfDoc({ pages: 1 });
    const ctx = doc.context;
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const ap = ctx.register(
      ctx.stream('BT /F1 12 Tf 2 5 Td (SECRET-APTEXT) Tj ET', {
        Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 160, 20], Resources: { Font: { F1: font.ref } },
      }),
    );
    const freeText = ctx.register(
      ctx.obj({
        Type: 'Annot', Subtype: 'FreeText', Rect: [300, 500, 460, 520], F: 4,
        Contents: PDFString.of('SECRET-APTEXT'), DA: PDFString.of('/F1 12 Tf 0 g'), AP: { N: ap },
      }),
    );
    doc.getPage(0).node.set(PDFName.of('Annots'), ctx.obj([freeText]));
    const src = await doc.save();
    expect(allStreamText(await loadPdf(src))).toContain('SECRET-APTEXT'); // fixture sanity

    const out = await removeAnnotations(toFile(src, 'freetext.pdf'));
    const res = await loadPdf(out);
    expect(res.getPage(0).node.Annots()?.size() ?? 0).toBe(0);
    expect(allStreamText(res)).not.toContain('SECRET-APTEXT');
  });
});
