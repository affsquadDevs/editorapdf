/**
 * searchable-pdf (HIDDEN tool - /tools/searchable-pdf is a 404). app/lib/pdf/makeSearchable.ts is a
 * one-line alias of ocrPdf(), so it inherits every defect documented in tests/unit/ocr.test.ts.
 * Canvas rendering + tesseract.js are mocked (see ocr.test.ts for the rationale).
 */
import { describe, it, expect, vi } from 'vitest';
import { makePdf, toFile, loadPdf, pageTexts } from '../helpers/fixtures';

vi.mock('@/app/lib/pdf/pdfRender', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/app/lib/pdf/pdfRender')>()),
  renderPageToDataUrl: vi.fn(async () => 'data:image/png;base64,AAAA'),
}));

vi.mock('tesseract.js', () => {
  const api = {
    createWorker: async () => ({
      recognize: async () => ({
        data: { text: 'Invoice 2025', words: [{ text: 'Invoice', bbox: { x0: 200, y0: 300, x1: 500, y1: 350 } }, { text: '2025', bbox: { x0: 520, y0: 300, x1: 680, y1: 350 } }] },
      }),
      terminate: async () => {},
    }),
  };
  return { default: api, ...api };
});

import { makeSearchable } from '@/app/lib/pdf/makeSearchable';

describe('makeSearchable', () => {
  it('adds the recognised words as extractable text on pages 2..N (the part that works)', async () => {
    const out = await makeSearchable(toFile(await makePdf({ pages: 3 }), 'scan.pdf'));
    const texts = await pageTexts(out);
    expect(texts.every((t) => t.includes('Invoice') && t.includes('2025'))).toBe(true);
  });

  it('BUG: a 1-page scan comes back searchable (today: one BLANK page with no text at all, UI would still say "Done!")', async () => {
    const out = await makeSearchable(toFile(await makePdf({ pages: 1 }), 'scan.pdf'));
    expect((await pageTexts(out))[0]).toContain('Invoice');
  });

  it('BUG: page count is preserved (today the first page is dropped)', async () => {
    const out = await makeSearchable(toFile(await makePdf({ pages: 4 }), 'scan.pdf'));
    expect((await loadPdf(out)).getPageCount()).toBe(4);
  });
});
