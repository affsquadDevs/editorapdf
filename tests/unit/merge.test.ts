import { describe, it, expect } from 'vitest';
import { mergePdf } from '@/app/lib/pdf/mergePdf';
import { makePdf, toFile, loadPdf, pageTexts } from '../helpers/fixtures';

describe('mergePdf', () => {
  it('concatenates pages of all inputs in order', async () => {
    const a = toFile(await makePdf({ pages: 2, label: (n) => `A${n}` }), 'a.pdf');
    const b = toFile(await makePdf({ pages: 3, label: (n) => `B${n}` }), 'b.pdf');
    const out = await mergePdf([a, b]);
    expect((await loadPdf(out)).getPageCount()).toBe(5);
    expect(await pageTexts(out)).toEqual(['A1', 'A2', 'B1', 'B2', 'B3']);
  });
});
