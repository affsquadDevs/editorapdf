/**
 * Text extraction & layout core shared by every text-based converter
 * (pdf-to-text / word / html / markdown / excel / csv) and by pdfExtract.ts.
 *
 * Everything below `extractPageItems` is pure and DOM-free: plain functions over plain
 * objects, so it runs in Node unit tests and in the browser alike.
 *
 * Coordinate system of every item/line: the DISPLAYED page (page.getViewport({scale:1})),
 * i.e. /Rotate and the MediaBox/CropBox origin are already applied. Origin top-left,
 * y grows downwards, units are PDF points. `y` of an item is its BASELINE.
 */
import type { PDFPageProxy } from 'pdfjs-dist';

/* ------------------------------------------------------------------ */
/* Types                                                               */
/* ------------------------------------------------------------------ */

export type TextDirection = 'ltr' | 'rtl' | 'ttb';

export interface TextItem {
  /** Index of the item in pdf.js' textContent.items (stable id for the editor). */
  index: number;
  /** Text with control characters stripped. Never empty, may be whitespace-only. */
  str: string;
  /** Left edge of the run in displayed page space (pt). */
  x: number;
  /** Baseline in displayed page space (pt, y grows downwards). */
  y: number;
  /** Advance width of the run along its reading direction (pt). */
  width: number;
  /** Nominal glyph box height == fontSize (pt). */
  height: number;
  /** Font size in displayed space (magnitude of the transformed matrix, not tx[0]). */
  fontSize: number;
  /** Rotation of the text baseline in displayed space, degrees; 0 = reads left-to-right upright. */
  angle: number;
  direction: TextDirection;
  hasEOL: boolean;
  /** pdf.js loaded-font id (e.g. "g_d0_f1"). Not a real font name. */
  fontName: string;
  /** Generic family from textContent.styles ("sans-serif" | "serif" | "monospace") or "". */
  fontFamily: string;
  /** Real (PostScript) font name without the subset prefix, when resolved; else "". */
  realFontName: string;
  bold: boolean;
  italic: boolean;
  /** Original pdf.js transform in unrotated user space (kept for ExtractedText.transform). */
  transform: number[];
}

export interface PageItems {
  /** Displayed page size (pt). */
  width: number;
  height: number;
  items: TextItem[];
}

export interface LineItem extends TextItem {
  /** Horizontal gap to the previous item of the line, in pt (reading direction). NaN for the first item. */
  gapBefore: number;
  /** A whitespace-only pdf.js item sat between this item and the previous one. */
  spaceBefore: boolean;
}

export interface Line {
  items: LineItem[];
  /** Representative baseline (character-weighted). */
  y: number;
  x: number;
  right: number;
  top: number;
  bottom: number;
  /** Largest font size on the line. */
  fontSize: number;
  direction: TextDirection;
  angle: number;
  text: string;
}

export interface Paragraph {
  lines: Line[];
  text: string;
  fontSize: number;
  x: number;
  y: number;
  /** 0 = body text, 1..3 = heading level. */
  headingLevel: number;
}

export interface ColumnBand {
  left: number;
  right: number;
}

export interface TableResult {
  rows: string[][];
  columns: ColumnBand[];
}

export interface GroupOptions {
  /** Items join a line when |baseline delta| < lineTolerance * max(fontSize). Default 0.5. */
  lineTolerance?: number;
}

export interface JoinOptions {
  /** Insert a space when the gap exceeds this many em of the smaller font. Default 0.17. */
  spaceGapEm?: number;
  /** When set, gaps wider than this many em are joined with a tab instead of a space. */
  tabGapEm?: number;
}

export interface ColumnOptions {
  /** Minimum gutter width as a fraction of the lines' median font size. Default 0.8. */
  minGutterEm?: number;
  /** Each column's average content width must be at least this fraction of the page width. Default 0.22. */
  minColumnWidthFrac?: number;
  /** Minimum number of consecutive lines forming a column block. Default 3. */
  minLines?: number;
}

export interface ParagraphOptions {
  /** New paragraph when the baseline gap exceeds this many times the larger font size. Default 1.6. */
  gapFactor?: number;
  /** New paragraph when consecutive line font sizes differ by this ratio or more. Default 1.2. */
  sizeRatio?: number;
  /** Body font size used for heading levels; computed from the lines when omitted. */
  bodyFontSize?: number;
}

export interface TableOptions {
  /** Minimum column gutter as a fraction of the median font size. Default 1.0. */
  minGapEm?: number;
  /** Fraction of rows allowed to cross a gutter (spanning cells such as titles). Default 0.2. */
  maxSpanRowFrac?: number;
  join?: JoinOptions;
}

/* ------------------------------------------------------------------ */
/* Characters                                                          */
/* ------------------------------------------------------------------ */

// C0 controls (except TAB/LF/CR which become spaces), DEL, C1 controls, and the two
// non-characters pdf.js emits for broken ToUnicode maps; lone surrogates are invalid UTF-16.
const CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F￾￿]/g;
const LONE_SURROGATE_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** Removes characters that are illegal in XML 1.0 / unusable in text output. */
export function stripControlChars(s: string): string {
  return s.replace(/[\t\n\r]/g, ' ').replace(CONTROL_RE, '').replace(LONE_SURROGATE_RE, '');
}

const RTL_RE = /[֐-ࣿיִ-﷿ﹰ-﻿]/;
// CJK ideographs, kana, hangul and full-width forms: no inter-word spaces.
const CJK_RE = /[⺀-⿿　-ヿ㐀-䶿一-鿿가-힯豈-﫿＀-￯]/;

function isRtlChar(ch: string): boolean {
  return RTL_RE.test(ch);
}

/* ------------------------------------------------------------------ */
/* Fonts                                                               */
/* ------------------------------------------------------------------ */

const SUBSET_PREFIX_RE = /^[A-Z]{6}\+/;
const BOLD_RE = /bold|black|heavy|semibold|demibold|extrabold|ultrabold|\bdemi\b/i;
const ITALIC_RE = /italic|oblique/i;

/** "ABCDEF+Arial-BoldMT" -> "Arial-BoldMT". */
export function stripSubsetPrefix(name: string): string {
  return (name || '').replace(SUBSET_PREFIX_RE, '');
}

export function isBoldFontName(name: string): boolean {
  return BOLD_RE.test(stripSubsetPrefix(name));
}

export function isItalicFontName(name: string): boolean {
  return ITALIC_RE.test(stripSubsetPrefix(name));
}

/**
 * Maps a real font name (or a generic family as fallback) to a family installed on
 * typical systems, for DOCX/HTML output. Never returns a pdf.js loader id.
 */
export function fontFamilyForName(realFontName: string, genericFamily = ''): string {
  const name = stripSubsetPrefix(realFontName || '');
  if (name && !/^g_d\d+_f\d+$/.test(name)) {
    let family = name.split(/[-,]/)[0].replace(/(PSMT|PS|MT)$/, '').trim();
    family = family.replace(/\s*(Bold|Italic|Oblique|Regular|Roman)\s*$/i, '').trim();
    if (/^(helvetica|arial)/i.test(family)) return 'Arial';
    if (/^times/i.test(family)) return 'Times New Roman';
    if (/^courier/i.test(family)) return 'Courier New';
    if (/^symbol/i.test(family)) return 'Symbol';
    if (/^zapf/i.test(family)) return 'Zapf Dingbats';
    if (family) return family.replace(/([a-z])([A-Z](?=[a-z]{2}))/g, '$1 $2');
  }
  switch (genericFamily) {
    case 'serif':
      return 'Times New Roman';
    case 'monospace':
      return 'Courier New';
    default:
      return 'Arial';
  }
}

/* ------------------------------------------------------------------ */
/* Extraction (pdf.js, no DOM)                                         */
/* ------------------------------------------------------------------ */

function mul(m1: number[], m2: number[]): number[] {
  // Same as pdf.js Util.transform(m1, m2): apply m2 first, then m1.
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

export interface ExtractOptions {
  /**
   * Resolve real font names through page.getOperatorList()/page.commonObjs so bold/italic
   * and realFontName are filled. Costs a full operator-list parse (images included):
   * enable it only when formatting matters (word/html/markdown), not for plain text/tables.
   */
  resolveFonts?: boolean;
  /** Keep whitespace-only items (used as word-gap hints by groupIntoLines). Default true. */
  keepWhitespace?: boolean;
}

async function resolveFontNames(page: PDFPageProxy, ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const commonObjs: any = (page as any).commonObjs;
  if (!commonObjs) return out;
  try {
    await page.getOperatorList();
  } catch {
    // The text content is already in hand; a failed operator list only costs font names.
  }
  const lookup = (id: string): Promise<string> => {
    try {
      if (commonObjs.has(id)) return Promise.resolve(commonObjs.get(id)?.name ?? '');
    } catch {
      // not resolved yet: fall through to the callback form
    }
    // Fonts resolved asynchronously by the worker: wait briefly via the callback form. All
    // ids wait concurrently so a document with many unresolved fonts costs one timeout, not N.
    return new Promise<string>((resolve) => {
      const timer = setTimeout(() => resolve(''), 1500);
      try {
        commonObjs.get(id, (font: any) => {
          clearTimeout(timer);
          resolve(font?.name ?? '');
        });
      } catch {
        clearTimeout(timer);
        resolve('');
      }
    });
  };
  const names = await Promise.all(ids.map(lookup));
  ids.forEach((id, i) => {
    if (names[i]) out.set(id, stripSubsetPrefix(String(names[i])));
  });
  return out;
}

/** Normalises an angle in degrees to (-180, 180], snapping rounding noise to 0 and -180 to 180. */
function normaliseAngle(angle: number): number {
  let a = angle % 360;
  if (a > 180) a -= 360;
  if (a <= -180) a += 360;
  if (Math.abs(a) < 0.5) a = 0;
  return a;
}

/**
 * Positioned text items of a page in displayed page space (see file header).
 * Items are returned in content-stream order; use groupIntoLines() for layout.
 */
export async function extractPageItems(page: PDFPageProxy, opts: ExtractOptions = {}): Promise<PageItems> {
  const keepWhitespace = opts.keepWhitespace ?? true;
  const viewport = page.getViewport({ scale: 1 });
  const vt = viewport.transform as number[];
  const textContent = await page.getTextContent();
  const styles: Record<string, any> = (textContent as any).styles || {};

  const fontIds = new Set<string>();
  const raw: Array<{ item: any; index: number }> = [];
  (textContent.items as any[]).forEach((item, index) => {
    // Marked-content items carry no str/transform; transform may be a typed array in some builds.
    if (typeof item?.str !== 'string' || item.transform?.length !== 6) return;
    raw.push({ item, index });
    if (item.fontName) fontIds.add(item.fontName);
  });

  const realNames = opts.resolveFonts ? await resolveFontNames(page, Array.from(fontIds)) : new Map<string, string>();

  const items: TextItem[] = [];
  for (const { item, index } of raw) {
    const str = stripControlChars(item.str);
    if (!str) continue;
    if (!keepWhitespace && !str.trim()) continue;
    const m = mul(vt, Array.from(item.transform as ArrayLike<number>));
    const fontSize = Math.hypot(m[2], m[3]) || Math.hypot(m[0], m[1]) || Math.abs(item.height) || 12;
    const angle = normaliseAngle((Math.atan2(m[1], m[0]) * 180) / Math.PI);
    const width = Math.abs(item.width || 0);
    const realFontName = realNames.get(item.fontName) ?? '';
    items.push({
      index,
      str,
      x: m[4],
      y: m[5],
      width,
      height: fontSize,
      fontSize,
      angle,
      direction: item.dir === 'rtl' ? 'rtl' : item.dir === 'ttb' ? 'ttb' : 'ltr',
      hasEOL: !!item.hasEOL,
      fontName: item.fontName || '',
      fontFamily: styles[item.fontName]?.fontFamily ?? '',
      realFontName,
      bold: realFontName ? isBoldFontName(realFontName) : false,
      italic: realFontName ? isItalicFontName(realFontName) : false,
      transform: Array.from(item.transform as ArrayLike<number>),
    });
  }

  return { width: viewport.width, height: viewport.height, items };
}

/* ------------------------------------------------------------------ */
/* Lines                                                               */
/* ------------------------------------------------------------------ */

function weightOf(item: TextItem): number {
  return Math.max(1, item.str.trim().length);
}

function lineDirection(items: TextItem[]): TextDirection {
  let rtl = 0;
  let ltr = 0;
  for (const it of items) {
    for (const ch of it.str) {
      if (isRtlChar(ch)) rtl++;
      else if (/\S/.test(ch)) ltr++;
    }
    if (it.direction === 'rtl') rtl += 1;
  }
  return rtl > ltr ? 'rtl' : 'ltr';
}

/** Builds a Line from items that are already known to share a baseline (and angle). */
export function makeLine(rawItems: TextItem[], join: JoinOptions = {}): Line {
  const direction = lineDirection(rawItems);
  const rtl = direction === 'rtl';
  // Reading-direction coordinate: x for horizontal text, the rotated axis otherwise.
  const a = ((rawItems[0]?.angle ?? 0) * Math.PI) / 180;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  const along = (it: TextItem) => it.x * cos + it.y * sin;
  const sorted = rawItems.slice().sort((p, q) => (rtl ? along(q) + q.width - (along(p) + p.width) : along(p) - along(q)));

  const items: LineItem[] = [];
  let pendingSpace = false;
  let prev: LineItem | null = null;
  for (const it of sorted) {
    if (!it.str.trim()) {
      pendingSpace = true;
      continue;
    }
    const gapBefore = prev
      ? rtl
        ? along(prev) - (along(it) + it.width)
        : along(it) - (along(prev) + prev.width)
      : NaN;
    const li: LineItem = { ...it, gapBefore, spaceBefore: pendingSpace };
    items.push(li);
    prev = li;
    pendingSpace = false;
  }
  const base = items.length ? items : sorted.map((it) => ({ ...it, gapBefore: NaN, spaceBefore: false }));

  let wy = 0;
  let w = 0;
  let fontSize = 0;
  let x = Infinity;
  let right = -Infinity;
  for (const it of base) {
    const k = weightOf(it);
    wy += it.y * k;
    w += k;
    fontSize = Math.max(fontSize, it.fontSize);
    x = Math.min(x, it.x);
    right = Math.max(right, it.x + it.width);
  }
  const y = w ? wy / w : 0;
  const line: Line = {
    items,
    y,
    x: Number.isFinite(x) ? x : 0,
    right: Number.isFinite(right) ? right : 0,
    top: y - fontSize * 0.8,
    bottom: y + fontSize * 0.25,
    fontSize,
    direction,
    angle: base[0]?.angle ?? 0,
    text: '',
  };
  line.text = joinLine(items, join);
  return line;
}

/**
 * The separator to put in front of each item of a line ('' | ' ' | '\t'; always '' for the
 * first). This is the single word-gap rule of the module: a space only when the geometric gap
 * is wider than `spaceGapEm` of the smaller font (or a whitespace-only item sat in between),
 * never when a neighbour already carries whitespace or across a CJK/CJK seam; a tab when the
 * gap exceeds `tabGapEm`. Converters that emit styled runs (DOCX/HTML/Markdown) use this so
 * they never re-derive the rule: `sep[i] + items[i].str` reproduces joinLine().
 */
export function joinSeparators(items: LineItem[], opts: JoinOptions = {}): string[] {
  const spaceGapEm = opts.spaceGapEm ?? 0.17;
  const seps: string[] = [];
  let prev: LineItem | null = null;
  for (const it of items) {
    let sep = '';
    if (prev) {
      const em = Math.min(prev.fontSize, it.fontSize) || 12;
      const gap = Number.isFinite(it.gapBefore) ? it.gapBefore : 0;
      const prevEndsSpace = /\s$/.test(prev.str);
      const nextStartsSpace = /^\s/.test(it.str);
      const cjkSeam = CJK_RE.test(prev.str.slice(-1)) && CJK_RE.test(it.str.charAt(0));
      if (opts.tabGapEm !== undefined && gap > opts.tabGapEm * em) sep = '\t';
      else if (!prevEndsSpace && !nextStartsSpace && (it.spaceBefore || (gap > spaceGapEm * em && !cjkSeam))) sep = ' ';
    }
    seps.push(sep);
    prev = it;
  }
  return seps;
}

/**
 * Joins the fragments of a line into text with the joinSeparators() rule, so "Hel"+"lo" stays
 * "Hello", CJK runs get no spaces and words get exactly one. Whitespace is normalised to
 * single spaces (a tab swallows the spaces around it) and the result is trimmed.
 */
export function joinLine(items: LineItem[], opts: JoinOptions = {}): string {
  const seps = joinSeparators(items, opts);
  let out = '';
  items.forEach((it, i) => {
    out += seps[i] + it.str;
  });
  return out.replace(/[  ]+/g, ' ').replace(/ ?\t ?/g, '\t').trim();
}

/**
 * Position of a line across its reading direction ("down the page" for its own angle): y for
 * horizontal text, -x / x for text rotated by ±90°, -y for upside-down text. Lines of one
 * angle are ordered by it; the baseline gap between consecutive lines is its difference.
 */
export function lineAcross(line: Pick<Line, 'x' | 'y' | 'angle'>): number {
  const a = (line.angle * Math.PI) / 180;
  return -line.x * Math.sin(a) + line.y * Math.cos(a);
}

/**
 * Groups items into lines by baseline. Tolerance is relative to the FONT SIZE of the items
 * (never the page size): |dy| < lineTolerance * max(fontSize of line, fontSize of item),
 * compared with the line's running character-weighted baseline. Lines come back sorted
 * top-to-bottom (then left-to-right); items inside a line are in reading order.
 * Text that is not horizontal in displayed space (vertical margin text, diagonal watermarks)
 * is grouped separately along its own baseline and never merged with horizontal text.
 */
export function groupIntoLines(items: TextItem[], opts: GroupOptions & JoinOptions = {}): Line[] {
  const tol = opts.lineTolerance ?? 0.5;
  const buckets = new Map<number, TextItem[]>();
  for (const it of items) {
    const key = normaliseAngle(Math.round(normaliseAngle(it.angle)));
    const arr = buckets.get(key);
    if (arr) arr.push(it);
    else buckets.set(key, [it]);
  }

  const lines: Line[] = [];
  buckets.forEach((bucket, angleKey) => {
    const a = (angleKey * Math.PI) / 180;
    const cos = Math.cos(a);
    const sin = Math.sin(a);
    // Coordinates along (u) and across (v) the text direction; for 0 deg u = x, v = y.
    const across = (it: TextItem) => -it.x * sin + it.y * cos;
    const along = (it: TextItem) => it.x * cos + it.y * sin;
    const sorted = bucket.slice().sort((p, q) => across(p) - across(q) || along(p) - along(q));

    let cur: { items: TextItem[]; v: number; w: number; fontSize: number } | null = null;
    const flush = () => {
      if (cur) {
        const line = makeLine(cur.items, opts);
        // Every item of the bucket shares the bucket's angle, so the line's angle is exact.
        line.angle = angleKey;
        lines.push(line);
      }
      cur = null;
    };
    for (const it of sorted) {
      const v = across(it);
      if (cur) {
        const baseline = cur.v / cur.w;
        const limit = tol * Math.max(cur.fontSize, it.fontSize);
        if (Math.abs(v - baseline) < limit) {
          const k = weightOf(it);
          cur.items.push(it);
          cur.v += v * k;
          cur.w += k;
          cur.fontSize = Math.max(cur.fontSize, it.fontSize);
          continue;
        }
        flush();
      }
      const k = weightOf(it);
      cur = { items: [it], v: v * k, w: k, fontSize: it.fontSize };
    }
    flush();
  });

  // Horizontal lines first (top-to-bottom, then left-to-right); rotated text after them, each
  // angle ordered along its own "down" axis so sideways pages read line by line.
  const rank = (l: Line) => (l.angle === 0 ? 0 : 1);
  return lines
    .filter((l) => l.items.length > 0)
    .sort((p, q) => rank(p) - rank(q) || p.angle - q.angle || lineAcross(p) - lineAcross(q) || p.x - q.x);
}

/* ------------------------------------------------------------------ */
/* Columns / reading order                                             */
/* ------------------------------------------------------------------ */

interface Interval {
  lo: number;
  hi: number;
}

/** Free (uncovered) x-intervals of a line within [0, pageWidth], including the margins. */
function freeIntervals(line: Line, pageWidth: number): Interval[] {
  const ext = line.items
    .map((it) => ({ lo: it.x, hi: it.x + Math.max(it.width, it.fontSize * 0.5) }))
    .sort((p, q) => p.lo - q.lo);
  const free: Interval[] = [];
  let cursor = 0;
  for (const e of ext) {
    if (e.lo > cursor) free.push({ lo: cursor, hi: e.lo });
    cursor = Math.max(cursor, e.hi);
  }
  if (cursor < pageWidth) free.push({ lo: cursor, hi: pageWidth });
  return free;
}

function intersect(a: Interval[], b: Interval[]): Interval[] {
  const out: Interval[] = [];
  for (const p of a) {
    for (const q of b) {
      const lo = Math.max(p.lo, q.lo);
      const hi = Math.min(p.hi, q.hi);
      if (hi > lo) out.push({ lo, hi });
    }
  }
  return out;
}

function median(nums: number[]): number {
  if (!nums.length) return 0;
  const s = nums.slice().sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

/** Splits a line's items into column cells by gutters; items are assigned by their centre. */
function splitLineByGutters(line: Line, gutters: Interval[], join: JoinOptions): Line[] {
  const cells: TextItem[][] = Array.from({ length: gutters.length + 1 }, () => []);
  for (const it of line.items) {
    const cx = it.x + it.width / 2;
    let col = 0;
    while (col < gutters.length && cx > gutters[col].hi) col++;
    cells[col].push(it);
  }
  return cells.filter((c) => c.length).map((c) => makeLine(c, join));
}

export interface ColumnBlock {
  /** Lines of the block in reading order (column by column). */
  lines: Line[];
  /** Number of columns (1 for ordinary flow). */
  columns: number;
  /** Gutter x-intervals for multi-column blocks. */
  gutters: Interval[];
}

/**
 * Splits a page into column blocks. Consecutive lines that share one or more vertical
 * gutters (x-bands crossed by none of them, of at least `minGutterEm`) over `minLines`
 * lines, with substantial text on every side, form a multi-column block that is read
 * column by column. Lines spanning the whole width (titles, footers, captions) stay in
 * place between blocks. Tables are left alone: their cells are far narrower than
 * `minColumnWidthFrac` of the page.
 */
export function detectColumns(lines: Line[], pageWidth: number, opts: ColumnOptions & JoinOptions = {}): ColumnBlock[] {
  const minLines = opts.minLines ?? 3;
  const minWidthFrac = opts.minColumnWidthFrac ?? 0.22;
  const minGutterEm = opts.minGutterEm ?? 0.8;
  const blocks: ColumnBlock[] = [];
  const horizontal = lines.filter((l) => Math.round(l.angle) === 0);
  const others = lines.filter((l) => Math.round(l.angle) !== 0);

  let i = 0;
  let flow: Line[] = [];
  const flushFlow = () => {
    if (flow.length) blocks.push({ lines: flow, columns: 1, gutters: [] });
    flow = [];
  };

  while (i < horizontal.length) {
    const block = growColumnBlock(horizontal, i, pageWidth, { minLines, minWidthFrac, minGutterEm }, opts);
    if (block) {
      flushFlow();
      blocks.push(block.block);
      i = block.end;
    } else {
      flow.push(horizontal[i]);
      i++;
    }
  }
  flushFlow();
  if (others.length) blocks.push({ lines: others, columns: 1, gutters: [] });
  return blocks;
}

function growColumnBlock(
  lines: Line[],
  start: number,
  pageWidth: number,
  cfg: { minLines: number; minWidthFrac: number; minGutterEm: number },
  join: JoinOptions,
): { block: ColumnBlock; end: number } | null {
  let bands: Interval[] | null = null;
  let end = start;
  const em = median(lines.slice(start, start + 12).map((l) => l.fontSize)) || 12;
  const minGutter = cfg.minGutterEm * em;
  // Gutter candidates must be interior: content exists both left and right of them somewhere.
  const interior = (b: Interval, contentLo: number, contentHi: number) => b.lo > contentLo && b.hi < contentHi;

  // Every column must carry real text: at least two items and an average item width of
  // minWidthFrac of the page (table cells are far narrower, so tables never qualify).
  const minWidth = cfg.minWidthFrac * pageWidth;
  // (`partial`: a block still growing, where a column may not have its second line yet.)
  const columnsCarryText = (blockLines: Line[], gutters: Interval[], partial = false): boolean => {
    const colCount = gutters.length + 1;
    const widths: number[][] = Array.from({ length: colCount }, () => []);
    for (const line of blockLines) {
      for (const it of line.items) {
        const cx = it.x + it.width / 2;
        let col = 0;
        while (col < gutters.length && cx > gutters[col].hi) col++;
        widths[col].push(it.width);
      }
    }
    return widths.every((w) => (partial ? !w.length : w.length >= 2) || w.reduce((a, b) => a + b, 0) / w.length >= minWidth);
  };

  let contentLo = Infinity;
  let contentHi = -Infinity;
  let best: { bands: Interval[]; end: number } | null = null;
  let checkpoint = cfg.minLines;
  while (end < lines.length) {
    const line = lines[end];
    const free = freeIntervals(line, pageWidth);
    const next: Interval[] = (bands ? intersect(bands, free) : free).filter((b: Interval) => b.hi - b.lo >= minGutter);
    const lo = Math.min(contentLo, line.x);
    const hi = Math.max(contentHi, line.right);
    const usable = next.filter((b) => interior(b, lo, hi));
    if (!next.length) break;
    // Bands only ever shrink, so once a block of minLines has no interior gutter (prose) or
    // a found block loses its gutter (a spanning line) nothing further can start here.
    if (!usable.length && (best || end - start + 1 >= cfg.minLines)) break;
    bands = next;
    contentLo = lo;
    contentHi = hi;
    end++;
    if (usable.length && end - start >= cfg.minLines) {
      // Reject narrow-cell tables early (at line counts 3, 6, 12, ...) instead of growing a
      // doomed block over every row and repeating that for each later start: O(n), not O(n²).
      if (end - start >= checkpoint) {
        if (!columnsCarryText(lines.slice(start, end), usable, true)) return null;
        checkpoint *= 2;
      }
      best = { bands: usable, end };
    }
  }
  if (!best) return null;

  const blockLines = lines.slice(start, best.end);
  const gutters = best.bands;
  const colCount = gutters.length + 1;
  if (!columnsCarryText(blockLines, gutters)) return null;

  const columns: Line[][] = Array.from({ length: colCount }, () => []);
  for (const line of blockLines) {
    const parts = splitLineByGutters(line, gutters, join);
    for (const part of parts) {
      const cx = part.x + (part.right - part.x) / 2;
      let col = 0;
      while (col < gutters.length && cx > gutters[col].hi) col++;
      columns[col].push(part);
    }
  }
  const ordered: Line[] = [];
  for (const col of columns) ordered.push(...col.sort((p, q) => p.y - q.y));
  return { block: { lines: ordered, columns: colCount, gutters }, end: best.end };
}

/** Lines of a page in reading order (column blocks read column by column). */
export function orderLines(lines: Line[], pageWidth: number, opts: ColumnOptions & JoinOptions = {}): Line[] {
  return detectColumns(lines, pageWidth, opts).flatMap((b) => b.lines);
}

/* ------------------------------------------------------------------ */
/* Paragraphs & headings                                               */
/* ------------------------------------------------------------------ */

/** Character-weighted mode of the (rounded) font sizes: the document's body size. */
export function dominantFontSize(source: Array<Line | TextItem>): number {
  const weights = new Map<number, number>();
  const push = (size: number, chars: number) => {
    const key = Math.round(size * 2) / 2;
    weights.set(key, (weights.get(key) ?? 0) + chars);
  };
  for (const s of source) {
    if ('items' in s) for (const it of s.items) push(it.fontSize, weightOf(it));
    else push(s.fontSize, weightOf(s));
  }
  let bestSize = 0;
  let bestWeight = -1;
  weights.forEach((w, size) => {
    if (w > bestWeight || (w === bestWeight && size < bestSize)) {
      bestSize = size;
      bestWeight = w;
    }
  });
  return bestSize;
}

/**
 * Heading level (1-3, 0 = body) of text of `fontSize` relative to the body size:
 * >= 1.8x -> 1, >= 1.4x -> 2, >= 1.2x -> 3. When the document has effectively a single
 * font size (`singleSize`), nothing is "relatively" larger, so the legacy absolute
 * thresholds apply (> 20pt -> 1, > 18pt -> 2, > 16pt -> 3) to keep title-only pages as headings.
 */
export function headingLevelFor(fontSize: number, bodyFontSize: number, singleSize = false): number {
  if (singleSize || !bodyFontSize) {
    if (fontSize > 20) return 1;
    if (fontSize > 18) return 2;
    if (fontSize > 16) return 3;
    return 0;
  }
  const ratio = fontSize / bodyFontSize;
  if (ratio >= 1.8) return 1;
  if (ratio >= 1.4) return 2;
  if (ratio >= 1.2) return 3;
  return 0;
}

/** True when all lines share (within 5%) one font size. */
export function hasSingleFontSize(lines: Line[]): boolean {
  let min = Infinity;
  let max = -Infinity;
  for (const l of lines) {
    for (const it of l.items) {
      if (it.fontSize < min) min = it.fontSize;
      if (it.fontSize > max) max = it.fontSize;
    }
  }
  return !Number.isFinite(min) || max <= min * 1.05;
}

/**
 * Groups consecutive lines (already in reading order) into paragraphs by the baseline gap
 * relative to the font size and by font-size changes, and marks heading candidates
 * relative to the body size (never by absolute points unless the page has one size only).
 */
export function paragraphs(lines: Line[], opts: ParagraphOptions = {}): Paragraph[] {
  const gapFactor = opts.gapFactor ?? 1.6;
  const sizeRatio = opts.sizeRatio ?? 1.2;
  const body = opts.bodyFontSize ?? dominantFontSize(lines);
  const single = hasSingleFontSize(lines);
  const out: Paragraph[] = [];
  let cur: Line[] = [];

  const flush = () => {
    if (!cur.length) return;
    const fontSize = dominantFontSize(cur);
    out.push({
      lines: cur,
      text: cur.map((l) => l.text).join('\n'),
      fontSize,
      x: cur.reduce((m, l) => Math.min(m, l.x), Infinity),
      y: cur[0].y,
      headingLevel: headingLevelFor(fontSize, body, single),
    });
    cur = [];
  };

  for (const line of lines) {
    const prev = cur[cur.length - 1];
    if (prev) {
      const angleChange = Math.round(prev.angle) !== Math.round(line.angle);
      // Baseline gap measured along the lines' own "down" axis (plain y for horizontal text).
      const gap = lineAcross(line) - lineAcross(prev);
      const big = Math.max(prev.fontSize, line.fontSize);
      const small = Math.min(prev.fontSize, line.fontSize) || big;
      const sizeChange = big / small >= sizeRatio;
      if (angleChange || gap < 0 || gap > gapFactor * big || sizeChange) flush();
    }
    cur.push(line);
  }
  flush();
  return out;
}

/* ------------------------------------------------------------------ */
/* Tables                                                              */
/* ------------------------------------------------------------------ */

function itemExtent(it: TextItem): Interval {
  const w = it.width > 0 ? it.width : it.str.length * it.fontSize * 0.5;
  return { lo: it.x, hi: it.x + w };
}

/**
 * Column bands of a set of rows: x-ranges separated by gutters that are empty in (nearly)
 * all rows. Built from the full extents [x, x+width] of the cells, so left-aligned,
 * right-aligned and centred cells of one visual column land in ONE band.
 */
export function detectColumnBands(rows: Line[], opts: TableOptions = {}): ColumnBand[] {
  const filled = rows.filter((r) => r.items.length);
  if (!filled.length) return [];
  const minGapEm = opts.minGapEm ?? 1.0;
  const maxSpanRows = Math.floor((opts.maxSpanRowFrac ?? 0.2) * filled.length);
  const em = median(filled.flatMap((r) => r.items.map((it) => it.fontSize))) || 12;
  const minGap = minGapEm * em;

  // Elementary intervals between all extent endpoints, with the number of rows covering each.
  const points = new Set<number>();
  const rowExtents: Interval[][] = filled.map((r) => {
    const ext = r.items.map(itemExtent);
    ext.forEach((e) => {
      points.add(e.lo);
      points.add(e.hi);
    });
    return ext;
  });
  const xs = Array.from(points).sort((a, b) => a - b);
  const coverage = new Array<number>(Math.max(0, xs.length - 1)).fill(0);
  for (const ext of rowExtents) {
    const covered = new Array<boolean>(coverage.length).fill(false);
    for (const e of ext) {
      for (let k = 0; k < coverage.length; k++) {
        if (xs[k] >= e.lo && xs[k + 1] <= e.hi) covered[k] = true;
      }
    }
    covered.forEach((c, k) => {
      if (c) coverage[k]++;
    });
  }

  // Gutters: maximal runs of elementary intervals crossed by at most maxSpanRows rows.
  const gutters: Interval[] = [];
  let k = 0;
  while (k < coverage.length) {
    if (coverage[k] <= maxSpanRows) {
      const lo = xs[k];
      while (k < coverage.length && coverage[k] <= maxSpanRows) k++;
      const hi = xs[k];
      if (hi - lo >= minGap) gutters.push({ lo, hi });
    } else k++;
  }
  const left = xs[0];
  const right = xs[xs.length - 1];
  const bands: ColumnBand[] = [];
  let cursor = left;
  for (const g of gutters) {
    if (g.lo > cursor) bands.push({ left: cursor, right: g.lo });
    cursor = g.hi;
  }
  if (right > cursor) bands.push({ left: cursor, right });
  return bands;
}

/** Index of the band an item belongs to: max overlap, else nearest centre. */
export function bandIndexFor(it: TextItem, bands: ColumnBand[]): number {
  if (!bands.length) return 0;
  const e = itemExtent(it);
  let best = -1;
  let bestOverlap = 0;
  bands.forEach((b, i) => {
    const overlap = Math.min(e.hi, b.right) - Math.max(e.lo, b.left);
    if (overlap > bestOverlap) {
      bestOverlap = overlap;
      best = i;
    }
  });
  if (best >= 0) return best;
  const cx = (e.lo + e.hi) / 2;
  let nearest = 0;
  let dist = Infinity;
  bands.forEach((b, i) => {
    const d = Math.abs((b.left + b.right) / 2 - cx);
    if (d < dist) {
      dist = d;
      nearest = i;
    }
  });
  return nearest;
}

/** A row "looks tabular" when two of its fragments are separated by a gutter-sized gap. */
function hasCellGap(row: Line, minGapEm: number): boolean {
  for (let i = 1; i < row.items.length; i++) {
    const prev = row.items[i - 1];
    const it = row.items[i];
    if (it.gapBefore >= minGapEm * (Math.min(prev.fontSize, it.fontSize) || 12)) return true;
  }
  return false;
}

/** Cells of one row against a set of bands (items joined per band, '' for empty cells). */
function rowCells(row: Line, bands: ColumnBand[], join?: JoinOptions): string[] {
  const cells: TextItem[][] = bands.map(() => []);
  for (const it of row.items) cells[bandIndexFor(it, bands)].push(it);
  return cells.map((c) => (c.length ? makeLine(c, join).text : ''));
}

/**
 * Turns baseline-grouped rows (top-to-bottom) into a string grid. Tables are found as
 * BLOCKS of consecutive rows that look tabular (fragments separated by a gap of at least
 * `minGapEm`), so prose above or below a table (an invoice's address block, a note) and
 * prose whose ragged right edge happens to leave x-ranges empty never disturb the columns;
 * one non-tabular row inside a block (a spanning title or a section row) is tolerated and
 * lands in one cell. Column bands are computed per block from the full x-extents of the
 * cells, so left-/right-aligned and centred cells of one column share a band. Returns null
 * when no block has at least two column bands used by at least two rows (prose with the odd
 * font change stays prose). A two-column key/value layout counts as a table. Rows outside
 * every block keep their text in the first cell. Every item lands in exactly one cell.
 */
export function detectTable(rows: Line[], opts: TableOptions = {}): TableResult | null {
  const filled = rows.filter((r) => r.items.length);
  const minGapEm = opts.minGapEm ?? 1.0;
  const tabular = filled.map((r) => hasCellGap(r, minGapEm));

  const blocks: Array<{ start: number; end: number; bands: ColumnBand[] }> = [];
  let i = 0;
  while (i < filled.length) {
    if (!tabular[i]) {
      i++;
      continue;
    }
    let last = i;
    let j = i + 1;
    while (j < filled.length && (tabular[j] || (j + 1 < filled.length && tabular[j + 1]))) {
      if (tabular[j]) last = j;
      j++;
    }
    const end = last + 1;
    const blockRows = filled.slice(i, end);
    const bands = detectColumnBands(blockRows.filter((_, k) => tabular[i + k]), opts);
    if (bands.length >= 2) {
      const multiCellRows = blockRows.filter((r) => rowCells(r, bands).filter(Boolean).length >= 2).length;
      if (multiCellRows >= 2) blocks.push({ start: i, end, bands });
    }
    i = end;
  }
  if (!blocks.length) return null;

  const widest = blocks.reduce((a, b) => (b.bands.length > a.bands.length ? b : a));
  const columnCount = widest.bands.length;
  const out: string[][] = [];
  let b = 0;
  filled.forEach((row, r) => {
    while (b < blocks.length && blocks[b].end <= r) b++;
    const block = b < blocks.length && r >= blocks[b].start ? blocks[b] : null;
    const cells = block ? rowCells(row, block.bands, opts.join) : [row.text];
    while (cells.length < columnCount) cells.push('');
    out.push(cells);
  });
  return { rows: out, columns: widest.bands };
}

/** Rows as lines of text (one cell per row) for pages that are not tables. */
export function linesAsRows(rows: Line[]): string[][] {
  return rows.filter((r) => r.text).map((r) => [r.text]);
}

/* ------------------------------------------------------------------ */
/* Numbers                                                             */
/* ------------------------------------------------------------------ */

export interface ParsedNumber {
  value: number;
  /** Decimal places written in the source ("1.20" -> 2) so a writer can keep the display format. */
  decimals: number;
  kind: 'number' | 'percent' | 'currency';
  currency?: string;
  negative: boolean;
}

const CURRENCY_RE = /^(?:[$€£¥₴₽₹]|USD|EUR|GBP|UAH|CHF|PLN|JPY|CAD|AUD)\s?|\s?(?:[$€£¥₴₽₹]|USD|EUR|GBP|UAH|CHF|PLN|JPY|CAD|AUD)$/i;

/**
 * Rich numeric parse of a cell. Accepts "1,234.50", "1.234,50", "1 234,50", "-5", "(12.5)",
 * "45%", "$1,200", "€ 3.50", "12 %". Returns null for anything ambiguous or non-numeric:
 * leading-zero codes ("01001"), integers longer than 15 digits (precision loss), dates,
 * a plain "1,5" (decimal comma vs thousands separator cannot be told apart).
 */
export function parseNumberCellDetailed(input: string): ParsedNumber | null {
  // NBSP / thin / narrow no-break spaces are what PDFs use as thousands separators.
  let s = (input ?? '').trim().replace(/[\u00A0\u2009\u202F]/g, ' ');
  if (!s) return null;
  let negative = false;
  const paren = /^\((.*)\)$/.exec(s);
  if (paren) {
    negative = true;
    s = paren[1].trim();
  }
  let kind: ParsedNumber['kind'] = 'number';
  let currency: string | undefined;
  const takeSign = () => {
    const sign = /^[-−+]/.exec(s);
    if (!sign) return;
    if (sign[0] !== '+') negative = !negative;
    s = s.slice(1).trim();
  };
  takeSign(); // "-€5"
  const cur = CURRENCY_RE.exec(s);
  if (cur) {
    kind = 'currency';
    currency = cur[0].trim();
    s = s.replace(CURRENCY_RE, '').trim();
  }
  if (/%$/.test(s)) {
    kind = 'percent';
    s = s.replace(/\s*%$/, '');
  }
  takeSign(); // "€-5", "(5)"
  if (!s || !/^[\d.,\s]+$/.test(s) || !/\d/.test(s)) return null;

  let intPart = '';
  let fracPart = '';
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) {
    // "1,234" / "1,234.50": English thousands
    [intPart, fracPart = ''] = s.replace(/,/g, '').split('.');
  } else if (/^\d*\.\d+$/.test(s) || /^\d+$/.test(s)) {
    // "3.142", ".5", "12": a single dot is a decimal point (the English reading, consistent
    // with "1,234" above) - never a thousands group, or 0.125 would become 125.
    [intPart, fracPart = ''] = s.split('.');
  } else if (/^\d{1,3}(\.\d{3})+,\d+$/.test(s) || /^\d{1,3}(\.\d{3}){2,}$/.test(s)) {
    // "1.234,50" / "1.234.567": unambiguously European
    [intPart, fracPart = ''] = s.replace(/\./g, '').split(',');
  } else if (/^\d{1,3}( \d{3})+([.,]\d+)?$/.test(s)) {
    // "1 234,50": space-grouped thousands
    [intPart, fracPart = ''] = s.replace(/ /g, '').split(/[.,]/);
  } else if (/^\d+,\d{1,2}$/.test(s)) {
    // "1,5" / "12,50": a decimal comma (thousands groups have exactly three digits)
    [intPart, fracPart] = s.split(',');
  } else if (/^\d+,\d{3}$/.test(s) && !/^0/.test(s)) {
    // "12345,678" with no further groups: thousands by convention.
    intPart = s.replace(/,/g, '');
  } else {
    return null;
  }
  if (!intPart) intPart = '0';
  if (/^0\d/.test(intPart)) return null; // leading-zero code, not a number
  if (intPart.length > 15) return null; // beyond double precision: keep as text
  const value = Number(`${intPart}${fracPart ? '.' + fracPart : ''}`);
  if (!Number.isFinite(value)) return null;
  return { value: negative ? -value : value, decimals: fracPart.length, kind, currency, negative };
}

/** Numeric value of a cell or null (see parseNumberCellDetailed). "45%" -> 45. */
export function parseNumberCell(input: string): number | null {
  return parseNumberCellDetailed(input)?.value ?? null;
}

/* ------------------------------------------------------------------ */
/* Page-level helpers                                                  */
/* ------------------------------------------------------------------ */

export interface PageTextOptions extends GroupOptions, JoinOptions, ColumnOptions, ParagraphOptions {
  /** Separator between paragraphs. Default "\n\n". */
  paragraphSeparator?: string;
  /** Separator between the lines of one paragraph. Default "\n". */
  lineSeparator?: string;
}

/** Lines of a page in reading order: groupIntoLines + column detection. */
export function layoutLines(page: PageItems, opts: GroupOptions & JoinOptions & ColumnOptions = {}): Line[] {
  return orderLines(groupIntoLines(page.items, opts), page.width, opts);
}

/** Plain text of already-extracted items: lines in reading order, blank line between paragraphs. */
export function itemsToText(page: PageItems, opts: PageTextOptions = {}): string {
  const paras = paragraphs(layoutLines(page, opts), opts);
  const lineSep = opts.lineSeparator ?? '\n';
  const paraSep = opts.paragraphSeparator ?? '\n\n';
  return paras.map((p) => p.lines.map((l) => l.text).join(lineSep)).join(paraSep);
}

/** Plain text of a page (see itemsToText). Empty string for a page without text. */
export async function pageToText(page: PDFPageProxy, opts: PageTextOptions & ExtractOptions = {}): Promise<string> {
  const items = await extractPageItems(page, opts);
  return itemsToText(items, opts);
}
