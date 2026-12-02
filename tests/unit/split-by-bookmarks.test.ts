import { describe, it, expect } from 'vitest';
import {
  PDFDocument,
  PDFName,
  PDFString,
  PDFHexString,
  PDFNumber,
  PDFDict,
  PDFRef,
} from 'pdf-lib';
import {
  splitByBookmarks,
  splitByBookmarksSimple,
  getBookmarkInfo,
  sanitizeFileNamePart,
  buildPartFileNames,
  FRONT_MATTER_TITLE,
} from '@/app/lib/pdf/splitByBookmarks';
import { makePdf, makePdfDoc, makeOutlinePdf, toFile, pageTexts, type OutlineItem } from '../helpers/fixtures';
import { makeEncryptFlaggedPdf } from '../e2e/organize-c.fixtures';

const labels = (n: number) => Array.from({ length: n }, (_, i) => `Page ${i + 1}`);

async function partsOf(file: File, level = 1) {
  const res = await splitByBookmarks(file, level);
  const pages: string[][] = [];
  for (const p of res.pdfs) pages.push(await pageTexts(p));
  return { titles: res.titles, pages };
}

/**
 * Outline whose entries can point at something that is NOT a local page reference:
 *  - { uri }        -> /A << /S /URI >> (a web-link bookmark, no destination at all)
 *  - { pageNumber } -> /Dest [ <integer> /Fit ] (page index instead of a page ref, written by some generators)
 *  - { pageIndex }  -> regular /Dest [ pageRef /Fit ]
 */
type RawItem = {
  title: string;
  pageIndex?: number;
  uri?: string;
  pageNumber?: number;
  /** named destination (LaTeX/hyperref style); resolved through the catalog /Names /Dests tree */
  named?: string;
  /** wrap the destination in /A << /S /GoTo /D ... >> instead of /Dest */
  viaAction?: boolean;
};
async function makeRawOutlinePdf(items: RawItem[], pages: number): Promise<Uint8Array> {
  const doc = await makePdfDoc({ pages });
  const ctx = doc.context;
  const pageRefs = doc.getPages().map((p) => p.ref);
  const named = items.filter((it) => it.named).sort((a, b) => (a.named! < b.named! ? -1 : 1));
  if (named.length) {
    const flat: any[] = [];
    for (const it of named) {
      flat.push(PDFString.of(it.named!), ctx.obj([pageRefs[it.pageIndex ?? 0], PDFName.of('Fit')]));
    }
    doc.catalog.set(PDFName.of('Names'), ctx.obj({ Dests: { Names: flat } }));
  }
  const outlinesRef = ctx.nextRef();
  const refs: PDFRef[] = items.map(() => ctx.nextRef());
  items.forEach((item, i) => {
    const dict = ctx.obj({}) as PDFDict;
    dict.set(PDFName.of('Title'), PDFHexString.fromText(item.title));
    dict.set(PDFName.of('Parent'), outlinesRef);
    if (item.uri) {
      dict.set(PDFName.of('A'), ctx.obj({ Type: 'Action', S: 'URI', URI: PDFString.of(item.uri) }));
    } else if (item.pageNumber !== undefined) {
      dict.set(PDFName.of('Dest'), ctx.obj([PDFNumber.of(item.pageNumber), PDFName.of('Fit')]));
    } else {
      const dest = item.named
        ? PDFString.of(item.named)
        : ctx.obj([pageRefs[item.pageIndex ?? 0], PDFName.of('Fit')]);
      if (item.viaAction) dict.set(PDFName.of('A'), ctx.obj({ Type: 'Action', S: 'GoTo', D: dest }));
      else dict.set(PDFName.of('Dest'), dest);
    }
    if (i > 0) dict.set(PDFName.of('Prev'), refs[i - 1]);
    if (i < items.length - 1) dict.set(PDFName.of('Next'), refs[i + 1]);
    ctx.assign(refs[i], dict);
  });
  const outlines = ctx.obj({}) as PDFDict;
  outlines.set(PDFName.of('Type'), PDFName.of('Outlines'));
  outlines.set(PDFName.of('First'), refs[0]);
  outlines.set(PDFName.of('Last'), refs[refs.length - 1]);
  outlines.set(PDFName.of('Count'), PDFNumber.of(items.length));
  ctx.assign(outlinesRef, outlines);
  doc.catalog.set(PDFName.of('Outlines'), outlinesRef);
  return doc.save();
}

const BOOK: OutlineItem[] = [
  {
    title: 'Chapter 1',
    pageIndex: 0,
    children: [
      { title: 'Section 1.1', pageIndex: 1 },
      { title: 'Section 1.2', pageIndex: 3 },
    ],
  },
  {
    title: 'Chapter 2',
    pageIndex: 5,
    children: [{ title: 'Section 2.1', pageIndex: 6, children: [{ title: 'Deep 2.1.1', pageIndex: 7 }] }],
  },
  { title: 'Chapter 3', pageIndex: 8 },
];

describe('getBookmarkInfo', () => {
  it('reports levels, count and a flattened list (tree order)', async () => {
    const file = toFile(await makeOutlinePdf(BOOK, { pages: 10 }), 'book.pdf');
    const info = await getBookmarkInfo(file);
    expect(info.hasBookmarks).toBe(true);
    expect(info.levels).toEqual([1, 2, 3]);
    expect(info.count).toBe(7);
    expect(info.bookmarks.map((b) => [b.title, b.pageIndex, b.level])).toEqual([
      ['Chapter 1', 0, 1],
      ['Section 1.1', 1, 2],
      ['Section 1.2', 3, 2],
      ['Chapter 2', 5, 1],
      ['Section 2.1', 6, 2],
      ['Deep 2.1.1', 7, 3],
      ['Chapter 3', 8, 1],
    ]);
  });

  it('PDF without an outline -> hasBookmarks false', async () => {
    const info = await getBookmarkInfo(toFile(await makePdf({ pages: 2 }), 'plain.pdf'));
    // no `error`: the file loaded fine, it simply has no outline
    expect(info).toEqual({ hasBookmarks: false, levels: [], count: 0, bookmarks: [], skipped: 0 });
  });

  it('keeps non-Latin titles intact', async () => {
    const file = toFile(
      await makeOutlinePdf(
        [
          { title: 'Розділ 1. Вступ', pageIndex: 0 },
          { title: '第二章', pageIndex: 1 },
        ],
        { pages: 2 },
      ),
      'uk.pdf',
    );
    const info = await getBookmarkInfo(file);
    expect(info.bookmarks.map((b) => b.title)).toEqual(['Розділ 1. Вступ', '第二章']);
  });
});

describe('splitByBookmarks', () => {
  it('level 1: one part per chapter, contiguous, nothing lost when the first bookmark is on page 1', async () => {
    const file = toFile(await makeOutlinePdf(BOOK, { pages: 10 }), 'book.pdf');
    const { titles, pages } = await partsOf(file, 1);
    expect(titles).toEqual(['Chapter 1', 'Chapter 2', 'Chapter 3']);
    expect(pages).toEqual([labels(10).slice(0, 5), labels(10).slice(5, 8), labels(10).slice(8)]);
  });

  it('level 2: one part per section, titles are the level-2 titles', async () => {
    const file = toFile(await makeOutlinePdf(BOOK, { pages: 10 }), 'book.pdf');
    const { titles, pages } = await partsOf(file, 2);
    expect(titles.filter((t) => t.startsWith('Section'))).toEqual(['Section 1.1', 'Section 1.2', 'Section 2.1']);
    const s11 = pages[titles.indexOf('Section 1.1')];
    expect(s11.slice(-2)).toEqual(['Page 2', 'Page 3']);
    const s21 = pages[titles.indexOf('Section 2.1')];
    expect(s21).toEqual(['Page 7', 'Page 8', 'Page 9', 'Page 10']);
  });

  it('named destinations (LaTeX / hyperref style, /Dest (name) and /A /GoTo) resolve to the right pages', async () => {
    const file = toFile(
      await makeRawOutlinePdf(
        [
          { title: 'Intro', named: 'chapter.1', pageIndex: 0 },
          { title: 'Methods', named: 'chapter.2', pageIndex: 2, viaAction: true },
          { title: 'Results', pageIndex: 4, viaAction: true },
        ],
        6,
      ),
      'latex.pdf',
    );
    const { titles, pages } = await partsOf(file, 1);
    expect(titles).toEqual(['Intro', 'Methods', 'Results']);
    expect(pages).toEqual([['Page 1', 'Page 2'], ['Page 3', 'Page 4'], ['Page 5', 'Page 6']]);
  });

  it('level 3 works, level 4 is rejected with a clear message', async () => {
    const file = toFile(await makeOutlinePdf(BOOK, { pages: 10 }), 'book.pdf');
    const { titles, pages } = await partsOf(file, 3);
    expect(titles).toContain('Deep 2.1.1');
    expect(pages[titles.indexOf('Deep 2.1.1')].slice(-3)).toEqual(['Page 8', 'Page 9', 'Page 10']);
    await expect(splitByBookmarks(file, 4)).rejects.toThrow(/Maximum level in this PDF is 3/);
    await expect(splitByBookmarks(file, 0)).rejects.toThrow(/between 1 and 10/);
    await expect(splitByBookmarks(file, 11)).rejects.toThrow(/between 1 and 10/);
  });

  it('bookmarks listed out of page order are sorted by page and the titles follow their pages', async () => {
    const file = toFile(
      await makeOutlinePdf(
        [
          { title: 'Appendix', pageIndex: 4 },
          { title: 'Intro', pageIndex: 0 },
          { title: 'Body', pageIndex: 2 },
        ],
        { pages: 6 },
      ),
      'unordered.pdf',
    );
    const { titles, pages } = await partsOf(file, 1);
    expect(titles).toEqual(['Intro', 'Body', 'Appendix']);
    expect(pages).toEqual([['Page 1', 'Page 2'], ['Page 3', 'Page 4'], ['Page 5', 'Page 6']]);
  });

  it('several bookmarks on the same page: every bookmark still gets a file, later pages are not lost', async () => {
    const file = toFile(
      await makeOutlinePdf(
        [
          { title: 'Abstract', pageIndex: 0 },
          { title: 'Introduction', pageIndex: 0 },
          { title: 'Methods', pageIndex: 2 },
        ],
        { pages: 4 },
      ),
      'same-page.pdf',
    );
    const { titles, pages } = await partsOf(file, 1);
    expect(titles).toEqual(['Abstract', 'Introduction', 'Methods']);
    expect(pages).toEqual([['Page 1'], ['Page 1', 'Page 2'], ['Page 3', 'Page 4']]);
  });

  it('single-page PDF with one bookmark', async () => {
    const file = toFile(await makeOutlinePdf([{ title: 'Only', pageIndex: 0 }], { pages: 1 }), 'one.pdf');
    const { titles, pages } = await partsOf(file, 1);
    expect(titles).toEqual(['Only']);
    expect(pages).toEqual([['Page 1']]);
  });

  it('keeps page rotation and mixed page sizes', async () => {
    const file = toFile(
      await makeOutlinePdf(
        [
          { title: 'A', pageIndex: 0 },
          { title: 'B', pageIndex: 1 },
        ],
        { pages: 2, sizes: [[300, 400], [612, 792]], rotations: [90, 0] },
      ),
      'mixed.pdf',
    );
    const res = await splitByBookmarks(file, 1);
    const a = (await PDFDocument.load(res.pdfs[0])).getPage(0);
    const b = (await PDFDocument.load(res.pdfs[1])).getPage(0);
    expect([a.getWidth(), a.getHeight(), a.getRotation().angle]).toEqual([300, 400, 90]);
    expect([b.getWidth(), b.getHeight(), b.getRotation().angle]).toEqual([612, 792, 0]);
  });

  it('PDF without bookmarks -> clear error', async () => {
    const file = toFile(await makePdf({ pages: 3 }), 'plain.pdf');
    await expect(splitByBookmarks(file, 1)).rejects.toThrow(/No bookmarks found/);
  });

  it('zero-byte / non-PDF input -> rejects', async () => {
    await expect(splitByBookmarks(toFile(new Uint8Array(0), 'empty.pdf'), 1)).rejects.toThrow();
    await expect(splitByBookmarks(toFile('not a pdf', 'fake.pdf'), 1)).rejects.toThrow();
  });

  it('encrypted PDF -> rejects with a user-facing message, not the pdf-lib developer hint', async () => {
    const file = toFile(await makeEncryptFlaggedPdf(), 'locked.pdf');
    const err = await splitByBookmarks(file, 1).then(() => null, (e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err!.message).toMatch(/encrypted|password|protected/i);
    expect(err!.message).not.toMatch(/PDFDocument\.load|ignoreEncryption/);
  });

  it('pages before the first bookmark (cover, table of contents) go into a leading part, nothing is lost', async () => {
    const file = toFile(
      await makeOutlinePdf(
        [
          { title: 'Chapter 1', pageIndex: 2 },
          { title: 'Chapter 2', pageIndex: 4 },
        ],
        { pages: 6 },
      ),
      'front-matter.pdf',
    );
    const { pages } = await partsOf(file, 1);
    // every source page must end up in some part
    expect(new Set(pages.flat())).toEqual(new Set(labels(6)));
  });

  it('splitting at level 2 keeps the chapter opening page that precedes the first section', async () => {
    const file = toFile(await makeOutlinePdf(BOOK, { pages: 10 }), 'book.pdf');
    const { pages } = await partsOf(file, 2);
    expect(new Set(pages.flat())).toEqual(new Set(labels(10)));
  });

  it('a web-link bookmark (no page destination) is skipped instead of becoming a "page 1" split point', async () => {
    const file = toFile(
      await makeRawOutlinePdf(
        [
          { title: 'Chapter 1', pageIndex: 0 },
          { title: 'Chapter 2', pageIndex: 3 },
          { title: 'Visit our website', uri: 'https://example.com' },
        ],
        6,
      ),
      'weblink.pdf',
    );
    const { titles, pages } = await partsOf(file, 1);
    const ch1 = pages[titles.indexOf('Chapter 1')];
    expect(ch1).toEqual(['Page 1', 'Page 2', 'Page 3']);
    // a bookmark that does not point into the document must not produce a part of its own
    expect(titles).toEqual(['Chapter 1', 'Chapter 2']);
  });

  it('destinations written as a page NUMBER ([2 /Fit]) instead of a page ref resolve to that page', async () => {
    const file = toFile(
      await makeRawOutlinePdf(
        [
          { title: 'One', pageNumber: 0 },
          { title: 'Two', pageNumber: 2 },
          { title: 'Three', pageNumber: 4 },
        ],
        6,
      ),
      'int-dest.pdf',
    );
    const info = await getBookmarkInfo(file);
    expect(info.bookmarks.map((b) => b.pageIndex)).toEqual([0, 2, 4]);
    const { pages } = await partsOf(file, 1);
    expect(pages).toEqual([['Page 1', 'Page 2'], ['Page 3', 'Page 4'], ['Page 5', 'Page 6']]);
  });

  it('"folder" bookmarks without any destination (Part I / Part II parents that only group their children) start where their first child starts', async () => {
    // Part I (no dest) > A -> p1, B -> p2 ; Part II (no dest) > C -> p4, D -> p5
    const doc = await makePdfDoc({ pages: 6 });
    const ctx = doc.context;
    const pageRefs = doc.getPages().map((p) => p.ref);
    const outlinesRef = ctx.nextRef();
    const mk = (title: string, parent: PDFRef, pageIndex?: number) => {
      const d = ctx.obj({}) as PDFDict;
      d.set(PDFName.of('Title'), PDFHexString.fromText(title));
      d.set(PDFName.of('Parent'), parent);
      if (pageIndex !== undefined) d.set(PDFName.of('Dest'), ctx.obj([pageRefs[pageIndex], PDFName.of('Fit')]));
      return d;
    };
    const link = (dicts: PDFDict[], refs: PDFRef[]) =>
      dicts.forEach((d, i) => {
        if (i > 0) d.set(PDFName.of('Prev'), refs[i - 1]);
        if (i < dicts.length - 1) d.set(PDFName.of('Next'), refs[i + 1]);
      });
    const parentRefs = [ctx.nextRef(), ctx.nextRef()];
    const parents = [mk('Part I', outlinesRef), mk('Part II', outlinesRef)];
    link(parents, parentRefs);
    const kidsSpec: Array<Array<[string, number]>> = [[['A', 0], ['B', 1]], [['C', 3], ['D', 4]]];
    kidsSpec.forEach((spec, pi) => {
      const refs = spec.map(() => ctx.nextRef());
      const dicts = spec.map(([t, idx]) => mk(t, parentRefs[pi], idx));
      link(dicts, refs);
      dicts.forEach((d, i) => ctx.assign(refs[i], d));
      parents[pi].set(PDFName.of('First'), refs[0]);
      parents[pi].set(PDFName.of('Last'), refs[refs.length - 1]);
      parents[pi].set(PDFName.of('Count'), PDFNumber.of(refs.length));
    });
    parents.forEach((d, i) => ctx.assign(parentRefs[i], d));
    const outlines = ctx.obj({}) as PDFDict;
    outlines.set(PDFName.of('Type'), PDFName.of('Outlines'));
    outlines.set(PDFName.of('First'), parentRefs[0]);
    outlines.set(PDFName.of('Last'), parentRefs[1]);
    outlines.set(PDFName.of('Count'), PDFNumber.of(6));
    ctx.assign(outlinesRef, outlines);
    doc.catalog.set(PDFName.of('Outlines'), outlinesRef);
    const file = toFile(await doc.save(), 'folders.pdf');

    const info = await getBookmarkInfo(file);
    console.log('folder bookmarks ->', JSON.stringify(info.bookmarks.map((b) => [b.title, b.pageIndex, b.level])));
    const { titles, pages } = await partsOf(file, 1);
    console.log('level-1 parts ->', JSON.stringify(titles), JSON.stringify(pages));
    // a destination-less parent should start where its first child starts (or be skipped) - never "page 1"
    expect(pages[titles.indexOf('Part II')][0]).toBe('Page 4');
    expect(pages[titles.indexOf('Part I')]).toEqual(['Page 1', 'Page 2', 'Page 3']);
  });

  it('splitByBookmarksSimple returns the same parts (but throws the titles away)', async () => {
    const file = toFile(await makeOutlinePdf(BOOK, { pages: 10 }), 'book.pdf');
    const simple = await splitByBookmarksSimple(file, 1);
    expect(simple).toHaveLength(3);
  });
});

describe('splitByBookmarks result details', () => {
  it('the leading part is flagged as front matter and titled FRONT_MATTER_TITLE; bookmark parts are not', async () => {
    const file = toFile(
      await makeOutlinePdf(
        [
          { title: 'Chapter 1', pageIndex: 2 },
          { title: 'Chapter 2', pageIndex: 4 },
        ],
        { pages: 6 },
      ),
      'front-matter.pdf',
    );
    const res = await splitByBookmarks(file, 1);
    expect(res.titles).toEqual([FRONT_MATTER_TITLE, 'Chapter 1', 'Chapter 2']);
    expect(res.parts.map((p) => p.isFrontMatter)).toEqual([true, false, false]);
    expect(res.parts.map((p) => p.pageIndices)).toEqual([[0, 1], [2, 3], [4, 5]]);
    expect(res.pdfs).toHaveLength(3);
    expect(res.skipped).toBe(0);
  });

  it('no front-matter part when the first bookmark of the level is on page 1', async () => {
    const file = toFile(await makeOutlinePdf(BOOK, { pages: 10 }), 'book.pdf');
    const res = await splitByBookmarks(file, 1);
    expect(res.parts.some((p) => p.isFrontMatter)).toBe(false);
    expect(res.titles).toEqual(['Chapter 1', 'Chapter 2', 'Chapter 3']);
  });

  it('counts the bookmarks of the level that were skipped for lack of a page destination', async () => {
    const file = toFile(
      await makeRawOutlinePdf(
        [
          { title: 'Chapter 1', pageIndex: 0 },
          { title: 'Visit our website', uri: 'https://example.com' },
          { title: 'Chapter 2', pageIndex: 3 },
        ],
        6,
      ),
      'weblink.pdf',
    );
    const res = await splitByBookmarks(file, 1);
    expect(res.skipped).toBe(1);
    expect(res.titles).toEqual(['Chapter 1', 'Chapter 2']);
  });

  it('an outline whose entries all lack a page destination is rejected with a clear message', async () => {
    const file = toFile(
      await makeRawOutlinePdf([{ title: 'Home page', uri: 'https://example.com' }], 3),
      'links-only.pdf',
    );
    await expect(splitByBookmarks(file, 1)).rejects.toThrow(/No bookmarks found that lead to a page/);
  });

  it('each part keeps the document title (metadata survives the extraction)', async () => {
    const file = toFile(
      await makeOutlinePdf(
        [
          { title: 'A', pageIndex: 0 },
          { title: 'B', pageIndex: 1 },
        ],
        { pages: 2, title: 'Annual report' },
      ),
      'titled.pdf',
    );
    const res = await splitByBookmarks(file, 1);
    for (const bytes of res.pdfs) expect((await PDFDocument.load(bytes)).getTitle()).toBe('Annual report');
  });
});

describe('getBookmarkInfo error reporting', () => {
  it('distinguishes an encrypted file from "no bookmarks"', async () => {
    const info = await getBookmarkInfo(toFile(await makeEncryptFlaggedPdf(), 'locked.pdf'));
    expect(info.hasBookmarks).toBe(false);
    expect(info.error).toBe('encrypted');
  });

  it('reports zero-byte and non-PDF input as unreadable', async () => {
    expect((await getBookmarkInfo(toFile(new Uint8Array(0), 'empty.pdf'))).error).toBe('unreadable');
    expect((await getBookmarkInfo(toFile('definitely not a pdf', 'fake.pdf'))).error).toBe('unreadable');
  });

  it('an outline without any page destination -> no-destinations, not "no bookmarks"', async () => {
    const info = await getBookmarkInfo(
      toFile(await makeRawOutlinePdf([{ title: 'Home page', uri: 'https://example.com' }], 3), 'links-only.pdf'),
    );
    expect(info.hasBookmarks).toBe(false);
    expect(info.error).toBe('no-destinations');
    expect(info.skipped).toBe(1);
  });

  it('levels and count only include bookmarks that lead to a page; skipped ones keep pageIndex null', async () => {
    const info = await getBookmarkInfo(
      toFile(
        await makeRawOutlinePdf(
          [
            { title: 'Chapter 1', pageIndex: 0 },
            { title: 'Chapter 2', pageIndex: 3 },
            { title: 'Visit our website', uri: 'https://example.com' },
          ],
          6,
        ),
        'weblink.pdf',
      ),
    );
    expect(info.hasBookmarks).toBe(true);
    expect(info.levels).toEqual([1]);
    expect(info.count).toBe(2);
    expect(info.skipped).toBe(1);
    expect(info.bookmarks.map((b) => [b.title, b.pageIndex])).toEqual([
      ['Chapter 1', 0],
      ['Chapter 2', 3],
      ['Visit our website', null],
    ]);
  });
});

describe('file names', () => {
  it('keeps Unicode letters and only strips characters that are illegal in file names', () => {
    expect(sanitizeFileNamePart('Вступ', 'x')).toBe('Вступ');
    expect(sanitizeFileNamePart('Розділ 1. Основи', 'x')).toBe('Розділ 1. Основи');
    expect(sanitizeFileNamePart('第二章 方法', 'x')).toBe('第二章 方法');
    expect(sanitizeFileNamePart('Überblick / Résumé', 'x')).toBe('Überblick Résumé');
    expect(sanitizeFileNamePart('Part 1: "Intro" / <Overview>?', 'x')).toBe('Part 1 Intro Overview');
    expect(sanitizeFileNamePart('C:\\temp\\*.* | pipe', 'x')).toBe('Ctemp. pipe');
  });

  it('strips control and bidi/zero-width characters, trailing dots and spaces, collapses whitespace', () => {
    expect(sanitizeFileNamePart('a\u0000b\u001fc', 'x')).toBe('abc');
    expect(sanitizeFileNamePart('evil\u202Efdp.exe', 'x')).toBe('evilfdp.exe');
    expect(sanitizeFileNamePart('  many   spaces \t here ', 'x')).toBe('many spaces here');
    expect(sanitizeFileNamePart('Chapter 1...', 'x')).toBe('Chapter 1');
  });

  it('limits the length by code points (no split surrogate pairs) and falls back when nothing is left', () => {
    const long = sanitizeFileNamePart('x'.repeat(300), 'fallback');
    expect(long).toHaveLength(80);
    const emoji = sanitizeFileNamePart('😀'.repeat(100), 'fallback');
    expect(Array.from(emoji)).toHaveLength(80);
    expect(emoji.normalize()).toBe(emoji); // intact code points
    expect(sanitizeFileNamePart('???', 'bookmark_3')).toBe('bookmark_3');
    expect(sanitizeFileNamePart('', 'bookmark_1')).toBe('bookmark_1');
  });

  it('buildPartFileNames keeps exact names for distinct titles and de-duplicates repeats', () => {
    expect(buildPartFileNames('report', ['Intro', 'Body', 'Appendix'])).toEqual([
      'report_Intro.pdf',
      'report_Body.pdf',
      'report_Appendix.pdf',
    ]);
    const dup = buildPartFileNames('dup', ['Summary', 'Details', 'Summary', 'summary']);
    expect(dup).toEqual(['dup_Summary.pdf', 'dup_Details.pdf', 'dup_Summary (2).pdf', 'dup_summary (3).pdf']);
    expect(new Set(dup.map((n) => n.toLowerCase())).size).toBe(4);
    expect(buildPartFileNames('kniga', ['Вступ', '第二章'])).toEqual(['kniga_Вступ.pdf', 'kniga_第二章.pdf']);
    expect(buildPartFileNames('w', ['', '***'])).toEqual(['w_bookmark_1.pdf', 'w_bookmark_2.pdf']);
  });
});
