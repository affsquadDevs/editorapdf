import { describe, it, expect } from 'vitest';
import { mergePdf } from '@/app/lib/pdf/mergePdf';
import { splitPdf } from '@/app/lib/pdf/splitPdf';
import { deletePages } from '@/app/lib/pdf/deletePages';
import { extractPages } from '@/app/lib/pdf/extractPages';
import { makePdf, toFile, pageTexts } from '../helpers/fixtures';
import { makeInternalLinkPdf, internalLinkTarget } from './organize-a.helpers';

/**
 * makeInternalLinkPdf(): page 1 "Contents" has a clickable link that jumps to page 3 - i.e. a
 * table of contents. All four tools keep the link annotation, so it must keep working whenever the
 * page it points to is still part of the output.
 */
describe('internal links (table-of-contents links) after organizing pages', () => {
  it('fixture sanity: the link on page 1 points to page 3', async () => {
    expect(await internalLinkTarget(await makeInternalLinkPdf('dest'), 0)).toBe(2);
    expect(await internalLinkTarget(await makeInternalLinkPdf('goto'), 0)).toBe(2);
  });

  for (const kind of ['dest', 'goto'] as const) {
    it(`merge (${kind}): the link lands on the real copied target page`, async () => {
      const cover = toFile(await makePdf({ pages: 1, label: () => 'Cover' }), 'cover.pdf');
      const linked = toFile(await makeInternalLinkPdf(kind), 'linked.pdf');
      const out = await mergePdf([cover, linked]);
      expect(await pageTexts(out)).toEqual(['Cover', 'Contents', 'Public2', 'SECRETPAGE']);
      expect(await internalLinkTarget(out, 1)).toBe(3);
    });

    it(`delete-pages (${kind}): deleting an unrelated page keeps the link between two remaining pages working`, async () => {
      const out = await deletePages(toFile(await makeInternalLinkPdf(kind), 'linked.pdf'), '2');
      expect(await pageTexts(out)).toEqual(['Contents', 'SECRETPAGE']);
      expect(await internalLinkTarget(out, 0)).toBe(1);
    });

    it(`extract-pages (${kind}): link between two extracted pages keeps working`, async () => {
      const out = await extractPages(toFile(await makeInternalLinkPdf(kind), 'linked.pdf'), '1, 3');
      expect(await internalLinkTarget(out, 0)).toBe(1);
    });

    it(`split (${kind}): link between two pages of the same part keeps working`, async () => {
      const [part] = await splitPdf(toFile(await makeInternalLinkPdf(kind), 'linked.pdf'), [[0, 1, 2]]);
      expect(await internalLinkTarget(part, 0)).toBe(2);
    });
  }
});
