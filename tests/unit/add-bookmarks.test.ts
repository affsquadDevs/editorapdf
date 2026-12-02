import { describe, it, expect } from 'vitest';
import { PDFDocument, PDFDict, PDFName, PDFNumber, PDFRef, PDFArray, PDFString, PDFHexString } from 'pdf-lib';
import { addBookmarks, type Bookmark } from '@/app/lib/pdf/addBookmarks';
import { makePdf, makeOutlinePdf, makeFormPdf, makeAnnotatedPdf, toFile, loadPdf, pageTexts } from '../helpers/fixtures';

/* ------------------------------------------------------------------ helpers */

interface ReadOutline {
  title: string;
  pageIndex: number | null;
  items: ReadOutline[];
}

/** Outline as a real PDF reader (pdfjs) sees it. */
async function readOutlineWithPdfjs(bytes: Uint8Array): Promise<ReadOutline[]> {
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.js');
  const lib = pdfjs.getDocument ? pdfjs : pdfjs.default;
  const doc = await lib.getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
  const raw = (await doc.getOutline()) ?? [];
  const conv = async (items: any[]): Promise<ReadOutline[]> => {
    const out: ReadOutline[] = [];
    for (const it of items) {
      let dest = it.dest;
      if (typeof dest === 'string') dest = await doc.getDestination(dest);
      let pageIndex: number | null = null;
      if (Array.isArray(dest) && dest[0]) {
        pageIndex = await doc.getPageIndex(dest[0]);
      }
      out.push({ title: it.title, pageIndex, items: await conv(it.items ?? []) });
    }
    return out;
  };
  const result = await conv(raw);
  await doc.destroy();
  return result;
}

/** Walks the /Outlines tree with pdf-lib and asserts the linked-list invariants from the PDF spec. */
function validateOutlineTree(doc: PDFDocument): { count: number; titles: string[] } {
  const ctx = doc.context;
  const rootRef = doc.catalog.get(PDFName.of('Outlines'));
  expect(rootRef, 'catalog /Outlines must be an indirect ref').toBeInstanceOf(PDFRef);
  const root = ctx.lookup(rootRef, PDFDict);
  const pageRefs = doc.getPages().map((p) => p.ref);
  const titles: string[] = [];

  const walk = (parentRef: PDFRef, parent: PDFDict): number => {
    const first = parent.get(PDFName.of('First'));
    const last = parent.get(PDFName.of('Last'));
    if (!first) {
      expect(last).toBeUndefined();
      return 0;
    }
    expect(first).toBeInstanceOf(PDFRef);
    expect(last).toBeInstanceOf(PDFRef);
    let cur: PDFRef | undefined = first as PDFRef;
    let prev: PDFRef | undefined;
    let visible = 0;
    let guard = 0;
    while (cur) {
      if (guard++ > 10_000) throw new Error('outline sibling list loops');
      const item = ctx.lookup(cur, PDFDict);
      expect(item.get(PDFName.of('Parent'))).toBe(parentRef);
      if (prev) expect(item.get(PDFName.of('Prev'))).toBe(prev);
      else expect(item.get(PDFName.of('Prev'))).toBeUndefined();
      const title = item.lookup(PDFName.of('Title'));
      expect(title instanceof PDFString || title instanceof PDFHexString).toBe(true);
      titles.push((title as PDFString | PDFHexString).decodeText());
      const dest = item.lookup(PDFName.of('Dest'), PDFArray);
      expect(pageRefs).toContain(dest.get(0));
      const kids = walk(cur, item);
      if (kids > 0) {
        const c = item.lookup(PDFName.of('Count'), PDFNumber).asNumber();
        expect(Math.abs(c)).toBe(kids);
      } else {
        expect(item.get(PDFName.of('Count'))).toBeUndefined();
      }
      visible += 1 + kids;
      const next = item.get(PDFName.of('Next')) as PDFRef | undefined;
      if (!next) expect(cur).toBe(last);
      prev = cur;
      cur = next;
    }
    return visible;
  };

  const count = walk(rootRef as PDFRef, root);
  expect(root.lookup(PDFName.of('Count'), PDFNumber).asNumber()).toBe(count);
  expect(root.lookup(PDFName.of('Type'))).toBe(PDFName.of('Outlines'));
  return { count, titles };
}

const flat = (titles: Array<[string, number]>): Bookmark[] => titles.map(([title, pageNumber]) => ({ title, pageNumber }));

/* -------------------------------------------------------------------- tests */

describe('addBookmarks – outline structure', () => {
  it('writes a flat outline that pdfjs reads back with the right titles and target pages', async () => {
    const file = toFile(await makePdf({ pages: 5 }), 'doc.pdf');
    const out = await addBookmarks(file, {
      bookmarks: flat([['Intro', 1], ['Middle', 3], ['End', 5]]),
    });
    const outline = await readOutlineWithPdfjs(out);
    expect(outline.map((o) => [o.title, o.pageIndex])).toEqual([
      ['Intro', 0],
      ['Middle', 2],
      ['End', 4],
    ]);
    const { count, titles } = validateOutlineTree(await loadPdf(out));
    expect(count).toBe(3);
    expect(titles).toEqual(['Intro', 'Middle', 'End']);
  });

  it('writes a valid nested outline (First/Last/Next/Prev/Parent/Count)', async () => {
    const file = toFile(await makePdf({ pages: 6 }), 'doc.pdf');
    const bookmarks: Bookmark[] = [
      {
        title: 'Part I',
        pageNumber: 1,
        children: [
          { title: 'Ch 1', pageNumber: 2, children: [{ title: 'Sec 1.1', pageNumber: 3 }] },
          { title: 'Ch 2', pageNumber: 4 },
        ],
      },
      { title: 'Part II', pageNumber: 5, children: [{ title: 'Ch 3', pageNumber: 6 }] },
    ];
    const out = await addBookmarks(file, { bookmarks });
    const { count, titles } = validateOutlineTree(await loadPdf(out));
    expect(count).toBe(6);
    expect(titles).toEqual(['Part I', 'Ch 1', 'Sec 1.1', 'Ch 2', 'Part II', 'Ch 3']);
    const outline = await readOutlineWithPdfjs(out);
    expect(outline).toEqual([
      {
        title: 'Part I',
        pageIndex: 0,
        items: [
          { title: 'Ch 1', pageIndex: 1, items: [{ title: 'Sec 1.1', pageIndex: 2, items: [] }] },
          { title: 'Ch 2', pageIndex: 3, items: [] },
        ],
      },
      { title: 'Part II', pageIndex: 4, items: [{ title: 'Ch 3', pageIndex: 5, items: [] }] },
    ]);
  });

  it('single-page PDF, single bookmark', async () => {
    const file = toFile(await makePdf({ pages: 1 }), 'one.pdf');
    const out = await addBookmarks(file, { bookmarks: flat([['Only', 1]]) });
    expect(await readOutlineWithPdfjs(out)).toEqual([{ title: 'Only', pageIndex: 0, items: [] }]);
    validateOutlineTree(await loadPdf(out));
  });

  it('keeps page content, page count, forms and annotations untouched', async () => {
    const src = await makePdf({ pages: 3, label: (n) => `Body ${n}` });
    const out = await addBookmarks(toFile(src, 'doc.pdf'), { bookmarks: flat([['A', 2]]) });
    expect(await pageTexts(out)).toEqual(['Body 1', 'Body 2', 'Body 3']);

    const formOut = await addBookmarks(toFile(await makeFormPdf(), 'form.pdf'), { bookmarks: flat([['A', 1]]) });
    const formDoc = await loadPdf(formOut);
    expect(formDoc.getForm().getTextField('applicant.name').getText()).toBe('Jane Doe');

    const annOut = await addBookmarks(toFile(await makeAnnotatedPdf(), 'ann.pdf'), { bookmarks: flat([['A', 1]]) });
    const annDoc = await loadPdf(annOut);
    expect(annDoc.getPage(0).node.Annots()?.size()).toBe(3);
  });
});

describe('addBookmarks – validation', () => {
  it('rejects an empty list', async () => {
    const file = toFile(await makePdf({ pages: 2 }), 'doc.pdf');
    await expect(addBookmarks(file, { bookmarks: [] })).rejects.toThrow(/at least one bookmark/i);
  });

  it.each([0, -1, 4, 99])('rejects out-of-range page %i with a clear message', async (pageNumber) => {
    const file = toFile(await makePdf({ pages: 3 }), 'doc.pdf');
    await expect(addBookmarks(file, { bookmarks: [{ title: 'X', pageNumber }] })).rejects.toThrow(/Invalid page number/);
  });

  it('NaN / fractional page numbers are rejected (never silently written)', async () => {
    // The UI never sends these (it coerces to 1), so any thrown error is acceptable here.
    const file = toFile(await makePdf({ pages: 3 }), 'doc.pdf');
    await expect(addBookmarks(file, { bookmarks: [{ title: 'X', pageNumber: NaN }] })).rejects.toThrow();
    await expect(addBookmarks(file, { bookmarks: [{ title: 'X', pageNumber: 1.5 }] })).rejects.toThrow();
  });

  it('empty / whitespace title falls back to "Untitled"', async () => {
    const file = toFile(await makePdf({ pages: 2 }), 'doc.pdf');
    const out = await addBookmarks(file, { bookmarks: flat([['', 1], ['   ', 2]]) });
    expect((await readOutlineWithPdfjs(out)).map((o) => o.title)).toEqual(['Untitled', 'Untitled']);
  });

  it('gives a clear error for a zero-byte / non-PDF upload', async () => {
    await expect(addBookmarks(toFile(new Uint8Array(0), 'empty.pdf'), { bookmarks: flat([['A', 1]]) })).rejects.toThrow();
    await expect(addBookmarks(toFile('hello world', 'x.pdf'), { bookmarks: flat([['A', 1]]) })).rejects.toThrow();
  });
});

describe('addBookmarks – titles', () => {
  it('Cyrillic title round-trips (UTF-16BE hex string)', async () => {
    const file = toFile(await makePdf({ pages: 2 }), 'doc.pdf');
    const out = await addBookmarks(file, { bookmarks: flat([['Розділ 1. Вступ', 1]]) });
    const outline = await readOutlineWithPdfjs(out);
    expect(outline[0].title).toBe('Розділ 1. Вступ');
  });

  it('CJK + emoji title round-trips', async () => {
    const file = toFile(await makePdf({ pages: 2 }), 'doc.pdf');
    const out = await addBookmarks(file, { bookmarks: flat([['第一章 概要 🚀', 2]]) });
    const outline = await readOutlineWithPdfjs(out);
    expect(outline[0].title).toBe('第一章 概要 🚀');
  });

  it('Latin-1 accents (é, ü, ß, ñ) round-trip', async () => {
    const file = toFile(await makePdf({ pages: 2 }), 'doc.pdf');
    const out = await addBookmarks(file, { bookmarks: flat([['Einführung Übersicht café niño ß', 1]]) });
    const outline = await readOutlineWithPdfjs(out);
    expect(outline[0].title).toBe('Einführung Übersicht café niño ß');
  });

  it('typographic punctuation (en dash, curly quotes, €) round-trips', async () => {
    const file = toFile(await makePdf({ pages: 2 }), 'doc.pdf');
    const title = 'Part 1 – “Costs” in €';
    const out = await addBookmarks(file, { bookmarks: flat([[title, 1]]) });
    const outline = await readOutlineWithPdfjs(out);
    expect(outline[0].title).toBe(title);
  });

  it('a title with an unbalanced ")" still produces a PDF that a reader can open', async () => {
    const file = toFile(await makePdf({ pages: 3 }), 'doc.pdf');
    const out = await addBookmarks(file, { bookmarks: flat([['1) Introduction', 1]]) });
    // pdfjs (= Firefox / Chrome-like readers) must be able to open the file and see 3 pages
    expect(await pageTexts(out)).toEqual(['Page 1', 'Page 2', 'Page 3']);
  });

  it('a title with an unbalanced "(" still produces a PDF that a reader can open', async () => {
    const file = toFile(await makePdf({ pages: 3 }), 'doc.pdf');
    const out = await addBookmarks(file, { bookmarks: flat([['Appendix (draft', 1], ['Next', 2]]) });
    expect(await pageTexts(out)).toEqual(['Page 1', 'Page 2', 'Page 3']);
    expect((await readOutlineWithPdfjs(out)).map((o) => o.title)).toEqual(['Appendix (draft', 'Next']);
  });

  it('unbalanced parenthesis in a title does not corrupt the outline', async () => {
    const file = toFile(await makePdf({ pages: 3 }), 'doc.pdf');
    const out = await addBookmarks(file, {
      bookmarks: flat([['1) Introduction', 1], ['Second', 2], ['Third', 3]]),
    });
    const outline = await readOutlineWithPdfjs(out);
    expect(outline.map((o) => [o.title, o.pageIndex])).toEqual([
      ['1) Introduction', 0],
      ['Second', 1],
      ['Third', 2],
    ]);
    // and pdf-lib must be able to re-open + walk it
    validateOutlineTree(await loadPdf(out));
  });

  it('backslash in a title is preserved literally', async () => {
    const file = toFile(await makePdf({ pages: 2 }), 'doc.pdf');
    const out = await addBookmarks(file, { bookmarks: flat([['C:\\temp\\notes', 1]]) });
    const outline = await readOutlineWithPdfjs(out);
    expect(outline[0].title).toBe('C:\\temp\\notes');
  });

  it('balanced parentheses are fine', async () => {
    const file = toFile(await makePdf({ pages: 2 }), 'doc.pdf');
    const out = await addBookmarks(file, { bookmarks: flat([['Chapter 1 (Intro)', 1]]) });
    expect((await readOutlineWithPdfjs(out))[0].title).toBe('Chapter 1 (Intro)');
  });

  it('very long titles are truncated to 500 chars, not dropped', async () => {
    const file = toFile(await makePdf({ pages: 2 }), 'doc.pdf');
    const out = await addBookmarks(file, { bookmarks: flat([['x'.repeat(2000), 1]]) });
    expect((await readOutlineWithPdfjs(out))[0].title).toHaveLength(500);
  });
});

describe('addBookmarks – existing outlines', () => {
  const existing = [
    { title: 'Old A', pageIndex: 0, children: [{ title: 'Old A.1', pageIndex: 1 }] },
    { title: 'Old B', pageIndex: 2 },
  ];

  it('replaceExisting: true (default) replaces the old outline', async () => {
    const file = toFile(await makeOutlinePdf(existing, { pages: 4 }), 'doc.pdf');
    const out = await addBookmarks(file, { bookmarks: flat([['New', 4]]) });
    const outline = await readOutlineWithPdfjs(out);
    expect(outline).toEqual([{ title: 'New', pageIndex: 3, items: [] }]);
  });

  it('replaceExisting: false keeps the existing bookmarks and appends the new ones', async () => {
    const file = toFile(await makeOutlinePdf(existing, { pages: 4 }), 'doc.pdf');
    const out = await addBookmarks(file, { bookmarks: flat([['New', 4]]), replaceExisting: false });
    const outline = await readOutlineWithPdfjs(out);
    const titles = outline.map((o) => o.title);
    expect(titles).toContain('Old A');
    expect(titles).toContain('Old B');
    expect(titles).toContain('New');
    validateOutlineTree(await loadPdf(out));
  });

  it('running the tool on its own output gives a clean outline again', async () => {
    const first = await addBookmarks(toFile(await makePdf({ pages: 3 }), 'doc.pdf'), { bookmarks: flat([['One', 1]]) });
    const second = await addBookmarks(toFile(first, 'doc2.pdf'), { bookmarks: flat([['Two', 2], ['Three', 3]]) });
    expect((await readOutlineWithPdfjs(second)).map((o) => [o.title, o.pageIndex])).toEqual([
      ['Two', 1],
      ['Three', 2],
    ]);
    validateOutlineTree(await loadPdf(second));
  });
});
