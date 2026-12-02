/**
 * foundation — unit tests for app/lib/pdf/unicodeText.ts (the shared Unicode text helper).
 *
 * The browser fetches /fonts/DejaVuSans*.ttf; here an fs-based loader reading public/fonts is
 * injected (scripts/copy-static-assets.js puts the files there, run on demand if missing).
 * pdf.js text extraction (pageTexts) proves that what pdf-lib wrote with the embedded font is
 * real, extractable text — including with pdf-lib's font subsetting switched on.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { PDFDocument, PDFDict, PDFName, PDFRawStream, StandardFonts, decodePDFRawStream } from 'pdf-lib';
import { Encodings } from '@pdf-lib/standard-fonts';
import fontkit from '@pdf-lib/fontkit';

import {
  canEncodeWinAnsi,
  isWinAnsiCodePoint,
  normalizeText,
  splitClusters,
  fontCharacterSet,
  sanitizeForFont,
  loadUnicodeFontBytes,
  setUnicodeFontLoader,
  clearUnicodeFontCache,
  unicodeFontUrl,
  embedFontForText,
  prepareText,
  wrapText,
  UnsupportedCharactersError,
  UnicodeFontLoadError,
  UNICODE_FONT_FILES,
  UNICODE_FONT_SUBSET,
  unicodeVariantFor,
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

afterEach(() => {
  vi.unstubAllGlobals();
});

const CYRILLIC = 'Привіт, світ! Ярослав Щука';
const POLISH = 'Zażółć gęślą jaźń';
const GREEK = 'Ελληνικά κείμενο';
const SYMBOLS = '→ ≥ ‑ ≠ − ∞ ✓';

/** The FontFile2 program(s) of every embedded TrueType font in the saved PDF. */
async function embeddedFontPrograms(bytes: Uint8Array): Promise<Uint8Array[]> {
  const doc = await PDFDocument.load(bytes);
  const out: Uint8Array[] = [];
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFDict) || obj.get(PDFName.of('Type')) !== PDFName.of('FontDescriptor')) continue;
    for (const key of ['FontFile', 'FontFile2', 'FontFile3']) {
      const ref = obj.get(PDFName.of(key));
      if (!ref) continue;
      const stream = doc.context.lookup(ref);
      if (stream instanceof PDFRawStream) out.push(decodePDFRawStream(stream).decode());
    }
  }
  return out;
}

async function drawAndSave(texts: string[], opts: Parameters<typeof prepareText>[2] = {}) {
  const doc = await PDFDocument.create();
  const prepared = await prepareText(doc, texts, opts);
  const page = doc.addPage([595, 842]);
  prepared.texts.forEach((t, i) => page.drawText(t, { x: 40, y: 780 - i * 30, size: 14, font: prepared.font }));
  const bytes = await doc.save();
  return { ...prepared, bytes, doc };
}

/* ------------------------------------------------------------------------------------------ */

describe('canEncodeWinAnsi', () => {
  it('matches pdf-lib WinAnsi table exactly (including the 0x80-0x9F extras)', () => {
    const theirs = new Set(Encodings.WinAnsi.supportedCodePoints);
    for (let cp = 0; cp <= 0x3000; cp++) {
      expect(isWinAnsiCodePoint(cp), `U+${cp.toString(16)}`).toBe(theirs.has(cp));
    }
    expect(theirs.size).toBe(218);
    expect(isWinAnsiCodePoint(0x20ac)).toBe(true); // €
    expect(isWinAnsiCodePoint(0x2122)).toBe(true); // ™
    expect(isWinAnsiCodePoint(0x7f)).toBe(false);
    expect(isWinAnsiCodePoint(0x80)).toBe(false);
  });

  it('accepts ASCII, Latin-1 and the WinAnsi extras', () => {
    expect(canEncodeWinAnsi('Hello, world! 123')).toBe(true);
    expect(canEncodeWinAnsi('naïve café Zürich – “quotes” € ™ …')).toBe(true);
    expect(canEncodeWinAnsi('')).toBe(true);
    expect(canEncodeWinAnsi('line one\nline two\r\n')).toBe(true);
  });

  it('rejects Cyrillic, Polish, Greek, arrows, non-breaking hyphen, tabs and CJK', () => {
    for (const s of [CYRILLIC, POLISH, GREEK, '→', '≥', '‑', 'a\tb', '漢字', '🚀', 'ł', 'ş']) {
      expect(canEncodeWinAnsi(s), JSON.stringify(s)).toBe(false);
    }
  });
});

describe('normalizeText', () => {
  it('normalises whitespace and invisible characters without changing the words', () => {
    expect(normalizeText('a\tb')).toBe('a    b');
    expect(normalizeText('a b c d')).toBe('a b c d');
    expect(normalizeText('non‑breaking‐hyphen')).toBe('non-breaking-hyphen');
    expect(normalizeText('zero​width­soft﻿bom⁠wj')).toBe('zerowidthsoftbomwj');
    expect(normalizeText('ctl\u0001\u0007\u001b\u007f\u0080\u009fchars')).toBe('ctlchars');
    expect(normalizeText('l1\r\nl2\rl3 l4\u0085l5\fl6\u000bl7')).toBe('l1\nl2\nl3\nl4\nl5\nl6\nl7');
    expect(normalizeText('é')).toBe('é');
    expect(normalizeText('bidi‪‬‎‏')).toBe('bidi');
    expect(normalizeText('flag\u{e0067}\u{e007f}')).toBe('flag');
    expect(normalizeText('vs️\u{e0100}')).toBe('vs');
  });

  it('keeps ZWJ so emoji sequences stay one unit', () => {
    expect(normalizeText('\u{1f468}‍\u{1f469}')).toBe('\u{1f468}‍\u{1f469}');
  });
});

describe('splitClusters', () => {
  it('keeps combining marks, skin tones and ZWJ sequences with their base', () => {
    const clusters = splitClusters('q́x\u{1f44d}\u{1f3fd}\u{1f468}‍\u{1f469}‍\u{1f467}1⃣\ud83d');
    expect(clusters.map((c) => c.join(''))).toEqual([
      'q́',
      'x',
      '\u{1f44d}\u{1f3fd}',
      '\u{1f468}‍\u{1f469}‍\u{1f467}',
      '1⃣',
      '\ud83d',
    ]);
  });
});

/* ------------------------------------------------------------------------------------------ */

describe('loadUnicodeFontBytes', () => {
  it('caches per variant and returns TrueType bytes', async () => {
    clearUnicodeFontCache();
    fsLoader.mockClear();
    const a = await loadUnicodeFontBytes('regular');
    const b = await loadUnicodeFontBytes('regular');
    const bold = await loadUnicodeFontBytes('bold');
    expect(a).toBe(b);
    expect(fsLoader).toHaveBeenCalledTimes(2);
    expect(a.length).toBeGreaterThan(100_000);
    expect(Array.from(a.subarray(0, 4))).toEqual([0, 1, 0, 0]);
    expect(bold).not.toBe(a);
  });

  it('does not cache a failed load and surfaces the loader error', async () => {
    let calls = 0;
    setUnicodeFontLoader(async () => {
      calls += 1;
      if (calls === 1) throw new Error('network down');
      return new Uint8Array([0, 1, 0, 0, 9, 9, 9, 9, 9, 9, 9, 9]);
    });
    await expect(loadUnicodeFontBytes('italic')).rejects.toThrow('network down');
    await expect(loadUnicodeFontBytes('italic')).resolves.toHaveLength(12);
    expect(calls).toBe(2);
    setUnicodeFontLoader(fsLoader);
  });

  it('maps variants to the /fonts URLs', () => {
    expect(unicodeFontUrl('regular')).toBe('/fonts/DejaVuSans.ttf');
    expect(unicodeFontUrl('bold')).toBe('/fonts/DejaVuSans-Bold.ttf');
    expect(unicodeFontUrl('italic')).toBe('/fonts/DejaVuSans-Oblique.ttf');
    expect(unicodeFontUrl('boldItalic')).toBe('/fonts/DejaVuSans-BoldOblique.ttf');
    expect(unicodeVariantFor({ bold: true, italic: true })).toBe('boldItalic');
    expect(unicodeVariantFor({ italic: true })).toBe('italic');
    expect(unicodeVariantFor({})).toBe('regular');
  });

  it('default loader gives a clear UnicodeFontLoadError when fetch fails, 404s or returns HTML', async () => {
    setUnicodeFontLoader(null);
    try {
      vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
      await expect(loadUnicodeFontBytes('regular')).rejects.toMatchObject({
        name: 'UnicodeFontLoadError',
        code: 'UNICODE_FONT_UNAVAILABLE',
        message: expect.stringContaining('/fonts/DejaVuSans.ttf'),
      });

      vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 404 })));
      await expect(loadUnicodeFontBytes('regular')).rejects.toThrow(/HTTP 404/);

      vi.stubGlobal('fetch', vi.fn(async () => new Response('<!doctype html><html></html>', { status: 200 })));
      await expect(loadUnicodeFontBytes('regular')).rejects.toThrow(/not a TrueType font/);
      await expect(loadUnicodeFontBytes('regular')).rejects.toBeInstanceOf(UnicodeFontLoadError);

      const fetchMock = vi.fn(async (url: string) => new Response(fs.readFileSync(path.join(FONT_DIR, path.basename(url)))));
      vi.stubGlobal('fetch', fetchMock);
      const bytes = await loadUnicodeFontBytes('bold');
      await loadUnicodeFontBytes('bold');
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledWith('/fonts/DejaVuSans-Bold.ttf');
      expect(bytes.length).toBeGreaterThan(100_000);
    } finally {
      setUnicodeFontLoader(fsLoader);
    }
  });
});

/* ------------------------------------------------------------------------------------------ */

describe('embedFontForText', () => {
  it('keeps the standard Helvetica family for WinAnsi text (no font program, tiny file)', async () => {
    const doc = await PDFDocument.create();
    const regular = await embedFontForText(doc, 'Hello naïve café – “quotes” €');
    const bold = await embedFontForText(doc, ['Hello', 'World'], { bold: true });
    const italic = await embedFontForText(doc, 'Hello', { italic: true });
    const boldItalic = await embedFontForText(doc, 'Hello', { bold: true, italic: true });
    expect(regular).toMatchObject({ unicode: false });
    expect(regular.font.name).toBe('Helvetica');
    expect(bold.font.name).toBe('Helvetica-Bold');
    expect(italic.font.name).toBe('Helvetica-Oblique');
    expect(boldItalic.font.name).toBe('Helvetica-BoldOblique');
    // Same font object is reused within a document.
    expect((await embedFontForText(doc, 'again')).font).toBe(regular.font);

    const page = doc.addPage([595, 842]);
    page.drawText('Hello naïve café', { x: 40, y: 700, size: 14, font: regular.font });
    const bytes = await doc.save();
    expect(bytes.length).toBeLessThan(6_000);
    expect(await embeddedFontPrograms(bytes)).toHaveLength(0);
    expect(await pageTexts(bytes)).toEqual(['Hello naïve café']);
  });

  it('honours an explicit standard font and tabs do not force DejaVu', async () => {
    const doc = await PDFDocument.create();
    const times = await embedFontForText(doc, 'a\tb', { standard: StandardFonts.TimesRomanBold });
    expect(times.unicode).toBe(false);
    expect(times.font.name).toBe('Times-Bold');
    const courier = await embedFontForText(doc, 'x', { standard: StandardFonts.Courier, bold: true });
    expect(courier.font.name).toBe('Courier');
  });

  it('embeds DejaVu once per variant, registers fontkit once, and the text extracts with pdf.js', async () => {
    const doc = await PDFDocument.create();
    const spy = vi.spyOn(doc, 'registerFontkit');
    const regular = await embedFontForText(doc, ['Latin', CYRILLIC]);
    const again = await embedFontForText(doc, GREEK);
    const bold = await embedFontForText(doc, POLISH, { bold: true });
    const [regular2, bold2] = await Promise.all([
      embedFontForText(doc, SYMBOLS),
      embedFontForText(doc, SYMBOLS, { bold: true }),
    ]);
    expect(regular.unicode).toBe(true);
    expect(regular.font.name).toBe('DejaVuSans');
    expect(bold.font.name).toBe('DejaVuSans-Bold');
    expect(again.font).toBe(regular.font);
    expect(regular2.font).toBe(regular.font);
    expect(bold2.font).toBe(bold.font);
    expect(spy).toHaveBeenCalledTimes(1);

    const page = doc.addPage([595, 842]);
    page.drawText(CYRILLIC, { x: 40, y: 780, size: 14, font: regular.font });
    page.drawText(POLISH, { x: 40, y: 750, size: 14, font: bold.font });
    page.drawText(GREEK, { x: 40, y: 720, size: 14, font: regular.font });
    page.drawText(SYMBOLS, { x: 40, y: 690, size: 14, font: regular.font });
    const bytes = await doc.save();

    const [text] = await pageTexts(bytes);
    expect(text).toBe(`${CYRILLIC} ${POLISH} ${GREEK} ${SYMBOLS}`);

    // Subsetting: two small font programs (regular + bold), each parseable by fontkit with
    // real outlines for every glyph except the space, instead of 2 x ~400 KB.
    expect(UNICODE_FONT_SUBSET).toBe(true);
    const programs = await embeddedFontPrograms(bytes);
    expect(programs).toHaveLength(2);
    for (const program of programs) {
      expect(program.length).toBeLessThan(40_000);
      const font = fontkit.create(Buffer.from(program));
      let outlined = 0;
      for (let gid = 0; gid < font.numGlyphs; gid++) {
        // `commands` exists at runtime but is missing from fontkit's Path typing.
        const path = font.getGlyph(gid).path as unknown as { commands: unknown[] };
        if (path.commands.length > 0) outlined += 1;
      }
      expect(font.numGlyphs).toBeGreaterThan(20);
      expect(outlined).toBeGreaterThanOrEqual(font.numGlyphs - 1);
    }
    expect(bytes.length).toBeLessThan(80_000);
  });

  it('switches the whole batch to DejaVu when a single string needs it (mixed documents)', async () => {
    const doc = await PDFDocument.create();
    const { font, unicode } = await embedFontForText(doc, ['Title', 'Body text', 'Підпис']);
    expect(unicode).toBe(true);
    expect(font.widthOfTextAtSize('Title', 12)).toBeGreaterThan(0);
    expect(font.widthOfTextAtSize('Підпис', 12)).toBeGreaterThan(0);
  });

  it('propagates a font load failure without poisoning the per-document cache', async () => {
    setUnicodeFontLoader(async () => { throw new Error('offline'); });
    const doc = await PDFDocument.create();
    await expect(embedFontForText(doc, CYRILLIC)).rejects.toThrow('offline');
    setUnicodeFontLoader(fsLoader);
    const { unicode } = await embedFontForText(doc, CYRILLIC);
    expect(unicode).toBe(true);
  });
});

/* ------------------------------------------------------------------------------------------ */

describe('sanitizeForFont', () => {
  it('replaces non-WinAnsi characters for a standard font and reports them once each', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const r = sanitizeForFont(font, 'Привет ok ≥ Привет');
    expect(r.text).toBe('?????? ok ? ??????');
    expect(r.missing).toEqual(['П', 'р', 'и', 'в', 'е', 'т', '≥']);
    expect(() => font.widthOfTextAtSize(r.text, 12)).not.toThrow();
    expect(() => font.encodeText(r.text)).not.toThrow();
  });

  it('with DejaVu keeps Cyrillic/Greek/symbols and replaces CJK + emoji', async () => {
    const doc = await PDFDocument.create();
    const { font } = await embedFontForText(doc, CYRILLIC);
    const r = sanitizeForFont(font, `${CYRILLIC} 漢字 🚀 ${SYMBOLS}`);
    // U+2011 (non-breaking hyphen) is normalised to a plain hyphen.
    expect(r.text).toBe(`${CYRILLIC} ?? ? ${SYMBOLS.replace('\u2011', '-')}`);
    expect(r.missing).toEqual(['漢', '字', '🚀']);
    expect(fontCharacterSet(font).has('→'.codePointAt(0)!)).toBe(true);
    expect(fontCharacterSet(font).has('漢'.codePointAt(0)!)).toBe(false);
  });

  it('treats an emoji ZWJ sequence as one replacement, drops keycap / skin-tone extenders it lacks', async () => {
    const doc = await PDFDocument.create();
    const { font } = await embedFontForText(doc, 'ł'); // non-WinAnsi => DejaVu
    const family = '\u{1f468}‍\u{1f469}‍\u{1f467}';
    expect(sanitizeForFont(font, `a ${family} b`)).toEqual({ text: 'a ? b', missing: ['\u{1f468}', '\u{1f469}', '\u{1f467}'] });
    expect(sanitizeForFont(font, '1️⃣')).toEqual({ text: '1', missing: ['⃣'] });
    // DejaVu does have U+1F600; a skin tone after it is dropped and reported, the base stays.
    expect(fontCharacterSet(font).has(0x1f600)).toBe(true);
    expect(sanitizeForFont(font, '\u{1f600}\u{1f3fd}')).toEqual({ text: '\u{1f600}', missing: ['\u{1f3fd}'] });
  });

  it('composes NFD input and drops combining marks the font lacks instead of inserting "?"', async () => {
    const doc = await PDFDocument.create();
    const helvetica = await doc.embedFont(StandardFonts.Helvetica);
    expect(sanitizeForFont(helvetica, 'café')).toEqual({ text: 'café', missing: [] });
    expect(sanitizeForFont(helvetica, 'q́')).toEqual({ text: 'q', missing: ['́'] });
    const { font: dejavu } = await embedFontForText(doc, 'ł');
    expect(sanitizeForFont(dejavu, 'q́')).toEqual({ text: 'q́', missing: [] });
  });

  it('normalises whitespace/controls, handles lone surrogates and custom replacements', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    expect(sanitizeForFont(font, 'a\tb c‑d​e\u0007f\r\ng')).toEqual({
      text: 'a    b c-def\ng',
      missing: [],
    });
    expect(sanitizeForFont(font, 'x\ud83dy')).toEqual({ text: 'x?y', missing: ['\ud83d'] });
    expect(sanitizeForFont(font, 'Привет', { replacement: '' })).toEqual({ text: '', missing: ['П', 'р', 'и', 'в', 'е', 'т'] });
    expect(sanitizeForFont(font, 'a漢b', { replacement: '[?]' }).text).toBe('a[?]b');
    expect(sanitizeForFont(font, '')).toEqual({ text: '', missing: [] });
  });

  it('result never throws in widthOfTextAtSize / drawText for either font kind', async () => {
    const nasty = 'Zażółć 漢字 🚀 \ud83d \u0000\u001f\t‍️ ‑ → 👨‍👩‍👧 é ‮!';
    const doc = await PDFDocument.create();
    const helvetica = await doc.embedFont(StandardFonts.Helvetica);
    const { font: dejavu } = await embedFontForText(doc, nasty);
    for (const font of [helvetica, dejavu]) {
      const { text } = sanitizeForFont(font, nasty);
      expect(() => font.widthOfTextAtSize(text, 12)).not.toThrow();
      expect(() => doc.addPage().drawText(text, { x: 10, y: 10, size: 12, font })).not.toThrow();
    }
    await expect(doc.save()).resolves.toBeInstanceOf(Uint8Array);
  });
});

/* ------------------------------------------------------------------------------------------ */

describe('prepareText + UnsupportedCharactersError', () => {
  it('returns sanitised strings in order with a deduplicated missing list', async () => {
    const { texts, missing, unicode, bytes } = await drawAndSave(['Hello', 'Привіт 漢', '漢 🚀 漢']);
    expect(unicode).toBe(true);
    expect(texts).toEqual(['Hello', 'Привіт ?', '? ? ?']);
    expect(missing).toEqual(['漢', '🚀']);
    expect(await pageTexts(bytes)).toEqual(['Hello Привіт ? ? ? ?']);
  });

  it('pure ASCII stays on Helvetica', async () => {
    const { unicode, font, missing, bytes } = await drawAndSave(['Invoice #42', 'Total: 10.00 EUR']);
    expect(unicode).toBe(false);
    expect(font.name).toBe('Helvetica');
    expect(missing).toEqual([]);
    expect(await embeddedFontPrograms(bytes)).toHaveLength(0);
  });

  it('UnsupportedCharactersError carries code, characters, i18n key and a friendly message', () => {
    const err = new UnsupportedCharactersError(['漢', '🚀']);
    expect(err).toBeInstanceOf(Error);
    expect(err).toBeInstanceOf(UnsupportedCharactersError);
    expect(err.name).toBe('UnsupportedCharactersError');
    expect(err.code).toBe('UNSUPPORTED_CHARACTERS');
    expect(err.messageKey).toBe('errors.unsupportedCharacters');
    expect(err.characters).toEqual(['漢', '🚀']);
    expect(err.message).toContain('漢 🚀');
    expect(err.message).toMatch(/Latin, Cyrillic and Greek/);
    expect(new UnsupportedCharactersError(['x'], 'custom').message).toBe('custom');
    const many = new UnsupportedCharactersError(Array.from({ length: 13 }, (_, i) => String.fromCodePoint(0x4e00 + i)));
    expect(many.message).toContain('+3 more');
  });
});

/* ------------------------------------------------------------------------------------------ */

describe('widths', () => {
  it('are sane for both fonts', async () => {
    const doc = await PDFDocument.create();
    const helvetica = await doc.embedFont(StandardFonts.Helvetica);
    const { font: dejavu } = await embedFontForText(doc, CYRILLIC);
    const h = helvetica.widthOfTextAtSize('Hello', 12);
    const d = dejavu.widthOfTextAtSize('Hello', 12);
    expect(h).toBeCloseTo(27.34, 1);
    expect(d).toBeGreaterThan(h); // DejaVu is a wider face
    expect(d).toBeLessThan(h * 1.4);
    const cyr = dejavu.widthOfTextAtSize('Привіт', 12);
    expect(cyr).toBeGreaterThan(30);
    expect(cyr).toBeLessThan(70);
    expect(dejavu.widthOfTextAtSize('', 12)).toBe(0);
    expect(dejavu.widthOfTextAtSize('→', 12)).toBeGreaterThan(5);
  });
});

/* ------------------------------------------------------------------------------------------ */

describe('wrapText', () => {
  it('handles empty text and preserves explicit newlines (including blank lines)', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    expect(wrapText(font, '', 12, 200)).toEqual(['']);
    expect(wrapText(font, 'a\n\nb\r\nc\n', 12, 200)).toEqual(['a', '', 'b', 'c', '']);
    expect(wrapText(font, '   ', 12, 200)).toEqual(['']);
  });

  it('wraps greedily on spaces so no line exceeds maxWidth', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const text = 'The quick brown fox jumps over the lazy dog and keeps running through the forest';
    const lines = wrapText(font, text, 12, 150);
    expect(lines.length).toBeGreaterThan(2);
    for (const line of lines) expect(font.widthOfTextAtSize(line, 12)).toBeLessThanOrEqual(150);
    expect(lines.join(' ')).toBe(text);
    // Greedy: adding the next word to any line would overflow.
    for (let i = 0; i < lines.length - 1; i++) {
      const nextWord = lines[i + 1].split(' ')[0];
      expect(font.widthOfTextAtSize(`${lines[i]} ${nextWord}`, 12)).toBeGreaterThan(150);
    }
  });

  it('hard-breaks words longer than the line (URLs) without losing characters', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const url = 'https://example.com/a/very/long/path/that/does/not/contain/any/spaces/at/all/index.html';
    const lines = wrapText(font, `see ${url} now`, 12, 120);
    for (const line of lines) expect(font.widthOfTextAtSize(line, 12)).toBeLessThanOrEqual(120);
    expect(lines[0]).toBe('see');
    expect(lines[lines.length - 1].endsWith('now')).toBe(true);
    expect(lines.join('').replace(/^see/, '').replace(/ ?now$/, '')).toBe(url);
  });

  it('never loops on a maxWidth smaller than one glyph and keeps clusters intact', async () => {
    const doc = await PDFDocument.create();
    const { font } = await embedFontForText(doc, 'ł'); // non-WinAnsi => DejaVu
    const tiny = wrapText(font, 'abc', 12, 1);
    expect(tiny).toEqual(['a', 'b', 'c']);
    const word = 'é'.repeat(30);
    const lines = wrapText(font, word, 12, 40);
    expect(lines.length).toBeGreaterThan(3);
    for (const line of lines) {
      expect(line.startsWith('́')).toBe(false);
      expect(line.endsWith('e')).toBe(false);
    }
    expect(lines.join('')).toBe(word);
    const emoji = wrapText(font, '\u{1f600}\u{1f600}\u{1f600}', 12, 1);
    expect(emoji).toEqual(['\u{1f600}', '\u{1f600}', '\u{1f600}']);
  });

  it('disables wrapping for a non-positive maxWidth or size', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    expect(wrapText(font, 'a b c\nd', 12, 0)).toEqual(['a b c', 'd']);
    expect(wrapText(font, 'a b c', 12, NaN)).toEqual(['a b c']);
    expect(wrapText(font, 'a b c', 0, 100)).toEqual(['a b c']);
  });

  it('wraps Cyrillic text with DejaVu and the lines extract with pdf.js', async () => {
    const doc = await PDFDocument.create();
    const text = 'Швидка бура лисиця перестрибує через ледачого собаку і біжить далі лісом';
    const { font, texts } = await prepareText(doc, text);
    const lines = wrapText(font, texts[0], 12, 160);
    expect(lines.length).toBeGreaterThan(2);
    for (const line of lines) expect(font.widthOfTextAtSize(line, 12)).toBeLessThanOrEqual(160);
    const page = doc.addPage([595, 842]);
    lines.forEach((line, i) => page.drawText(line, { x: 40, y: 780 - i * 16, size: 12, font }));
    const [extracted] = await pageTexts(await doc.save());
    expect(extracted).toBe(text);
  });
});
