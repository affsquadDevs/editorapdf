/**
 * foundation — adversarial review tests for app/lib/pdf/unicodeText.ts.
 *
 * Cases the first test file skipped: what the consumers will actually do with the result
 * (measure whole strings, call concurrently, pass a StandardFonts entry instead of bold/italic,
 * save twice), odd input (flags, ZWJ before a newline, undrawable replacement, compatibility
 * characters) and size/performance sanity. Fixtures as in foundation-unicode-text.test.ts.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { PDFDocument, PDFFont, StandardFonts } from 'pdf-lib';
import { Encodings } from '@pdf-lib/standard-fonts';

import {
  canEncodeWinAnsi,
  normalizeText,
  splitClusters,
  fontCharacterSet,
  sanitizeForFont,
  loadUnicodeFontBytes,
  setUnicodeFontLoader,
  clearUnicodeFontCache,
  embedFontForText,
  prepareText,
  wrapText,
  UnicodeFontLoadError,
  UNICODE_FONT_FILES,
  type UnicodeFontVariant,
} from '@/app/lib/pdf/unicodeText';
import { pageTexts } from '../helpers/fixtures';

const ROOT = path.resolve(__dirname, '..', '..');
const FONT_DIR = path.join(ROOT, 'public', 'fonts');

const fsLoader = vi.fn(async (variant: UnicodeFontVariant) =>
  new Uint8Array(fs.readFileSync(path.join(FONT_DIR, UNICODE_FONT_FILES[variant]))),
);

beforeAll(() => {
  if (!fs.existsSync(path.join(FONT_DIR, 'DejaVuSans.ttf'))) {
    execFileSync('node', [path.join(ROOT, 'scripts', 'copy-static-assets.js')], { stdio: 'ignore' });
  }
  setUnicodeFontLoader(fsLoader);
});

afterAll(() => setUnicodeFontLoader(null));
afterEach(() => vi.unstubAllGlobals());

const CYRILLIC = 'Привіт, світ!';

/* ------------------------------------------------------------------------------------------ */

describe('sanitised text is really safe for widthOfTextAtSize (consumer pattern)', () => {
  it('multi-line input: singleLine option folds newlines so whole-string measuring never throws', async () => {
    // signPdf / addWatermark / addStamp measure the whole string with widthOfTextAtSize, which
    // (unlike drawText) does not split on "\n" and throws for standard fonts.
    const doc = await PDFDocument.create();
    const helvetica = await doc.embedFont(StandardFonts.Helvetica);
    const multi = sanitizeForFont(helvetica, 'John\r\nDoe');
    expect(multi.text).toBe('John\nDoe');
    expect(() => helvetica.widthOfTextAtSize(multi.text, 12)).toThrow(/WinAnsi/); // the trap
    const single = sanitizeForFont(helvetica, 'John\r\nDoe Jr', { singleLine: true });
    expect(single).toEqual({ text: 'John Doe Jr', missing: [] });
    expect(() => helvetica.widthOfTextAtSize(single.text, 12)).not.toThrow();

    const prepared = await prepareText(doc, ['a\nb', 'Привіт\nсвіт'], { singleLine: true });
    expect(prepared.texts).toEqual(['a b', 'Привіт світ']);
    for (const t of prepared.texts) expect(() => prepared.font.widthOfTextAtSize(t, 12)).not.toThrow();
  });

  it('a replacement the font cannot draw falls back to "?" instead of crashing later', async () => {
    const doc = await PDFDocument.create();
    const helvetica = await doc.embedFont(StandardFonts.Helvetica);
    const r = sanitizeForFont(helvetica, 'a漢b', { replacement: '□' }); // □ is not WinAnsi
    expect(r.text).toBe('a?b');
    expect(() => helvetica.widthOfTextAtSize(r.text, 12)).not.toThrow();
    // DejaVu has □, so there it is honoured.
    const { font: dejavu } = await embedFontForText(doc, 'ł');
    expect(sanitizeForFont(dejavu, 'a漢b', { replacement: '□' }).text).toBe('a□b');
    // A replacement containing newlines / tabs is normalised like any other text.
    expect(sanitizeForFont(helvetica, '漢', { replacement: '\t' }).text).toBe('    ');
  });

  it('keeps a newline that directly follows a ZWJ', async () => {
    const doc = await PDFDocument.create();
    const helvetica = await doc.embedFont(StandardFonts.Helvetica);
    expect(sanitizeForFont(helvetica, 'a‍\nb')).toEqual({ text: 'a\nb', missing: [] });
    expect(splitClusters('a‍\nb').map((c) => c.join(''))).toEqual(['a', '‍', '\n', 'b']);
  });

  it('a regional-indicator flag becomes one replacement, not two', async () => {
    const doc = await PDFDocument.create();
    const { font } = await embedFontForText(doc, 'ł');
    expect(splitClusters('\u{1f1fa}\u{1f1e6}x\u{1f1e9}').map((c) => c.join(''))).toEqual(['\u{1f1fa}\u{1f1e6}', 'x', '\u{1f1e9}']);
    expect(sanitizeForFont(font, 'UA \u{1f1fa}\u{1f1e6}!')).toEqual({ text: 'UA ?!', missing: ['\u{1f1fa}', '\u{1f1e6}'] });
  });

  it('uses the compatibility form of a character the font lacks before giving up (ﬁ → fi, Å → Å)', async () => {
    const doc = await PDFDocument.create();
    const helvetica = await doc.embedFont(StandardFonts.Helvetica);
    // U+212B ANGSTROM SIGN composes to U+00C5 under NFC (already WinAnsi).
    expect(sanitizeForFont(helvetica, 'Å')).toEqual({ text: 'Å', missing: [] });
    // Presentation-form ligatures from copy-pasted PDFs: NFKC gives "fi"/"fl", not "?".
    expect(sanitizeForFont(helvetica, 'ofﬁce ﬂow')).toEqual({ text: 'office flow', missing: [] });
    // Fullwidth Latin, circled digits etc. only when every resulting code point is drawable.
    expect(sanitizeForFont(helvetica, 'ＡＢ')).toEqual({ text: 'AB', missing: [] });
    // Characters whose compatibility form is itself undrawable are still replaced + reported.
    expect(sanitizeForFont(helvetica, '㈱')).toEqual({ text: '?', missing: ['㈱'] }); // ㈱ -> (株)
    // Superscript two is WinAnsi: the NFKC fallback must not touch drawable characters.
    expect(sanitizeForFont(helvetica, 'm²')).toEqual({ text: 'm²', missing: [] });
  });
});

/* ------------------------------------------------------------------------------------------ */

describe('embedFontForText ergonomics', () => {
  it('infers bold/italic from a StandardFonts entry when the flags are not given (exportPdf font map)', async () => {
    const doc = await PDFDocument.create();
    const latin = await embedFontForText(doc, 'abc', { standard: StandardFonts.TimesRomanBoldItalic });
    expect(latin.font.name).toBe('Times-BoldItalic');
    const cyr = await embedFontForText(doc, CYRILLIC, { standard: StandardFonts.TimesRomanBoldItalic });
    expect(cyr.font.name).toBe('DejaVuSans-BoldOblique');
    expect((await embedFontForText(doc, CYRILLIC, { standard: StandardFonts.CourierBold })).font.name).toBe('DejaVuSans-Bold');
    expect((await embedFontForText(doc, CYRILLIC, { standard: StandardFonts.HelveticaOblique })).font.name).toBe('DejaVuSans-Oblique');
    expect((await embedFontForText(doc, CYRILLIC, { standard: StandardFonts.TimesRomanItalic })).font.name).toBe('DejaVuSans-Oblique');
    // Explicit flags still win.
    expect((await embedFontForText(doc, CYRILLIC, { standard: StandardFonts.CourierBold, bold: false })).font.name).toBe('DejaVuSans');
  });

  it('registers fontkit exactly once even when the first two calls run concurrently', async () => {
    const doc = await PDFDocument.create();
    const spy = vi.spyOn(doc, 'registerFontkit');
    const [a, b, c] = await Promise.all([
      embedFontForText(doc, CYRILLIC),
      embedFontForText(doc, CYRILLIC, { bold: true }),
      embedFontForText(doc, CYRILLIC, { italic: true }),
    ]);
    expect(spy).toHaveBeenCalledTimes(1);
    expect([a.font.name, b.font.name, c.font.name]).toEqual(['DejaVuSans', 'DejaVuSans-Bold', 'DejaVuSans-Oblique']);
  });

  it('DejaVu covers every WinAnsi code point, so switching a batch to it never loses a character', async () => {
    const doc = await PDFDocument.create();
    const { font } = await embedFontForText(doc, CYRILLIC);
    const set = fontCharacterSet(font);
    const lacking = Encodings.WinAnsi.supportedCodePoints.filter((cp) => !set.has(cp));
    expect(lacking).toEqual([]);
    const all = String.fromCodePoint(...Encodings.WinAnsi.supportedCodePoints);
    expect(sanitizeForFont(font, all).missing).toEqual([]);
  });

  it('works on a document loaded from existing bytes and the text extracts', async () => {
    const src = await PDFDocument.create();
    src.addPage([300, 300]);
    const doc = await PDFDocument.load(await src.save());
    const { font, texts } = await prepareText(doc, 'Zażółć → ∞');
    doc.getPage(0).drawText(texts[0], { x: 20, y: 150, size: 12, font });
    expect(await pageTexts(await doc.save())).toEqual(['Zażółć → ∞']);
  });

  it('empty inputs: no text, empty strings, empty batch', async () => {
    const doc = await PDFDocument.create();
    expect((await embedFontForText(doc, [])).unicode).toBe(false);
    expect(await prepareText(doc, '')).toMatchObject({ unicode: false, texts: [''], missing: [] });
    expect((await prepareText(doc, ['', '\n', '​'])).texts).toEqual(['', '\n', '']);
  });

  it('pdf-lib subset hazard (pinned): new glyphs drawn after a save() break the second save', async () => {
    // Consumers must collect all strings before the single save (documented in the module).
    // If this test starts failing after a pdf-lib upgrade the warning can be dropped.
    const doc = await PDFDocument.create();
    const { font } = await embedFontForText(doc, 'Привіт');
    const page = doc.addPage([300, 300]);
    page.drawText('Привіт', { x: 20, y: 150, size: 12, font });
    await doc.save();
    page.drawText('Привіт', { x: 20, y: 100, size: 12, font }); // same glyphs: fine
    await expect(doc.save()).resolves.toBeInstanceOf(Uint8Array);
    page.drawText('Zażółć', { x: 20, y: 50, size: 12, font }); // new glyphs: pdf-lib bug
    await expect(doc.save()).rejects.toThrow();
  });
});

/* ------------------------------------------------------------------------------------------ */

describe('loader (browser vs Node)', () => {
  it('falls back to fetch with a root-relative URL that survives locale-prefixed routes', async () => {
    setUnicodeFontLoader(null);
    try {
      const fetchMock = vi.fn(async (url: string) => new Response(fs.readFileSync(path.join(FONT_DIR, path.basename(url)))));
      vi.stubGlobal('fetch', fetchMock);
      await loadUnicodeFontBytes('italic');
      const [url] = fetchMock.mock.calls[0] as [string];
      expect(url.startsWith('/fonts/')).toBe(true);
      expect(url).not.toMatch(/^https?:/);
    } finally {
      setUnicodeFontLoader(fsLoader);
    }
  });

  it('gives a UnicodeFontLoadError when no fetch exists and no loader was injected', async () => {
    setUnicodeFontLoader(null);
    try {
      vi.stubGlobal('fetch', undefined);
      await expect(loadUnicodeFontBytes('regular')).rejects.toBeInstanceOf(UnicodeFontLoadError);
    } finally {
      setUnicodeFontLoader(fsLoader);
    }
  });

  it('concurrent first loads of one variant hit the loader once', async () => {
    clearUnicodeFontCache();
    fsLoader.mockClear();
    const [a, b, c] = await Promise.all([
      loadUnicodeFontBytes('boldItalic'),
      loadUnicodeFontBytes('boldItalic'),
      loadUnicodeFontBytes('boldItalic'),
    ]);
    expect(fsLoader).toHaveBeenCalledTimes(1);
    expect(a).toBe(b);
    expect(b).toBe(c);
  });
});

/* ------------------------------------------------------------------------------------------ */

describe('wrapText exactness', () => {
  /** Naive reference: re-measure every candidate line with widthOfTextAtSize. */
  function naiveWrap(font: PDFFont, text: string, size: number, maxWidth: number): string[] {
    const lines: string[] = [];
    for (const paragraph of text.split('\n')) {
      let line = '';
      for (const word of paragraph.split(' ').filter(Boolean)) {
        const candidate = line ? `${line} ${word}` : word;
        if (font.widthOfTextAtSize(candidate, size) <= maxWidth) line = candidate;
        else {
          if (line) lines.push(line);
          line = word;
        }
      }
      lines.push(line);
    }
    return lines;
  }

  it('matches whole-line measuring for DejaVu (additive fast path) and Helvetica (kerned)', async () => {
    const doc = await PDFDocument.create();
    const helvetica = await doc.embedFont(StandardFonts.Helvetica);
    const { font: dejavu } = await embedFontForText(doc, CYRILLIC);
    const latin = 'Swift brown vixens jump over the lazy dog. AVAST, Yo! To Te We; office: flow "quoted" rhythm fyord\nnext paragraph of text that wraps';
    const cyr = 'Швидка бура лисиця перестрибує через ледачого собаку. Так, ні; Ярослав: «Щука» — ∞ ≥ 42 → ok\nдругий абзац';
    // The reference does not hard-break, so only widths at which every word fits on its own.
    for (const word of `${latin} ${cyr}`.split(/\s+/)) expect(dejavu.widthOfTextAtSize(word, 11)).toBeLessThanOrEqual(90);
    for (const width of [90, 97.3, 150, 240]) {
      expect(wrapText(helvetica, latin, 11, width)).toEqual(naiveWrap(helvetica, latin, 11, width));
      expect(wrapText(dejavu, cyr, 11, width)).toEqual(naiveWrap(dejavu, cyr, 11, width));
      expect(wrapText(dejavu, latin, 11, width)).toEqual(naiveWrap(dejavu, latin, 11, width));
    }
  });
});

describe('size and performance sanity', () => {
  it('a 60 KB mixed-script string sanitises and wraps in reasonable time', async () => {
    const doc = await PDFDocument.create();
    const para = 'Швидка бура лисиця перестрибує через ледачого собаку, the quick brown fox 漢字 😀 → ≥ 42. ';
    const text = para.repeat(600); // ~60k chars
    const t0 = Date.now();
    const { font, texts, missing } = await prepareText(doc, text);
    const sanitiseMs = Date.now() - t0;
    expect(missing).toEqual(['漢', '字']);
    const t1 = Date.now();
    const lines = wrapText(font, texts[0], 11, 495);
    const wrapMs = Date.now() - t1;
    expect(lines.length).toBeGreaterThan(100);
    for (const line of lines) expect(font.widthOfTextAtSize(line, 11)).toBeLessThanOrEqual(495);
    expect(lines.join(' ')).toBe(texts[0].trim());
    expect(sanitiseMs).toBeLessThan(3000);
    // Whole-line re-measuring took ~3 s here with DejaVu; the additive fast path must stay well under.
    expect(wrapMs).toBeLessThan(1500);
  });

  it('a 20 KB word with no spaces (base64 blob) hard-breaks without quadratic blow-up', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const blob = 'QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo'.repeat(600);
    const t0 = Date.now();
    const lines = wrapText(font, blob, 10, 400);
    expect(Date.now() - t0).toBeLessThan(3000);
    expect(lines.join('')).toBe(blob);
    for (const line of lines) expect(font.widthOfTextAtSize(line, 10)).toBeLessThanOrEqual(400);
  });

  it('canEncodeWinAnsi / normalizeText handle a 1 MB string', () => {
    const big = 'The quick brown fox – “quoted” € '.repeat(32_000);
    const t0 = Date.now();
    expect(canEncodeWinAnsi(big)).toBe(true);
    expect(normalizeText(big).length).toBe(big.length);
    expect(Date.now() - t0).toBeLessThan(2000);
  });
});
