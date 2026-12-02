/**
 * Regression tests for the content-b fixes (add-bookmarks, add-hyperlinks, add-attachments)
 * that the audit suites do not already pin down: reading the existing outline into editor
 * rows, the row <-> tree helpers, appending to an existing outline, friendly errors for
 * encrypted input, URI normalisation edge cases, rotation + CropBox combined, label
 * clipping, and the /EmbeddedFiles name tree (flattening /Kids, sorted keys, unique names).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  PDFArray,
  PDFDict,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFRef,
  PDFString,
  PDFStream,
  PDFRawStream,
  decodePDFRawStream,
} from 'pdf-lib';
import {
  addBookmarks,
  readBookmarks,
  readBookmarksFromDocument,
  flattenBookmarks,
  buildBookmarkTree,
} from '@/app/lib/pdf/addBookmarks';
import { addHyperlinks, normalizeUrl, toPdfUri, isValidLinkUrl } from '@/app/lib/pdf/addHyperlinks';
import { addAttachments } from '@/app/lib/pdf/addAttachments';
import { setUnicodeFontLoader, UNICODE_FONT_FILES, type UnicodeFontVariant } from '@/app/lib/pdf/unicodeText';
import { makePdf, makePdfDoc, makeOutlinePdf, makeDirtyPdf, toFile, loadPdf, pageTexts } from '../helpers/fixtures';

const FONT_DIR = path.resolve(__dirname, '..', '..', 'public', 'fonts');
beforeAll(() => {
  setUnicodeFontLoader(async (variant: UnicodeFontVariant) =>
    new Uint8Array(fs.readFileSync(path.join(FONT_DIR, UNICODE_FONT_FILES[variant]))),
  );
});
afterAll(() => setUnicodeFontLoader(null));

/* ------------------------------------------------------------------ helpers */

async function openWithPdfjs(bytes: Uint8Array) {
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.js');
  const lib = pdfjs.getDocument ? pdfjs : pdfjs.default;
  return lib.getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
}

interface ReadOutline { title: string; pageIndex: number | null; items: ReadOutline[] }

async function readOutlineWithPdfjs(bytes: Uint8Array): Promise<ReadOutline[]> {
  const doc = await openWithPdfjs(bytes);
  const conv = async (items: any[]): Promise<ReadOutline[]> => {
    const out: ReadOutline[] = [];
    for (const it of items ?? []) {
      const dest = typeof it.dest === 'string' ? await doc.getDestination(it.dest) : it.dest;
      const pageIndex = Array.isArray(dest) && dest[0] ? await doc.getPageIndex(dest[0]) : null;
      out.push({ title: it.title, pageIndex, items: await conv(it.items) });
    }
    return out;
  };
  const res = await conv(await doc.getOutline());
  await doc.destroy();
  return res;
}

async function visualLinks(bytes: Uint8Array, pageNumber: number) {
  const doc = await openWithPdfjs(bytes);
  const page = await doc.getPage(pageNumber);
  const viewport = page.getViewport({ scale: 1 });
  const annots = (await page.getAnnotations()).filter((a: any) => a.subtype === 'Link');
  const out = annots.map((a: any) => {
    const [x1, y1, x2, y2] = viewport.convertToViewportRectangle(a.rect);
    return {
      url: (a.url ?? a.unsafeUrl) as string | undefined,
      rect: {
        x: Math.min(x1, x2) / viewport.width,
        y: Math.min(y1, y2) / viewport.height,
        w: Math.abs(x2 - x1) / viewport.width,
        h: Math.abs(y2 - y1) / viewport.height,
      },
    };
  });
  await doc.destroy();
  return out as Array<{ url: string | undefined; rect: { x: number; y: number; w: number; h: number } }>;
}

async function visualTextItems(bytes: Uint8Array, pageNumber: number) {
  const doc = await openWithPdfjs(bytes);
  const page = await doc.getPage(pageNumber);
  const viewport = page.getViewport({ scale: 1 });
  const content = await page.getTextContent();
  const items = content.items
    .filter((it: any) => it.str && it.str.trim())
    .map((it: any) => {
      const [vx, vy] = viewport.convertToViewportPoint(it.transform[4], it.transform[5]);
      return { str: it.str as string, x: vx / viewport.width, y: vy / viewport.height };
    });
  await doc.destroy();
  return items as Array<{ str: string; x: number; y: number }>;
}

async function readAttachmentsWithPdfjs(bytes: Uint8Array): Promise<Record<string, Uint8Array>> {
  const doc = await openWithPdfjs(bytes);
  const raw = (await doc.getAttachments()) ?? {};
  const out: Record<string, Uint8Array> = {};
  for (const key of Object.keys(raw)) out[raw[key].filename ?? key] = new Uint8Array(raw[key].content);
  await doc.destroy();
  return out;
}

/** A PDF that declares /Encrypt in its trailer (what pdf-lib sees for every password-protected file). */
async function makeEncryptedLookingPdf(): Promise<Uint8Array> {
  const doc = await makePdfDoc({ pages: 2 });
  const plain = Buffer.from(await doc.save({ useObjectStreams: false })).toString('latin1');
  const pad = 'x'.repeat(32);
  const patched = plain.replace(
    /trailer\s*<</,
    `trailer\n<< /Encrypt << /Filter /Standard /V 1 /R 2 /Length 40 /P -44 /O (${pad}) /U (${pad}) >>`,
  );
  if (patched === plain) throw new Error('could not patch trailer');
  return new Uint8Array(Buffer.from(patched, 'latin1'));
}

/** Outline whose items use a named destination (/Names /Dests tree) and a /A GoTo action. */
async function makeNamedDestOutlinePdf(): Promise<Uint8Array> {
  const doc = await makePdfDoc({ pages: 3 });
  const ctx = doc.context;
  const pages = doc.getPages();
  const destArr = ctx.obj([pages[2].ref, PDFName.of('Fit')]);
  const destsTree = ctx.obj({ Names: [PDFHexString.fromText('chapter3'), destArr] });
  doc.catalog.set(PDFName.of('Names'), ctx.obj({ Dests: destsTree }));

  const outlinesRef = ctx.nextRef();
  const aRef = ctx.nextRef();
  const bRef = ctx.nextRef();
  const a = ctx.obj({
    Title: PDFHexString.fromText('Named'),
    Parent: outlinesRef,
    Dest: PDFHexString.fromText('chapter3'),
    Next: bRef,
  });
  const b = ctx.obj({
    Title: PDFHexString.fromText('GoTo'),
    Parent: outlinesRef,
    Prev: aRef,
    A: { S: 'GoTo', D: [pages[1].ref, PDFName.of('XYZ'), null, null, null] },
  });
  ctx.assign(aRef, a);
  ctx.assign(bRef, b);
  ctx.assign(outlinesRef, ctx.obj({ Type: 'Outlines', First: aRef, Last: bRef, Count: 2 }));
  doc.catalog.set(PDFName.of('Outlines'), outlinesRef);
  return doc.save();
}

/** PDF whose /EmbeddedFiles name tree is split over /Kids (as larger producers write it). */
async function makeKidsAttachmentPdf(): Promise<Uint8Array> {
  const doc = await loadPdf(await makePdf({ pages: 1 }));
  await doc.attach(new TextEncoder().encode('alpha'), 'a.txt', { mimeType: 'text/plain' });
  await doc.attach(new TextEncoder().encode('zulu'), 'z.txt', { mimeType: 'text/plain' });
  const flat = await loadPdf(await doc.save());
  const ctx = flat.context;
  const root = flat.catalog.lookup(PDFName.of('Names'), PDFDict).lookup(PDFName.of('EmbeddedFiles'), PDFDict);
  const names = root.lookup(PDFName.of('Names'), PDFArray);
  const kid1 = ctx.obj({ Names: [names.get(0), names.get(1)], Limits: [names.get(0), names.get(0)] });
  const kid2 = ctx.obj({ Names: [names.get(2), names.get(3)], Limits: [names.get(2), names.get(2)] });
  root.delete(PDFName.of('Names'));
  root.set(PDFName.of('Kids'), ctx.obj([ctx.register(kid1), ctx.register(kid2)]));
  root.set(PDFName.of('Limits'), ctx.obj([names.get(0), names.get(2)]));
  return flat.save();
}

function embeddedFileKeys(docBytes: Uint8Array) {
  return loadPdf(docBytes).then((doc) => {
    const root = doc.catalog.lookup(PDFName.of('Names'), PDFDict).lookup(PDFName.of('EmbeddedFiles'), PDFDict);
    expect(root.get(PDFName.of('Kids'))).toBeUndefined();
    const names = root.lookup(PDFName.of('Names'), PDFArray);
    const keys: string[] = [];
    for (let i = 0; i + 1 < names.size(); i += 2) keys.push((names.lookup(i) as PDFHexString | PDFString).decodeText());
    return { keys, names, doc };
  });
}

const text = (s: string) => new TextEncoder().encode(s);
const RECT = { x: 0.1, y: 0.2, w: 0.3, h: 0.05 };

/* ---------------------------------------------------------------- bookmarks */

describe('add-bookmarks – reading the existing outline', () => {
  it('readBookmarks returns the nested tree with 1-based pages (so the editor can start from it)', async () => {
    const src = await makeOutlinePdf(
      [
        { title: 'Part I', pageIndex: 0, children: [{ title: 'Ch 1', pageIndex: 1, children: [{ title: 'Sec 1.1', pageIndex: 2 }] }] },
        { title: 'Part II', pageIndex: 3 },
      ],
      { pages: 4 },
    );
    const tree = await readBookmarks(toFile(src, 'doc.pdf'));
    expect(tree).toEqual([
      {
        title: 'Part I',
        pageNumber: 1,
        level: 0,
        children: [{ title: 'Ch 1', pageNumber: 2, level: 1, children: [{ title: 'Sec 1.1', pageNumber: 3, level: 2 }] }],
      },
      { title: 'Part II', pageNumber: 4, level: 0 },
    ]);
    expect(flattenBookmarks(tree)).toEqual([
      { title: 'Part I', pageNumber: 1, level: 0 },
      { title: 'Ch 1', pageNumber: 2, level: 1 },
      { title: 'Sec 1.1', pageNumber: 3, level: 2 },
      { title: 'Part II', pageNumber: 4, level: 0 },
    ]);
  });

  it('resolves named destinations and /A GoTo actions; a PDF without outline gives []', async () => {
    const tree = await readBookmarks(toFile(await makeNamedDestOutlinePdf(), 'named.pdf'));
    expect(tree.map((b) => [b.title, b.pageNumber])).toEqual([['Named', 3], ['GoTo', 2]]);
    expect(await readBookmarks(toFile(await makePdf({ pages: 2 }), 'plain.pdf'))).toEqual([]);
  });

  it('survives a looping sibling list (cycle guard) and PDFDocEncoding titles', async () => {
    const doc = await makePdfDoc({ pages: 1 });
    const ctx = doc.context;
    const rootRef = ctx.nextRef();
    const aRef = ctx.nextRef();
    ctx.assign(aRef, ctx.obj({ Title: PDFString.of('Loop'), Parent: rootRef, Next: aRef, Dest: [doc.getPage(0).ref, PDFName.of('Fit')] }));
    ctx.assign(rootRef, ctx.obj({ Type: 'Outlines', First: aRef, Last: aRef, Count: 1 }));
    doc.catalog.set(PDFName.of('Outlines'), rootRef);
    expect(readBookmarksFromDocument(doc).map((b) => b.title)).toEqual(['Loop']);
  });

  it('buildBookmarkTree turns indent levels into children and clamps a jump of more than one level', () => {
    const tree = buildBookmarkTree([
      { title: 'A', pageNumber: 1, level: 0 },
      { title: 'A.1', pageNumber: 2, level: 1 },
      { title: 'A.1.x', pageNumber: 3, level: 5 }, // clamped to 2
      { title: 'B', pageNumber: 4, level: 0 },
      { title: 'orphan', pageNumber: 5, level: 3 }, // only one deeper than B -> 1
    ]);
    expect(tree.map((b) => b.title)).toEqual(['A', 'B']);
    expect(tree[0].children?.map((b) => b.title)).toEqual(['A.1']);
    expect(tree[0].children?.[0].children?.map((b) => [b.title, b.level])).toEqual([['A.1.x', 2]]);
    expect(tree[1].children?.map((b) => [b.title, b.level])).toEqual([['orphan', 1]]);
  });

  it('editor round trip: read -> rename one row -> write keeps the other entries and the nesting', async () => {
    const src = await makeOutlinePdf(
      [{ title: 'Old A', pageIndex: 0, children: [{ title: 'Old A.1', pageIndex: 1 }] }, { title: 'Old B', pageIndex: 2 }],
      { pages: 3 },
    );
    const rows = flattenBookmarks(await readBookmarks(toFile(src, 'doc.pdf')));
    rows[0] = { ...rows[0], title: 'Fresh', pageNumber: 2 };
    const out = await addBookmarks(toFile(src, 'doc.pdf'), { bookmarks: buildBookmarkTree(rows), replaceExisting: true });
    expect(await readOutlineWithPdfjs(out)).toEqual([
      { title: 'Fresh', pageIndex: 1, items: [{ title: 'Old A.1', pageIndex: 1, items: [] }] },
      { title: 'Old B', pageIndex: 2, items: [] },
    ]);
  });
});

describe('add-bookmarks – writing', () => {
  it('replaced outline objects are pruned (old titles do not linger in the file)', async () => {
    const src = await makeOutlinePdf([{ title: 'SecretOldTitle', pageIndex: 0 }], { pages: 2 });
    const out = await addBookmarks(toFile(src, 'doc.pdf'), { bookmarks: [{ title: 'New', pageNumber: 1 }] });
    const hex = Buffer.from(PDFHexString.fromText('SecretOldTitle').toString()).toString('latin1');
    expect(Buffer.from(out).toString('latin1')).not.toContain(hex);
    expect((await readOutlineWithPdfjs(out)).map((o) => o.title)).toEqual(['New']);
  });

  it('a 2000-character title with emoji is cut at 500 code points without splitting a surrogate pair', async () => {
    const title = '🚀'.repeat(600);
    const out = await addBookmarks(toFile(await makePdf({ pages: 1 }), 'doc.pdf'), { bookmarks: [{ title, pageNumber: 1 }] });
    const [first] = await readOutlineWithPdfjs(out);
    expect(Array.from(first.title)).toHaveLength(500);
    expect(first.title).toBe('🚀'.repeat(500));
  });

  it('line breaks and tabs inside a title become single spaces', async () => {
    const out = await addBookmarks(toFile(await makePdf({ pages: 1 }), 'doc.pdf'), {
      bookmarks: [{ title: 'Part\n1\tIntro', pageNumber: 1 }],
    });
    expect((await readOutlineWithPdfjs(out))[0].title).toBe('Part 1 Intro');
  });

  it('replaceExisting: false appends nested items with a valid Count and leaves the old tree intact', async () => {
    const src = await makeOutlinePdf(
      [{ title: 'Old A', pageIndex: 0, children: [{ title: 'Old A.1', pageIndex: 1 }] }, { title: 'Old B', pageIndex: 2 }],
      { pages: 4 },
    );
    const out = await addBookmarks(toFile(src, 'doc.pdf'), {
      bookmarks: [{ title: 'New', pageNumber: 4, children: [{ title: 'New.1', pageNumber: 4 }] }],
      replaceExisting: false,
    });
    expect(await readOutlineWithPdfjs(out)).toEqual([
      { title: 'Old A', pageIndex: 0, items: [{ title: 'Old A.1', pageIndex: 1, items: [] }] },
      { title: 'Old B', pageIndex: 2, items: [] },
      { title: 'New', pageIndex: 3, items: [{ title: 'New.1', pageIndex: 3, items: [] }] },
    ]);
    const doc = await loadPdf(out);
    const root = doc.catalog.lookup(PDFName.of('Outlines'), PDFDict);
    expect(root.lookup(PDFName.of('Count'), PDFNumber).asNumber()).toBe(5);
    expect(root.get(PDFName.of('Last'))).toBeInstanceOf(PDFRef);
  });

  it('password-protected input gives the friendly PDF_ENCRYPTED message, never the raw pdf-lib text', async () => {
    const err = await addBookmarks(toFile(await makeEncryptedLookingPdf(), 'locked.pdf'), {
      bookmarks: [{ title: 'A', pageNumber: 1 }],
    }).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.code).toBe('PDF_ENCRYPTED');
    expect(err.message).toMatch(/password/i);
    expect(err.message).not.toMatch(/ignoreEncryption|PDFDocument/);
  });
});

/* --------------------------------------------------------------- hyperlinks */

describe('add-hyperlinks – URL handling', () => {
  it.each(['https://', 'http://', 'mailto:', 'mailto:nobody', 'https://?q=1'])('%j is not a valid link target', (url) => {
    expect(isValidLinkUrl(url)).toBe(false);
  });

  it('toPdfUri percent-encodes non-ASCII, punycodes IDN hosts, keeps existing %XX and parentheses', () => {
    expect(toPdfUri('https://uk.wikipedia.org/wiki/Україна')).toBe('https://uk.wikipedia.org/wiki/%D0%A3%D0%BA%D1%80%D0%B0%D1%97%D0%BD%D0%B0');
    expect(toPdfUri('https://bücher.example/')).toBe('https://xn--bcher-kva.example/');
    expect(toPdfUri('https://example.com/a%20b')).toBe('https://example.com/a%20b');
    expect(toPdfUri('https://en.wikipedia.org/wiki/PDF_(disambiguation)')).toBe('https://en.wikipedia.org/wiki/PDF_(disambiguation)');
    expect(toPdfUri('mailto:jane@example.com?subject=hi')).toBe('mailto:jane@example.com?subject=hi');
  });

  it('a bare e-mail address becomes mailto:, javascript: and plain words stay rejected', () => {
    expect(normalizeUrl('jane@example.com')).toBe('mailto:jane@example.com');
    expect(normalizeUrl('javascript:alert(1)')).toBe('javascript:alert(1)');
    expect(isValidLinkUrl(normalizeUrl('javascript:alert(1)'))).toBe(false);
    expect(isValidLinkUrl(normalizeUrl('not a url'))).toBe(false);
  });

  it('the stored /URI is an escaped ASCII literal: unbalanced parentheses survive a reader round trip', async () => {
    // (a backslash in an http path is folded to "/" by the URL parser, as browsers do)
    const url = 'https://example.com/a(b)c)d?x=(1';
    const out = await addHyperlinks(toFile(await makePdf({ pages: 1 }), 'doc.pdf'), {
      hyperlinks: [{ url, pageNumber: 1, rect: RECT }],
    });
    expect(await pageTexts(out)).toEqual(['Page 1']);
    const [link] = await visualLinks(out, 1);
    expect(link.url).toBe(url);
    const doc = await loadPdf(out);
    const a = doc.getPage(0).node.Annots()!.lookup(0, PDFDict);
    const uri = a.lookup(PDFName.of('A'), PDFDict).lookup(PDFName.of('URI')) as PDFString;
    expect(uri.asString()).toBe('https://example.com/a\\(b\\)c\\)d?x=\\(1');
    expect(uri.decodeText()).toBe(url);
  });

  it('the error for a row without address names the row number', async () => {
    await expect(
      addHyperlinks(toFile(await makePdf({ pages: 1 }), 'doc.pdf'), {
        hyperlinks: [{ url: 'https://ok.example', pageNumber: 1, rect: RECT }, { url: 'https://', pageNumber: 1, rect: RECT }],
      }),
    ).rejects.toThrow(/Link 2/);
  });
});

describe('add-hyperlinks – geometry and labels', () => {
  it.each([90, 180, 270])('rotation %i combined with an offset MediaBox + CropBox still matches the preview', async (rot) => {
    const doc = await makePdfDoc({ pages: 1, rotations: [rot] });
    const page = doc.getPage(0);
    page.setMediaBox(100, 100, 595.28, 841.89);
    page.setCropBox(120, 120, 500, 700);
    const out = await addHyperlinks(toFile(await doc.save(), 'combo.pdf'), {
      hyperlinks: [{ url: 'https://example.com', pageNumber: 1, rect: RECT, label: 'Click here' }],
    });
    const [link] = await visualLinks(out, 1);
    expect(Math.abs(link.rect.x - RECT.x)).toBeLessThan(0.005);
    expect(Math.abs(link.rect.y - RECT.y)).toBeLessThan(0.005);
    expect(Math.abs(link.rect.w - RECT.w)).toBeLessThan(0.005);
    expect(Math.abs(link.rect.h - RECT.h)).toBeLessThan(0.005);
    const label = (await visualTextItems(out, 1)).find((i) => i.str.includes('Click here'));
    expect(label).toBeTruthy();
    expect(label!.x).toBeGreaterThanOrEqual(RECT.x - 0.01);
    expect(label!.x).toBeLessThanOrEqual(RECT.x + RECT.w + 0.01);
    expect(label!.y).toBeGreaterThanOrEqual(RECT.y - 0.01);
    expect(label!.y).toBeLessThanOrEqual(RECT.y + RECT.h + 0.01);
  });

  it('a label that does not fit even at 6pt is clipped with an ellipsis instead of spilling below the box', async () => {
    const rect = { x: 0.1, y: 0.5, w: 0.25, h: 0.02 }; // ~17pt high on A4: one 9pt line, two 6pt lines at most
    const label = Array.from({ length: 40 }, (_, i) => `word${i}`).join(' ');
    const out = await addHyperlinks(toFile(await makePdf({ pages: 1 }), 'doc.pdf'), {
      hyperlinks: [{ url: 'https://example.com', pageNumber: 1, rect, label }],
    });
    const items = (await visualTextItems(out, 1)).filter((i) => !/^Page 1$/.test(i.str));
    expect(items.length).toBeGreaterThanOrEqual(1);
    expect(items.length).toBeLessThanOrEqual(2);
    const drawn = items.map((i) => i.str).join(' ');
    expect(drawn.endsWith('…')).toBe(true);
    expect(drawn).not.toContain('word39');
    for (const it of items) {
      expect(it.y).toBeLessThanOrEqual(rect.y + rect.h + 0.002);
      expect(it.y).toBeGreaterThanOrEqual(rect.y);
    }
  });

  it('a label that fits on two lines is wrapped, every baseline inside the box, nothing truncated', async () => {
    const rect = { x: 0.1, y: 0.5, w: 0.3, h: 0.05 };
    const out = await addHyperlinks(toFile(await makePdf({ pages: 1 }), 'doc.pdf'), {
      hyperlinks: [{ url: 'https://example.com', pageNumber: 1, rect, label: 'Download the complete annual report now' }],
    });
    const items = (await visualTextItems(out, 1)).filter((i) => !/^Page 1$/.test(i.str));
    expect(items.length).toBeGreaterThanOrEqual(2);
    expect(items.map((i) => i.str).join(' ')).toBe('Download the complete annual report now');
    for (const it of items) {
      expect(it.y).toBeLessThanOrEqual(rect.y + rect.h);
      expect(it.y).toBeGreaterThanOrEqual(rect.y);
    }
  });

  it('a Cyrillic label is real extractable text drawn with the embedded Unicode font', async () => {
    const out = await addHyperlinks(toFile(await makePdf({ pages: 1 }), 'doc.pdf'), {
      hyperlinks: [{ url: 'https://example.com', pageNumber: 1, rect: RECT, label: 'Перейти на сайт' }],
    });
    expect((await pageTexts(out))[0]).toContain('Перейти на сайт');
  });

  it('CJK / emoji characters the fallback font lacks are reported through onWarning, links still written', async () => {
    const warnings: Array<{ code: string; characters: string[]; message: string }> = [];
    const out = await addHyperlinks(toFile(await makePdf({ pages: 1 }), 'doc.pdf'), {
      hyperlinks: [{ url: 'https://example.com', pageNumber: 1, rect: RECT, label: '公式サイト 🔗' }],
      onWarning: (w) => warnings.push(w),
    });
    expect(warnings).toHaveLength(1);
    expect(warnings[0].code).toBe('UNSUPPORTED_CHARACTERS');
    expect(warnings[0].characters).toContain('公');
    expect(warnings[0].message).toContain('公');
    expect(await visualLinks(out, 1)).toHaveLength(1);
  });

  it('password-protected input gives the friendly PDF_ENCRYPTED message', async () => {
    const err = await addHyperlinks(toFile(await makeEncryptedLookingPdf(), 'locked.pdf'), {
      hyperlinks: [{ url: 'https://example.com', pageNumber: 1, rect: RECT }],
    }).catch((e) => e);
    expect(err.code).toBe('PDF_ENCRYPTED');
    expect(err.message).not.toMatch(/ignoreEncryption|PDFDocument/);
  });
});

/* -------------------------------------------------------------- attachments */

describe('add-attachments – name tree', () => {
  it('an existing /Kids tree is flattened so readers list the old AND the new files', async () => {
    const out = await addAttachments(toFile(await makeKidsAttachmentPdf(), 'kids.pdf'), {
      attachments: [toFile(text('mid'), 'm.txt', 'text/plain')],
    });
    const viaPdfjs = await readAttachmentsWithPdfjs(out);
    expect(Object.keys(viaPdfjs).sort()).toEqual(['a.txt', 'm.txt', 'z.txt']);
    expect(new TextDecoder().decode(viaPdfjs['a.txt'])).toBe('alpha');
    expect(new TextDecoder().decode(viaPdfjs['m.txt'])).toBe('mid');
    const { keys } = await embeddedFileKeys(out);
    expect(keys).toEqual(['a.txt', 'm.txt', 'z.txt']);
  });

  it('keys are written sorted (spec order) even when files are added out of order', async () => {
    const out = await addAttachments(toFile(await makePdf({ pages: 1 }), 'doc.pdf'), {
      attachments: [toFile(text('1'), 'zeta.bin', ''), toFile(text('2'), 'alpha.bin', ''), toFile(text('3'), 'Mu.bin', '')],
    });
    const { keys } = await embeddedFileKeys(out);
    expect(keys).toEqual(['Mu.bin', 'alpha.bin', 'zeta.bin']);
  });

  it('names are made unique against files already in the PDF and within the batch', async () => {
    const out = await addAttachments(toFile(await makeDirtyPdf(), 'dirty.pdf'), {
      attachments: [
        toFile(text('one'), 'hidden.txt', 'text/plain'),
        toFile(text('two'), 'hidden.txt', 'text/plain'),
        toFile(text('three'), 'noext', ''),
        toFile(text('four'), 'noext', ''),
      ],
    });
    const viaPdfjs = await readAttachmentsWithPdfjs(out);
    expect(Object.keys(viaPdfjs).sort()).toEqual(['hidden (2).txt', 'hidden (3).txt', 'hidden.txt', 'noext', 'noext (2)'].sort());
    expect(new TextDecoder().decode(viaPdfjs['hidden.txt'])).toBe('hidden attachment');
    expect(new TextDecoder().decode(viaPdfjs['hidden (2).txt'])).toBe('one');
    expect(new TextDecoder().decode(viaPdfjs['hidden (3).txt'])).toBe('two');
  });

  it('writes MIME subtype (octet-stream fallback), description, size and dates into the file specification', async () => {
    const when = Date.UTC(2024, 4, 6, 12, 30, 0);
    const payload = text('hello');
    const file = new File([payload as BlobPart], 'notes.txt', { type: '', lastModified: when });
    const out = await addAttachments(toFile(await makePdf({ pages: 1 }), 'doc.pdf'), { attachments: [file] });
    const { names } = await embeddedFileKeys(out);
    const spec = names.lookup(1, PDFDict);
    expect(spec.lookup(PDFName.of('Type'))).toBe(PDFName.of('Filespec'));
    expect((spec.lookup(PDFName.of('UF')) as PDFHexString).decodeText()).toBe('notes.txt');
    expect((spec.lookup(PDFName.of('Desc')) as PDFHexString).decodeText()).toBe('notes.txt');
    const stream = spec.lookup(PDFName.of('EF'), PDFDict).lookup(PDFName.of('F'), PDFStream) as PDFRawStream;
    expect(stream.dict.lookup(PDFName.of('Subtype'))).toBe(PDFName.of('application/octet-stream'));
    const params = stream.dict.lookup(PDFName.of('Params'), PDFDict);
    expect(params.lookup(PDFName.of('Size'), PDFNumber).asNumber()).toBe(payload.length);
    expect((params.lookup(PDFName.of('ModDate')) as PDFString).asString()).toMatch(/^D:20240506/);
    expect((params.lookup(PDFName.of('CreationDate')) as PDFString).asString()).toMatch(/^D:20240506/);
    expect(Buffer.from(decodePDFRawStream(stream).decode()).equals(Buffer.from(payload))).toBe(true);
  });

  it('password-protected input gives the friendly PDF_ENCRYPTED message', async () => {
    const err = await addAttachments(toFile(await makeEncryptedLookingPdf(), 'locked.pdf'), {
      attachments: [toFile(text('x'), 'x.txt', 'text/plain')],
    }).catch((e) => e);
    expect(err.code).toBe('PDF_ENCRYPTED');
    expect(err.message).not.toMatch(/ignoreEncryption|PDFDocument/);
  });
});
