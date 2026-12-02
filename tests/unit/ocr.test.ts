/**
 * ocr + searchable-pdf (HIDDEN tools - /tools/ocr is linked from two blog posts but is a 404).
 * Lib-level audit of app/lib/pdf/ocrPdf.ts (makeSearchable.ts is a pure alias of it).
 *
 * The lib needs <canvas> (renderPageToDataUrl) and tesseract.js, neither of which runs in Node, so
 * both are mocked here: the renderer returns a dummy data URL and "Tesseract" returns a fixed word
 * list in the 1920px-wide pixel space ocrPdf renders at. Everything else (pdfjs document loading,
 * page-range parsing, page geometry, pdf-lib output) is the real code.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PDFName, PDFDict } from 'pdf-lib';
import { makePdf, toFile, loadPdf, pageTexts, A4, LETTER } from '../helpers/fixtures';
import { textItems } from './hidden.helpers';

const ocrState = vi.hoisted(() => ({
  words: [] as Array<{ text: string; bbox: { x0: number; y0: number; x1: number; y1: number } }>,
  fail: false,
  languages: [] as string[],
  recognized: 0,
}));

vi.mock('@/app/lib/pdf/pdfRender', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/app/lib/pdf/pdfRender')>();
  return {
    ...actual,
    // 1x1 transparent PNG
    renderPageToDataUrl: vi.fn(async () =>
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='),
  };
});

vi.mock('tesseract.js', () => {
  const api = {
    createWorker: async (language: string) => {
      ocrState.languages.push(language);
      return {
        recognize: async () => {
          ocrState.recognized += 1;
          if (ocrState.fail) throw new Error('Network error while fetching eng.traineddata');
          return { data: { text: ocrState.words.map((w) => w.text).join(' '), words: ocrState.words } };
        },
        terminate: async () => {},
      };
    },
  };
  return { default: api, ...api };
});

import { ocrPdf } from '@/app/lib/pdf/ocrPdf';
import { makeSearchable } from '@/app/lib/pdf/makeSearchable';

const WORDS = [
  { text: 'Hello', bbox: { x0: 192, y0: 1000, x1: 392, y1: 1040 } },
  { text: 'World', bbox: { x0: 420, y0: 1000, x1: 640, y1: 1040 } },
];

beforeEach(() => {
  ocrState.words = WORDS;
  ocrState.fail = false;
  ocrState.languages = [];
  ocrState.recognized = 0;
});

const pdfFile = async (opts = {}) => toFile(await makePdf(opts), 'scan.pdf');

describe('ocrPdf - what works', () => {
  it('passes the language to Tesseract and recognises one image per selected page', async () => {
    await ocrPdf(await pdfFile({ pages: 3 }), { language: 'deu', pageRange: '2-3' });
    expect(ocrState.languages).toEqual(['deu', 'deu']);
    expect(ocrState.recognized).toBe(2);
  });

  it('page range parsing: "1, 3", duplicates, out-of-range and garbage', async () => {
    const f = await pdfFile({ pages: 3 });
    const count = async (range: string) => {
      ocrState.recognized = 0;
      await ocrPdf(f, { pageRange: range });
      return ocrState.recognized;
    };
    expect(await count('1, 3')).toBe(2);
    expect(await count('2,2,2')).toBe(1);
    expect(await count('ALL')).toBe(3);
    expect(await count('2-99')).toBe(2);
  });

  it('makeSearchable is the same function (delegates to ocrPdf)', async () => {
    await makeSearchable(await pdfFile({ pages: 2 }), { language: 'fra' });
    expect(ocrState.languages).toEqual(['fra', 'fra']);
  });
});

describe('ocrPdf - defects', () => {
  it('BUG off-by-one: a 1-page scan yields a 1-page PDF that contains the recognised words (page 1 is always lost: pdfjs getPage(pageNumber - 1) -> getPage(0) throws and is swallowed)', async () => {
    const out = await ocrPdf(await pdfFile({ pages: 1 }));
    const texts = await pageTexts(out);
    expect(texts).toHaveLength(1);
    expect(texts[0]).toContain('Hello');
    expect(texts[0]).toContain('World');
  });

  it('BUG off-by-one: a 3-page scan yields 3 pages (today: 2, the first page is dropped)', async () => {
    const out = await ocrPdf(await pdfFile({ pages: 3 }));
    expect((await loadPdf(out)).getPageCount()).toBe(3);
  });

  it('BUG off-by-one: every output page has the size of ITS source page (today page N gets the size of page N-1)', async () => {
    const out = await ocrPdf(await pdfFile({ pages: 2, sizes: [A4, LETTER] }));
    const doc = await loadPdf(out);
    const last = doc.getPage(doc.getPageCount() - 1).getSize();
    expect([Math.round(last.width), Math.round(last.height)]).toEqual([Math.round(LETTER[0]), Math.round(LETTER[1])]);
  });

  it('BUG data-loss: the output page still shows the original scan (today it is a BLANK page that only carries invisible text)', async () => {
    const out = await ocrPdf(await pdfFile({ pages: 2 }));
    const doc = await loadPdf(out);
    const page = doc.getPage(0);
    const xobjects = page.node.Resources()?.lookupMaybe(PDFName.of('XObject'), PDFDict);
    // A searchable PDF = original page image (or the original page embedded as a form XObject) + text layer.
    expect(xobjects?.keys().length ?? 0).toBeGreaterThan(0);
  });

  it('BUG silent failure: when OCR fails on every page the promise rejects (today: resolves with a blank page and the UI says "Done!")', async () => {
    ocrState.fail = true;
    const result = await ocrPdf(await pdfFile({ pages: 2 })).then(
      async (bytes) => ({ ok: true as const, texts: await pageTexts(bytes) }),
      (e) => ({ ok: false as const, message: String(e?.message ?? e) }),
    );
    expect(result.ok).toBe(false);
  });

  it('BUG i18n: Cyrillic OCR output (language "ukr") ends up in the text layer (today drawText throws WinAnsi, the error is swallowed and the page has no text)', async () => {
    ocrState.words = [{ text: 'Привіт', bbox: { x0: 192, y0: 1000, x1: 392, y1: 1040 } }];
    const result = await ocrPdf(await pdfFile({ pages: 2 }), { language: 'ukr' }).then(
      async (bytes) => ({ ok: true as const, texts: await pageTexts(bytes) }),
      (e) => ({ ok: false as const, message: String(e?.message ?? e) }),
    );
    if (result.ok) expect(result.texts.join(' ')).toContain('Привіт');
    else {
      // Verifier note: re-throwing pdf-lib's raw "WinAnsi cannot encode" must not count as a fix.
      expect(result.message).toMatch(/font|character|unsupported/i);
      expect(result.message).not.toMatch(/WinAnsi cannot encode/);
    }
  });

  // Added by the verifier (missed by the audit): ocrPdf has its OWN range parser that silently drops everything
  // it does not understand; an empty selection then produces an empty document to which pdf-lib adds one blank
  // default A4 page - returned as a successful "Recognized PDF" without a single OCR call.
  it('BUG silent no-op: a page range that selects nothing ("9" on a 3-page PDF, "abc") rejects instead of returning one blank A4 page as success', async () => {
    for (const range of ['9', 'abc']) {
      ocrState.recognized = 0;
      const result = await ocrPdf(await pdfFile({ pages: 3 }), { pageRange: range }).then(
        async (bytes) => ({ ok: true as const, pages: (await loadPdf(bytes)).getPageCount() }),
        (e) => ({ ok: false as const, message: String(e?.message ?? e) }),
      );
      // Either a clear error, or (if the range is ignored) the whole document is processed. Never "1 blank page".
      if (result.ok) expect({ range, pages: result.pages, recognized: ocrState.recognized }).toEqual({ range, pages: 3, recognized: 3 });
    }
  });

  it('BUG coordinates: a word is placed on its baseline with a font size that matches the word box (today: fixed 10pt, anchored at the TOP of the box)', async () => {
    const out = await ocrPdf(await pdfFile({ pages: 2 }));
    const doc = await loadPdf(out);
    const { width, height } = doc.getPage(0).getSize();
    const scale = 1920 / width;
    const hello = (await textItems(out, 0)).find((t) => t.str === 'Hello');
    expect(hello).toBeTruthy();
    expect(hello!.x).toBeCloseTo(192 / scale, 0);
    const expectedBaseline = height - 1040 / scale; // bottom of the word box
    expect(Math.abs(hello!.y - expectedBaseline)).toBeLessThan(4);
    expect(hello!.height).toBeGreaterThan(((1040 - 1000) / scale) * 0.7);
  });
});
