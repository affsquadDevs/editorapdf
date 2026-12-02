/**
 * Unicode-safe text drawing for pdf-lib.
 *
 * pdf-lib's 14 standard fonts only know WinAnsi, so drawing Cyrillic, Polish, Greek, arrows
 * or "≥" throws "WinAnsi cannot encode ...". This module keeps the standard font whenever the
 * text allows it (tiny files, unchanged look) and otherwise embeds DejaVu Sans from
 * /public/fonts through fontkit. `sanitizeForFont` then replaces whatever the chosen font still
 * cannot draw (CJK, most emoji, ...) so `drawText` / `widthOfTextAtSize` never throw.
 *
 * Typical use:
 *   const { font, texts, missing } = await prepareText(doc, [title, body], { bold: true });
 *   // texts[i] is safe to draw with `font`; `missing` lists replaced characters (warn or throw).
 *
 * In the browser the font is fetched from /fonts/DejaVuSans*.ttf (copied there by
 * scripts/copy-static-assets.js). Node tests inject an fs-based loader via setUnicodeFontLoader.
 *
 * pdf-lib 1.17 hazard (pinned in tests/unit/foundation-unicode-text.review.test.ts): with the
 * subsetted DejaVu font, drawing text that needs NEW glyphs after `doc.save()` makes the next
 * `save()` throw inside pdf-lib. Draw everything, then save once per document (or reload the
 * saved bytes into a fresh PDFDocument before drawing more).
 */
import { PDFDocument, PDFFont, StandardFonts } from 'pdf-lib';

export type UnicodeFontVariant = 'regular' | 'bold' | 'italic' | 'boldItalic';

export const UNICODE_FONT_DIR = '/fonts';

export const UNICODE_FONT_FILES: Record<UnicodeFontVariant, string> = {
  regular: 'DejaVuSans.ttf',
  bold: 'DejaVuSans-Bold.ttf',
  italic: 'DejaVuSans-Oblique.ttf',
  boldItalic: 'DejaVuSans-BoldOblique.ttf',
};

/**
 * Subsetting is on: tests/unit/foundation-unicode-text.test.ts proves that pdf.js extracts
 * Latin, Cyrillic, Greek and symbols from the subsetted output and that the embedded font
 * program parses with real outlines (~10 KB instead of ~400 KB per variant).
 */
export const UNICODE_FONT_SUBSET = true;

/* ------------------------------------------------------------------------------------------ */
/* WinAnsi                                                                                     */
/* ------------------------------------------------------------------------------------------ */

// The 27 code points WinAnsi maps into 0x80-0x9F (Euro, curly quotes, dashes, OE, S caron ...).
// Together with 0x20-0x7E and 0xA0-0xFF this is exactly pdf-lib's Encodings.WinAnsi table
// (asserted against @pdf-lib/standard-fonts in the unit tests).
const WIN_ANSI_EXTRA = new Set<number>([
  0x0152, 0x0153, 0x0160, 0x0161, 0x0178, 0x017d, 0x017e, 0x0192, 0x02c6, 0x02dc,
  0x2013, 0x2014, 0x2018, 0x2019, 0x201a, 0x201c, 0x201d, 0x201e, 0x2020, 0x2021,
  0x2022, 0x2026, 0x2030, 0x2039, 0x203a, 0x20ac, 0x2122,
]);

export function isWinAnsiCodePoint(codePoint: number): boolean {
  return (
    (codePoint >= 0x20 && codePoint <= 0x7e) ||
    (codePoint >= 0xa0 && codePoint <= 0xff) ||
    WIN_ANSI_EXTRA.has(codePoint)
  );
}

const LINE_BREAK_RE = /[\n\r\u000B\f]/;

/**
 * True when pdf-lib's standard fonts can draw every character of `text`. Line breaks
 * (\n \r \v \f) are accepted because `drawText` splits on them before encoding; everything
 * else (tabs included) must be in WinAnsi - run `normalizeText` first for user input.
 */
export function canEncodeWinAnsi(text: string): boolean {
  for (const ch of Array.from(text)) {
    const cp = ch.codePointAt(0) as number;
    if (!isWinAnsiCodePoint(cp) && !LINE_BREAK_RE.test(ch)) return false;
  }
  return true;
}

/* ------------------------------------------------------------------------------------------ */
/* Text normalisation                                                                          */
/* ------------------------------------------------------------------------------------------ */

// Zero-width / invisible formatting characters that must never reach the font (DejaVu maps
// U+200D to a visible space glyph, Helvetica cannot encode any of them).
// Tag characters U+E0020-E007F and variation selectors U+E0100-E01EF are written as surrogate
// pairs because the tsconfig target does not allow the `u` regex flag.
const INVISIBLE_RE = /[\u00ad\u061c\u180e\u200b\u200c\u200e\u200f\u202a-\u202e\u2060-\u2064\u206a-\u206f\ufe00-\ufe0f\ufeff]|\uDB40[\uDC20-\uDC7F]|\uDB40[\uDD00-\uDDEF]/g;
// C0/C1 controls except the whitespace handled above (\t and the line breaks).
const CONTROL_RE = /[\u0000-\u0008\u000e-\u001f\u007f-\u0084\u0086-\u009f]/g;
const UNICODE_SPACE_RE = /[\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]/g;
const LINE_SEPARATOR_RE = /\r\n|[\r\u000B\f\u0085\u2028\u2029]/g;

/**
 * Makes text drawable without changing what it says: NFC composition, line separators to \n,
 * tabs to four spaces (what pdf-lib's drawText does), non-breaking / em / thin spaces to a
 * plain space, U+2010/U+2011 hyphens to "-", and control / zero-width / bidi / variation
 * selector characters removed. Emoji joiners (ZWJ) are kept so `sanitizeForFont` can treat a
 * joined sequence as one unit; it drops them afterwards.
 */
export function normalizeText(text: string): string {
  return text
    .normalize('NFC')
    .replace(LINE_SEPARATOR_RE, '\n')
    .replace(/\t/g, '    ')
    .replace(UNICODE_SPACE_RE, ' ')
    .replace(/[\u2010\u2011]/g, '-')
    .replace(INVISIBLE_RE, '')
    .replace(CONTROL_RE, '');
}

/* ------------------------------------------------------------------------------------------ */
/* Grapheme-ish clustering                                                                     */
/* ------------------------------------------------------------------------------------------ */

// Built at runtime: a `\p{..}` literal needs the `u` flag the tsconfig target rejects.
const MARK_RE = new RegExp('\\p{M}', 'u');
const ZWJ = 0x200d;

function isExtender(cp: number): boolean {
  return (
    (cp >= 0xfe00 && cp <= 0xfe0f) || // variation selectors
    (cp >= 0x1f3fb && cp <= 0x1f3ff) || // emoji skin tones
    (cp >= 0xe0020 && cp <= 0xe007f) || // emoji tags (flags)
    (cp >= 0xe0100 && cp <= 0xe01ef) ||
    cp === 0x20e3 || // combining keycap
    MARK_RE.test(String.fromCodePoint(cp))
  );
}

function isRegionalIndicator(cp: number): boolean {
  return cp >= 0x1f1e6 && cp <= 0x1f1ff;
}

/**
 * Splits text into units that must stay together: a base code point plus its combining marks,
 * variation selectors, emoji modifiers and ZWJ-joined continuations, and regional-indicator
 * pairs (flags). Lone surrogates come out as their own cluster so they can be replaced instead
 * of crashing the encoder. A ZWJ never joins across a line break.
 */
export function splitClusters(text: string): string[][] {
  const cps: string[] = Array.from(text);
  const out: string[][] = [];
  let i = 0;
  while (i < cps.length) {
    const first = cps[i].codePointAt(0) as number;
    const cluster = [cps[i++]];
    if (isRegionalIndicator(first) && i < cps.length && isRegionalIndicator(cps[i].codePointAt(0) as number)) {
      cluster.push(cps[i++]);
    }
    for (;;) {
      if (i < cps.length && isExtender(cps[i].codePointAt(0) as number)) {
        cluster.push(cps[i++]);
        continue;
      }
      if (i + 1 < cps.length && cps[i].codePointAt(0) === ZWJ && cps[i + 1] !== '\n') {
        cluster.push(cps[i++], cps[i++]);
        continue;
      }
      break;
    }
    out.push(cluster);
  }
  return out;
}

/* ------------------------------------------------------------------------------------------ */
/* Font character sets                                                                         */
/* ------------------------------------------------------------------------------------------ */

const charSetCache = new WeakMap<PDFFont, Set<number>>();

/** Code points the font has a glyph for (WinAnsi for standard fonts, the cmap for embedded ones). */
export function fontCharacterSet(font: PDFFont): ReadonlySet<number> {
  let set = charSetCache.get(font);
  if (!set) {
    set = new Set(font.getCharacterSet());
    charSetCache.set(font, set);
  }
  return set;
}

export interface SanitizeOptions {
  /**
   * Drawn in place of each unit the font cannot render (default "?"; "" drops them). If the
   * font cannot draw the replacement itself, "?" is used.
   */
  replacement?: string;
  /**
   * Fold line breaks into spaces. Use for text that is measured as a whole with
   * `font.widthOfTextAtSize` (signature, watermark, stamp, label): `drawText` splits on "\n"
   * but `widthOfTextAtSize` does not and throws for the standard fonts.
   */
  singleLine?: boolean;
}

export interface SanitizedText {
  text: string;
  /** Characters that were replaced or dropped, one entry per distinct character, in order. */
  missing: string[];
}

function isLoneSurrogate(cp: number): boolean {
  return cp >= 0xd800 && cp <= 0xdfff;
}

/**
 * Returns text that `font.encodeText` / `drawText` accept: normalises whitespace and invisible
 * characters (see `normalizeText`), keeps "\n" (or folds it with `singleLine`), and replaces
 * every cluster whose base character the font lacks with `replacement`. A cluster the font
 * lacks is first tried in its compatibility form (NFKC: "ﬁ" -> "fi", fullwidth "Ａ" -> "A") and
 * only replaced when that is not drawable either. Combining marks the font lacks are dropped
 * from an otherwise drawable base (reported in `missing`) rather than turned into a visible
 * replacement. An emoji ZWJ sequence or a flag becomes a single replacement.
 *
 * `widthOfTextAtSize` does not split lines: measure per line (see `wrapText`) or pass
 * `singleLine: true`.
 */
export function sanitizeForFont(font: PDFFont, text: string, opts: SanitizeOptions = {}): SanitizedText {
  const set = fontCharacterSet(font);
  const missing: string[] = [];
  const seen = new Set<string>();
  const report = (ch: string) => {
    if (!seen.has(ch)) {
      seen.add(ch);
      missing.push(ch);
    }
  };
  const drawable = (ch: string) => {
    const cp = ch.codePointAt(0) as number;
    return !isLoneSurrogate(cp) && set.has(cp);
  };
  const allDrawable = (s: string) => s.length > 0 && Array.from(s).every(drawable);

  const wanted = normalizeText(opts.replacement ?? '?').replace(/\n/g, ' ');
  const replacement = allDrawable(wanted) || wanted === '' ? wanted : '?';

  let out = '';
  for (const cluster of splitClusters(normalizeText(text))) {
    const base = cluster[0];
    if (base === '\n') {
      out += opts.singleLine ? ' ' : '\n';
      continue;
    }
    const parts = cluster.filter((ch) => ch.codePointAt(0) !== ZWJ);
    if (parts.length === 0) continue;
    if (!drawable(parts[0])) {
      const compat = normalizeText(parts.join('').normalize('NFKC'));
      if (compat !== parts.join('') && allDrawable(compat) && !compat.includes('\n')) {
        out += compat;
        continue;
      }
      parts.forEach(report);
      out += replacement;
      continue;
    }
    for (const ch of parts) {
      if (drawable(ch)) out += ch;
      else report(ch);
    }
  }
  return { text: out, missing };
}

/* ------------------------------------------------------------------------------------------ */
/* Font loading                                                                                */
/* ------------------------------------------------------------------------------------------ */

export type UnicodeFontLoader = (variant: UnicodeFontVariant) => Promise<Uint8Array>;

export class UnicodeFontLoadError extends Error {
  readonly code = 'UNICODE_FONT_UNAVAILABLE' as const;
  constructor(message: string) {
    super(message);
    this.name = 'UnicodeFontLoadError';
    Object.setPrototypeOf(this, UnicodeFontLoadError.prototype);
  }
}

let customLoader: UnicodeFontLoader | null = null;
const fontBytesCache = new Map<UnicodeFontVariant, Promise<Uint8Array>>();

export function unicodeFontUrl(variant: UnicodeFontVariant): string {
  return `${UNICODE_FONT_DIR}/${UNICODE_FONT_FILES[variant]}`;
}

/** Overrides how font bytes are obtained (Node tests read public/fonts with fs). `null` restores fetch. */
export function setUnicodeFontLoader(loader: UnicodeFontLoader | null): void {
  customLoader = loader;
  fontBytesCache.clear();
}

export function clearUnicodeFontCache(): void {
  fontBytesCache.clear();
}

function looksLikeFont(bytes: Uint8Array): boolean {
  if (bytes.length < 12) return false;
  const tag = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  return tag === '\u0000\u0001\u0000\u0000' || tag === 'true' || tag === 'OTTO';
}

async function fetchFontBytes(variant: UnicodeFontVariant): Promise<Uint8Array> {
  const url = unicodeFontUrl(variant);
  if (typeof fetch !== 'function') {
    throw new UnicodeFontLoadError(
      `No fetch() available to load ${url}; call setUnicodeFontLoader() in non-browser environments.`,
    );
  }
  let response: Response;
  try {
    response = await fetch(url);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new UnicodeFontLoadError(`Could not load the font needed for this text (${url}): ${reason}`);
  }
  if (!response.ok) {
    throw new UnicodeFontLoadError(`Could not load the font needed for this text (${url}): HTTP ${response.status}`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (!looksLikeFont(bytes)) {
    throw new UnicodeFontLoadError(`The file at ${url} is not a TrueType font (${bytes.length} bytes).`);
  }
  return bytes;
}

/** DejaVu Sans bytes for the variant, fetched once per page load (failed loads are retried). */
export function loadUnicodeFontBytes(variant: UnicodeFontVariant): Promise<Uint8Array> {
  let pending = fontBytesCache.get(variant);
  if (!pending) {
    pending = (customLoader ?? fetchFontBytes)(variant).catch((err) => {
      fontBytesCache.delete(variant);
      throw err;
    });
    fontBytesCache.set(variant, pending);
  }
  return pending;
}

/* ------------------------------------------------------------------------------------------ */
/* Embedding                                                                                   */
/* ------------------------------------------------------------------------------------------ */

export interface EmbedFontOptions {
  bold?: boolean;
  italic?: boolean;
  /** Font used when everything is WinAnsi-encodable (default: the Helvetica face for bold/italic). */
  standard?: StandardFonts;
}

export interface EmbeddedTextFont {
  font: PDFFont;
  /** True when DejaVu Sans was embedded instead of a standard font. */
  unicode: boolean;
}

const docFontCache = new WeakMap<PDFDocument, Map<string, Promise<PDFFont>>>();
const fontkitRegistered = new WeakMap<PDFDocument, Promise<void>>();

function helveticaFor(opts: EmbedFontOptions): StandardFonts {
  if (opts.bold && opts.italic) return StandardFonts.HelveticaBoldOblique;
  if (opts.bold) return StandardFonts.HelveticaBold;
  if (opts.italic) return StandardFonts.HelveticaOblique;
  return StandardFonts.Helvetica;
}

/**
 * DejaVu face for the options. When `bold` / `italic` are not given but `standard` is, the
 * style is read from the standard font's name, so `{ standard: StandardFonts.TimesRomanBold }`
 * alone does not silently fall back to the regular face for non-Latin text.
 */
export function unicodeVariantFor(opts: EmbedFontOptions): UnicodeFontVariant {
  const name = opts.standard ?? '';
  const bold = opts.bold ?? /Bold/.test(name);
  const italic = opts.italic ?? /Oblique|Italic/.test(name);
  if (bold && italic) return 'boldItalic';
  if (bold) return 'bold';
  if (italic) return 'italic';
  return 'regular';
}

function ensureFontkit(doc: PDFDocument): Promise<void> {
  let pending = fontkitRegistered.get(doc);
  if (!pending) {
    // Loaded lazily so the ~400 KB parser only reaches the browser when non-WinAnsi text shows up.
    // The promise is cached so concurrent first calls register once; a failed chunk load is
    // retried on the next call.
    pending = import('@pdf-lib/fontkit')
      .catch((err) => {
        const reason = err instanceof Error ? err.message : String(err);
        throw new UnicodeFontLoadError(`Could not load the font engine needed for this text: ${reason}`);
      })
      .then((mod) => {
        doc.registerFontkit(mod.default ?? mod);
      })
      .catch((err) => {
        fontkitRegistered.delete(doc);
        throw err;
      });
    fontkitRegistered.set(doc, pending);
  }
  return pending;
}

function cachedFont(doc: PDFDocument, key: string, create: () => Promise<PDFFont>): Promise<PDFFont> {
  let perDoc = docFontCache.get(doc);
  if (!perDoc) {
    perDoc = new Map();
    docFontCache.set(doc, perDoc);
  }
  let pending = perDoc.get(key);
  if (!pending) {
    pending = create().catch((err) => {
      perDoc!.delete(key);
      throw err;
    });
    perDoc.set(key, pending);
  }
  return pending;
}

/**
 * Standard font when every text is WinAnsi-encodable (after normalisation), otherwise DejaVu
 * Sans embedded once per document and variant (fontkit is registered on first use). Pass every
 * string that will share the font so one odd character does not split a document across fonts.
 */
export async function embedFontForText(
  doc: PDFDocument,
  texts: string | string[],
  opts: EmbedFontOptions = {},
): Promise<EmbeddedTextFont> {
  const list = Array.isArray(texts) ? texts : [texts];
  const needsUnicode = list.some((t) => !canEncodeWinAnsi(normalizeText(t).replace(/\u200d/g, '')));

  if (!needsUnicode) {
    const name = opts.standard ?? helveticaFor(opts);
    const font = await cachedFont(doc, `standard:${name}`, () => doc.embedFont(name));
    return { font, unicode: false };
  }

  const variant = unicodeVariantFor(opts);
  const font = await cachedFont(doc, `dejavu:${variant}`, async () => {
    const bytes = await loadUnicodeFontBytes(variant);
    await ensureFontkit(doc);
    return doc.embedFont(bytes, { subset: UNICODE_FONT_SUBSET });
  });
  return { font, unicode: true };
}

export interface PreparedText extends EmbeddedTextFont {
  /** Sanitised strings, same order as the input. */
  texts: string[];
  /** Distinct characters neither font could draw (replaced or dropped). */
  missing: string[];
}

/** `embedFontForText` + `sanitizeForFont` for every string in one call. */
export async function prepareText(
  doc: PDFDocument,
  texts: string | string[],
  opts: EmbedFontOptions & SanitizeOptions = {},
): Promise<PreparedText> {
  const list = Array.isArray(texts) ? texts : [texts];
  const { font, unicode } = await embedFontForText(doc, list, opts);
  const missing: string[] = [];
  const seen = new Set<string>();
  const out = list.map((t) => {
    const r = sanitizeForFont(font, t, opts);
    for (const ch of r.missing) {
      if (!seen.has(ch)) {
        seen.add(ch);
        missing.push(ch);
      }
    }
    return r.text;
  });
  return { font, unicode, texts: out, missing };
}

/* ------------------------------------------------------------------------------------------ */
/* Errors                                                                                      */
/* ------------------------------------------------------------------------------------------ */

export function describeUnsupportedCharacters(characters: string[]): string {
  const shown = characters.slice(0, 10).join(' ');
  const more = characters.length > 10 ? ` (+${characters.length - 10} more)` : '';
  return `Some characters cannot be drawn in the PDF because no available font has them: ${shown}${more}. Latin, Cyrillic and Greek text is supported; CJK, emoji and most other scripts are not.`;
}

/**
 * Thrown by callers that refuse to silently replace characters. `messageKey` is the suggested
 * i18n key; the UI can interpolate `characters.join(' ')` into the translated message.
 */
export class UnsupportedCharactersError extends Error {
  readonly code = 'UNSUPPORTED_CHARACTERS' as const;
  readonly messageKey = 'errors.unsupportedCharacters' as const;
  readonly characters: string[];

  constructor(characters: string[], message?: string) {
    super(message ?? describeUnsupportedCharacters(characters));
    this.name = 'UnsupportedCharactersError';
    this.characters = [...characters];
    Object.setPrototypeOf(this, UnsupportedCharactersError.prototype);
  }
}

/* ------------------------------------------------------------------------------------------ */
/* Wrapping                                                                                    */
/* ------------------------------------------------------------------------------------------ */

/**
 * Greedy word wrap on spaces with explicit newlines preserved (an empty line stays an empty
 * string). A word wider than `maxWidth` (URLs, long compounds) is broken between clusters so
 * nothing overflows the page; every line holds at least one cluster, so a tiny `maxWidth`
 * cannot loop forever. `text` must already be drawable with `font` (see `sanitizeForFont`).
 * A non-positive `maxWidth` or `size` disables wrapping and only splits on newlines.
 */
export function wrapText(font: PDFFont, text: string, size: number, maxWidth: number): string[] {
  const paragraphs = text.split(/\r\n|\r|\n/);
  if (!(maxWidth > 0) || !(size > 0)) return paragraphs;

  const measure = (s: string) => font.widthOfTextAtSize(s, size);
  const wordWidths = new Map<string, number>();
  const wordWidth = (w: string) => {
    let width = wordWidths.get(w);
    if (width === undefined) {
      width = measure(w);
      wordWidths.set(w, width);
    }
    return width;
  };
  const spaceWidth = measure(' ');
  const additive = measuresAdditively(measure, spaceWidth);

  const lines: string[] = [];
  for (const paragraph of paragraphs) {
    let line = '';
    let lineWidth = 0;
    for (const word of paragraph.split(' ').filter(Boolean)) {
      const candidate = line ? `${line} ${word}` : word;
      const candidateWidth = additive
        ? line ? lineWidth + spaceWidth + wordWidth(word) : wordWidth(word)
        : measure(candidate);
      if (candidateWidth <= maxWidth) {
        line = candidate;
        lineWidth = candidateWidth;
        continue;
      }
      if (line) lines.push(line);
      const own = wordWidth(word);
      if (own <= maxWidth) {
        line = word;
        lineWidth = own;
        continue;
      }
      let chunk = '';
      for (const cluster of splitClusters(word)) {
        const piece = cluster.join('');
        if (chunk && measure(chunk + piece) > maxWidth) {
          lines.push(chunk);
          chunk = piece;
        } else {
          chunk += piece;
        }
      }
      line = chunk;
      lineWidth = measure(chunk);
    }
    lines.push(line);
  }
  return lines;
}

/**
 * True when `width(a + " " + b) === width(a) + width(" ") + width(b)` for this font, so word
 * widths can be measured once and summed (exact for fontkit-embedded fonts, whose measurement
 * is a plain sum of advance widths - and ~50x cheaper than re-shaping every candidate line).
 * pdf-lib applies AFM kerning around spaces for the standard fonts, which the probe detects;
 * those keep whole-line measuring, which is cheap for them anyway.
 */
function measuresAdditively(measure: (s: string) => number, spaceWidth: number): boolean {
  const parts = ['.', ',', ';', ':', 'A', 'V', 'W', 'Y', 'T', 'f', 'r', 'y'];
  try {
    const whole = measure(parts.join(' '));
    const sum = parts.reduce((acc, p) => acc + measure(p), 0) + spaceWidth * (parts.length - 1);
    return Math.abs(whole - sum) < 1e-6;
  } catch {
    return false;
  }
}
