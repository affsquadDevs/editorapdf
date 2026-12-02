/**
 * app/lib/pdf/pdfExtract.ts - extractTextFromPage() feeds pdf-to-excel / pdf-to-csv (and the editor
 * text layer). It promises positions "normalized 0-1" with a top-left origin, i.e. where the text
 * is SEEN on the page.
 */
import { describe, it, expect } from 'vitest';
import { PDFDocument, StandardFonts, degrees } from 'pdf-lib';
import { loadPdfDocument } from '@/app/lib/pdf/pdfRender';
import { extractTextFromPage } from '@/app/lib/pdf/pdfExtract';
import { toFile } from '../helpers/fixtures';
import { A4 } from './convert-c.fixtures';

async function extract(bytes: Uint8Array) {
  const doc = await loadPdfDocument(toFile(bytes, 'x.pdf'));
  return extractTextFromPage(doc, 1);
}

describe('extractTextFromPage', () => {
  it('plain page: x from the left edge, y from the TOP edge, both 0..1', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage(A4);
    page.drawText('Top left', { x: 60, y: A4[1] - 80, size: 12, font });
    page.drawText('Bottom', { x: 300, y: 100, size: 12, font });
    const items = await extract(await doc.save());
    const top = items.find((i) => i.text === 'Top left')!;
    const bottom = items.find((i) => i.text === 'Bottom')!;
    expect(top.x).toBeCloseTo(60 / A4[0], 3);
    expect(top.y).toBeCloseTo(80 / A4[1], 3);
    expect(bottom.x).toBeCloseTo(300 / A4[0], 3);
    expect(bottom.y).toBeCloseTo((A4[1] - 100) / A4[1], 3);
    expect(top.y).toBeLessThan(bottom.y); // smaller y == higher on the page
  });

  it('skips whitespace-only items and keeps non-Latin strings', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage(A4);
    page.drawText('   ', { x: 60, y: 700, size: 12, font });
    page.drawText('Café München 5 €', { x: 60, y: 650, size: 12, font });
    const items = await extract(await doc.save());
    expect(items.map((i) => i.text)).toEqual(['Café München 5 €']);
  });

  it('positions are relative to the visible page when the MediaBox starts at (100,100)', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage(A4);
    page.setMediaBox(100, 100, A4[0], A4[1]);
    // 60pt from the visible left edge, 80pt below the visible top edge
    page.drawText('Offset', { x: 100 + 60, y: 100 + A4[1] - 80, size: 12, font });
    const [item] = await extract(await doc.save());
    expect(item.x).toBeCloseTo(60 / A4[0], 3);
    expect(item.y).toBeCloseTo(80 / A4[1], 3);
  });

  it('on a /Rotate 90 page positions follow the displayed (landscape) page', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage(A4);
    page.setRotation(degrees(90));
    // Displayed page: 841.89 x 595.28. Text seen 60pt from the left, 80pt from the top.
    page.drawText('Rotated', { x: 80, y: 60, size: 12, font, rotate: degrees(90) });
    const [item] = await extract(await doc.save());
    expect(item.x).toBeCloseTo(60 / A4[1], 3);
    expect(item.y).toBeCloseTo(80 / A4[0], 3);
  });
});
