/**
 * Shared flow layout for the "something to PDF" converters (html-to-pdf, word-to-pdf via
 * mammoth's HTML, excel-to-pdf tables).
 *
 * Two halves:
 *  1. `parseHtmlToBlocks` - a small, forgiving HTML tokenizer producing a block model (headings,
 *     paragraphs, lists, tables, images, inline bold/italic/underline/links, entities decoded,
 *     <title>/<style>/<script>/comments dropped). It deliberately does not use DOMParser so the
 *     unit tests can run in plain Node and so a stray "<" in text never swallows content.
 *  2. `renderFlowToPdf` - a paginating layout on pdf-lib: page size + margins, real page breaks
 *     (a line is never drawn on top of another), fonts through ./unicodeText (Helvetica when the
 *     text is WinAnsi, DejaVu Sans otherwise, bold/italic variants), word wrap with hard breaks for
 *     long URLs, tables with content-based column widths that split across pages and repeat their
 *     header rows, images embedded from data: URIs (and fetched URLs in the browser).
 */
import type { PDFDocument, PDFFont, PDFImage, PDFName, PDFPage } from 'pdf-lib';
import { embedFontForText, sanitizeForFont, wrapText, normalizeText } from './unicodeText';

/* ------------------------------------------------------------------------------------------ */
/* Block model                                                                                 */
/* ------------------------------------------------------------------------------------------ */

export interface FlowRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  /** Monospace (code/pre): Courier for WinAnsi text, DejaVu Sans otherwise. */
  mono?: boolean;
  link?: string;
}

export type FlowAlign = 'left' | 'right' | 'center';

export interface FlowCell {
  runs: FlowRun[];
  header?: boolean;
  colSpan?: number;
  align?: FlowAlign;
}

export interface FlowRow {
  cells: FlowCell[];
  header?: boolean;
}

export type FlowHeadingLevel = 1 | 2 | 3 | 4 | 5 | 6;

export type FlowBlock =
  | { type: 'heading'; level: FlowHeadingLevel; runs: FlowRun[] }
  | { type: 'paragraph'; runs: FlowRun[]; style?: 'normal' | 'blockquote' | 'pre' }
  | { type: 'list-item'; runs: FlowRun[]; depth: number; marker: string }
  | {
      type: 'table';
      rows: FlowRow[];
      /** Leading rows repeated at the top of every page the table continues on. */
      headerRows: number;
      /** Explicit column widths in pt (excel); computed from the content when omitted. */
      columnWidths?: number[];
      fontSize?: number;
    }
  | { type: 'image'; src: string; width?: number; height?: number; alt?: string }
  | { type: 'rule' }
  | { type: 'page-break' };

/** Error with a stable `code` so the UI can localise it; `message` is the English fallback. */
export class ConvertToPdfError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'ConvertToPdfError';
    this.code = code;
    Object.setPrototypeOf(this, ConvertToPdfError.prototype);
  }
}

/* ------------------------------------------------------------------------------------------ */
/* Entities                                                                                    */
/* ------------------------------------------------------------------------------------------ */

// HTML 4 named entities (plus apos). Anything else stays literal, as browsers do for unknown names.
const NAMED_ENTITIES: Record<string, number> = {
  amp: 38, lt: 60, gt: 62, quot: 34, apos: 39, nbsp: 160, iexcl: 161, cent: 162, pound: 163,
  curren: 164, yen: 165, brvbar: 166, sect: 167, uml: 168, copy: 169, ordf: 170, laquo: 171,
  not: 172, shy: 173, reg: 174, macr: 175, deg: 176, plusmn: 177, sup2: 178, sup3: 179,
  acute: 180, micro: 181, para: 182, middot: 183, cedil: 184, sup1: 185, ordm: 186, raquo: 187,
  frac14: 188, frac12: 189, frac34: 190, iquest: 191, Agrave: 192, Aacute: 193, Acirc: 194,
  Atilde: 195, Auml: 196, Aring: 197, AElig: 198, Ccedil: 199, Egrave: 200, Eacute: 201,
  Ecirc: 202, Euml: 203, Igrave: 204, Iacute: 205, Icirc: 206, Iuml: 207, ETH: 208, Ntilde: 209,
  Ograve: 210, Oacute: 211, Ocirc: 212, Otilde: 213, Ouml: 214, times: 215, Oslash: 216,
  Ugrave: 217, Uacute: 218, Ucirc: 219, Uuml: 220, Yacute: 221, THORN: 222, szlig: 223,
  agrave: 224, aacute: 225, acirc: 226, atilde: 227, auml: 228, aring: 229, aelig: 230,
  ccedil: 231, egrave: 232, eacute: 233, ecirc: 234, euml: 235, igrave: 236, iacute: 237,
  icirc: 238, iuml: 239, eth: 240, ntilde: 241, ograve: 242, oacute: 243, ocirc: 244, otilde: 245,
  ouml: 246, divide: 247, oslash: 248, ugrave: 249, uacute: 250, ucirc: 251, uuml: 252,
  yacute: 253, thorn: 254, yuml: 255, OElig: 338, oelig: 339, Scaron: 352, scaron: 353,
  Yuml: 376, fnof: 402, circ: 710, tilde: 732, Alpha: 913, Beta: 914, Gamma: 915, Delta: 916,
  Epsilon: 917, Zeta: 918, Eta: 919, Theta: 920, Iota: 921, Kappa: 922, Lambda: 923, Mu: 924,
  Nu: 925, Xi: 926, Omicron: 927, Pi: 928, Rho: 929, Sigma: 931, Tau: 932, Upsilon: 933,
  Phi: 934, Chi: 935, Psi: 936, Omega: 937, alpha: 945, beta: 946, gamma: 947, delta: 948,
  epsilon: 949, zeta: 950, eta: 951, theta: 952, iota: 953, kappa: 954, lambda: 955, mu: 956,
  nu: 957, xi: 958, omicron: 959, pi: 960, rho: 961, sigmaf: 962, sigma: 963, tau: 964,
  upsilon: 965, phi: 966, chi: 967, psi: 968, omega: 969, thetasym: 977, upsih: 978, piv: 982,
  ensp: 8194, emsp: 8195, thinsp: 8201, zwnj: 8204, zwj: 8205, lrm: 8206, rlm: 8207,
  ndash: 8211, mdash: 8212, lsquo: 8216, rsquo: 8217, sbquo: 8218, ldquo: 8220, rdquo: 8221,
  bdquo: 8222, dagger: 8224, Dagger: 8225, bull: 8226, hellip: 8230, permil: 8240, prime: 8242,
  Prime: 8243, lsaquo: 8249, rsaquo: 8250, oline: 8254, frasl: 8260, euro: 8364, image: 8465,
  weierp: 8472, real: 8476, trade: 8482, alefsym: 8501, larr: 8592, uarr: 8593, rarr: 8594,
  darr: 8595, harr: 8596, crarr: 8629, lArr: 8656, uArr: 8657, rArr: 8658, dArr: 8659,
  hArr: 8660, forall: 8704, part: 8706, exist: 8707, empty: 8709, nabla: 8711, isin: 8712,
  notin: 8713, ni: 8715, prod: 8719, sum: 8721, minus: 8722, lowast: 8727, radic: 8730,
  prop: 8733, infin: 8734, ang: 8736, and: 8743, or: 8744, cap: 8745, cup: 8746, int: 8747,
  there4: 8756, sim: 8764, cong: 8773, asymp: 8776, ne: 8800, equiv: 8801, le: 8804, ge: 8805,
  sub: 8834, sup: 8835, nsub: 8836, sube: 8838, supe: 8839, oplus: 8853, otimes: 8855,
  perp: 8869, sdot: 8901, lceil: 8968, rceil: 8969, lfloor: 8970, rfloor: 8971, lang: 9001,
  rang: 9002, loz: 9674, spades: 9824, clubs: 9827, hearts: 9829, diams: 9830,
};

const ENTITY_RE = /&(?:#[xX]([0-9a-fA-F]{1,6})|#([0-9]{1,7})|([a-zA-Z][a-zA-Z0-9]{1,31}));?/g;

/** Decodes named and numeric character references; unknown names are left as they are. */
export function decodeEntities(text: string): string {
  if (text.indexOf('&') < 0) return text;
  return text.replace(ENTITY_RE, (whole, hex: string | undefined, dec: string | undefined, name: string | undefined) => {
    let cp: number | undefined;
    if (hex) cp = parseInt(hex, 16);
    else if (dec) cp = parseInt(dec, 10);
    else if (name && Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, name)) cp = NAMED_ENTITIES[name];
    else if (name) return whole;
    if (cp === undefined || cp === 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return cp === 0 ? '' : whole;
    // Browsers map the C1 range to the windows-1252 characters authors meant (&#150; -> en dash).
    if (cp >= 0x80 && cp <= 0x9f) {
      const win = C1_TO_WIN1252[cp - 0x80];
      if (win) cp = win;
    }
    return String.fromCodePoint(cp);
  });
}

const C1_TO_WIN1252: number[] = [
  0x20ac, 0, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030, 0x0160, 0x2039, 0x0152, 0, 0x017d, 0,
  0, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, 0, 0x017e, 0x0178,
];

/* ------------------------------------------------------------------------------------------ */
/* Tokenizer + block builder                                                                   */
/* ------------------------------------------------------------------------------------------ */

type Attrs = Record<string, string>;

const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
// Elements whose content is never visible text (or is markup of its own): skipped up to the end tag.
const RAW_SKIP_TAGS = new Set(['script', 'style', 'title', 'noscript', 'template', 'svg', 'math', 'iframe', 'object', 'textarea', 'select', 'datalist', 'canvas', 'audio', 'video', 'map', 'xmp']);
const BLOCK_TAGS = new Set([
  'p', 'div', 'address', 'article', 'aside', 'body', 'caption', 'center', 'dd', 'details', 'dl', 'dt', 'fieldset', 'figcaption',
  'figure', 'footer', 'form', 'header', 'html', 'legend', 'main', 'nav', 'option', 'section', 'summary', 'tbody', 'tfoot',
]);
const HEADING_RE = /^h([1-6])$/;

function parseAttrs(raw: string): Attrs {
  const attrs: Attrs = {};
  const re = /([^\s=\/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw))) {
    const name = m[1].toLowerCase();
    attrs[name] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? '');
  }
  return attrs;
}

interface TableCtx {
  rows: FlowRow[];
  row: FlowRow | null;
  cell: FlowCell | null;
  inHead: boolean;
}

interface ListItemCtx {
  depth: number;
  marker: string;
  used: boolean;
}

class BlockBuilder {
  private readonly blocks: FlowBlock[] = [];
  private runs: FlowRun[] = [];
  private bold = 0;
  private italic = 0;
  private underline = 0;
  private mono = 0;
  private readonly links: string[] = [];
  private headingLevel: FlowHeadingLevel | null = null;
  private pre = 0;
  private preStart = false;
  private quote = 0;
  private readonly lists: { ordered: boolean; counter: number }[] = [];
  private readonly items: ListItemCtx[] = [];
  private readonly tables: TableCtx[] = [];

  private get table(): TableCtx | null {
    return this.tables.length ? this.tables[this.tables.length - 1] : null;
  }

  private atLineStart(): boolean {
    if (!this.runs.length) return true;
    const last = this.runs[this.runs.length - 1].text;
    return last.length === 0 || /[ \n]$/.test(last);
  }

  private pushText(text: string): void {
    const style: FlowRun = {
      text,
      bold: this.bold > 0 || undefined,
      italic: this.italic > 0 || undefined,
      underline: this.underline > 0 || undefined,
      mono: this.mono > 0 || undefined,
      link: this.links.length ? this.links[this.links.length - 1] || undefined : undefined,
    };
    const last = this.runs[this.runs.length - 1];
    if (
      last &&
      last.text !== '\n' &&
      !!last.bold === !!style.bold && !!last.italic === !!style.italic && !!last.underline === !!style.underline &&
      !!last.mono === !!style.mono && last.link === style.link
    ) {
      last.text += text;
    } else {
      this.runs.push(style);
    }
  }

  text(raw: string): void {
    const table = this.table;
    if (table && !table.cell) return; // whitespace (or stray text) between table cells
    let decoded = decodeEntities(raw);
    if (this.pre) {
      if (this.preStart) {
        decoded = decoded.replace(/^\n/, '');
        this.preStart = false;
      }
      if (decoded) this.pushText(decoded);
      return;
    }
    let text = decoded.replace(/[ \t\n\f\r]+/g, ' ');
    if (this.atLineStart()) text = text.replace(/^ /, '');
    if (!text) return;
    this.pushText(text);
  }

  private lineBreak(): void {
    if (this.table && !this.table.cell) return;
    this.runs.push({ text: '\n' });
  }

  private flush(): void {
    while (this.runs.length) {
      const last = this.runs[this.runs.length - 1];
      last.text = last.text.replace(/[ \n]+$/, '');
      if (last.text) break;
      this.runs.pop();
    }
    if (!this.runs.length) return;
    const runs = this.runs;
    this.runs = [];
    const table = this.table;
    if (table) {
      if (!table.cell) return;
      if (table.cell.runs.length) table.cell.runs.push({ text: '\n' });
      table.cell.runs.push(...runs);
      return;
    }
    if (this.headingLevel) {
      this.blocks.push({ type: 'heading', level: this.headingLevel, runs });
      return;
    }
    const item = this.items[this.items.length - 1];
    if (item) {
      this.blocks.push({ type: 'list-item', runs, depth: item.depth, marker: item.used ? '' : item.marker });
      item.used = true;
      return;
    }
    if (this.pre) {
      this.blocks.push({ type: 'paragraph', runs, style: 'pre' });
      return;
    }
    this.blocks.push({ type: 'paragraph', runs, style: this.quote ? 'blockquote' : 'normal' });
  }

  private closeCell(): void {
    const table = this.table;
    if (!table || !table.cell) return;
    this.flush();
    if (!table.row) table.row = { cells: [], header: table.inHead };
    table.row.cells.push(table.cell);
    table.cell = null;
  }

  private closeRow(): void {
    const table = this.table;
    if (!table) return;
    this.closeCell();
    if (table.row) {
      if (table.row.cells.length) {
        table.row.header = table.row.header || table.row.cells.every((c) => !!c.header);
        table.rows.push(table.row);
      }
      table.row = null;
    }
  }

  private closeTable(): void {
    const table = this.tables.pop();
    if (!table) return;
    const rows = table.rows;
    if (!rows.length) return;
    const parent = this.table;
    if (parent && parent.cell) {
      // A nested table is flattened into its parent cell, one line per row.
      for (const row of rows) {
        const text = row.cells.map((c) => runsText(c.runs).replace(/\n/g, ' ')).join(' | ');
        if (parent.cell.runs.length) parent.cell.runs.push({ text: '\n' });
        parent.cell.runs.push({ text });
      }
      return;
    }
    let headerRows = 0;
    while (headerRows < rows.length && rows[headerRows].header) headerRows++;
    this.blocks.push({ type: 'table', rows, headerRows });
  }

  open(name: string, attrs: Attrs): void {
    const heading = HEADING_RE.exec(name);
    if (heading) {
      this.flush();
      this.headingLevel = Number(heading[1]) as FlowHeadingLevel;
      return;
    }
    switch (name) {
      case 'br':
        this.lineBreak();
        return;
      case 'hr':
        this.flush();
        if (!this.table) this.blocks.push({ type: 'rule' });
        return;
      case 'img': {
        const src = (attrs.src || '').trim();
        if (!src) return;
        if (this.table) {
          if (attrs.alt) this.text(attrs.alt);
          return;
        }
        this.flush();
        const width = parseInt(attrs.width || '', 10);
        const height = parseInt(attrs.height || '', 10);
        this.blocks.push({
          type: 'image',
          src,
          width: width > 0 ? width : undefined,
          height: height > 0 ? height : undefined,
          alt: attrs.alt,
        });
        return;
      }
      case 'ul':
      case 'ol':
        this.flush();
        this.lists.push({ ordered: name === 'ol', counter: (parseInt(attrs.start || '', 10) || 1) - 1 });
        return;
      case 'li': {
        this.flush();
        if (!this.lists.length) this.lists.push({ ordered: false, counter: 0 });
        const list = this.lists[this.lists.length - 1];
        list.counter++;
        const depth = this.lists.length - 1;
        while (this.items.length && this.items[this.items.length - 1].depth >= depth) this.items.pop();
        const marker = list.ordered ? `${list.counter}.` : depth % 2 === 0 ? '•' : '–';
        this.items.push({ depth, marker, used: false });
        return;
      }
      case 'blockquote':
        this.flush();
        this.quote++;
        return;
      case 'pre':
        this.flush();
        this.pre++;
        this.preStart = true;
        return;
      case 'table':
        this.flush();
        this.tables.push({ rows: [], row: null, cell: null, inHead: false });
        return;
      case 'thead':
        this.closeRow();
        if (this.table) this.table.inHead = true;
        return;
      case 'tbody':
      case 'tfoot':
        this.closeRow();
        if (this.table) this.table.inHead = false;
        return;
      case 'tr':
        this.closeRow();
        if (this.table) this.table.row = { cells: [], header: this.table.inHead };
        return;
      case 'td':
      case 'th': {
        const table = this.table;
        if (!table) return;
        this.closeCell();
        if (!table.row) table.row = { cells: [], header: table.inHead };
        const span = parseInt(attrs.colspan || '', 10);
        const align = (attrs.align || '').toLowerCase();
        table.cell = {
          runs: [],
          header: name === 'th',
          colSpan: span > 1 ? Math.min(span, 50) : undefined,
          align: align === 'right' || align === 'center' ? align : undefined,
        };
        return;
      }
      case 'b':
      case 'strong':
        this.bold++;
        return;
      case 'i':
      case 'em':
      case 'cite':
      case 'var':
      case 'dfn':
        this.italic++;
        return;
      case 'u':
      case 'ins':
        this.underline++;
        return;
      case 'code':
      case 'kbd':
      case 'samp':
      case 'tt':
        this.mono++;
        return;
      case 'a':
        this.links.push((attrs.href || '').trim());
        return;
      default:
        if (BLOCK_TAGS.has(name)) this.flush();
    }
  }

  close(name: string): void {
    if (HEADING_RE.test(name)) {
      this.flush();
      this.headingLevel = null;
      return;
    }
    switch (name) {
      case 'ul':
      case 'ol': {
        this.flush();
        const depth = this.lists.length - 1;
        while (this.items.length && this.items[this.items.length - 1].depth >= depth) this.items.pop();
        this.lists.pop();
        return;
      }
      case 'li':
        this.flush();
        if (this.items.length) this.items.pop();
        return;
      case 'blockquote':
        this.flush();
        if (this.quote > 0) this.quote--;
        return;
      case 'pre':
        this.flush();
        if (this.pre > 0) this.pre--;
        return;
      case 'td':
      case 'th':
        this.closeCell();
        return;
      case 'tr':
      case 'thead':
      case 'tbody':
      case 'tfoot':
        this.closeRow();
        if (this.table && name !== 'tr') this.table.inHead = false;
        return;
      case 'table':
        this.closeRow();
        this.closeTable();
        return;
      case 'b':
      case 'strong':
        if (this.bold > 0) this.bold--;
        return;
      case 'i':
      case 'em':
      case 'cite':
      case 'var':
      case 'dfn':
        if (this.italic > 0) this.italic--;
        return;
      case 'u':
      case 'ins':
        if (this.underline > 0) this.underline--;
        return;
      case 'code':
      case 'kbd':
      case 'samp':
      case 'tt':
        if (this.mono > 0) this.mono--;
        return;
      case 'a':
        this.links.pop();
        return;
      default:
        if (BLOCK_TAGS.has(name)) this.flush();
    }
  }

  finish(): FlowBlock[] {
    this.flush();
    while (this.tables.length) {
      this.closeRow();
      this.closeTable();
    }
    return this.blocks;
  }
}

function runsText(runs: FlowRun[]): string {
  return runs.map((r) => r.text).join('');
}

/**
 * Forgiving HTML -> blocks. Comments, doctype, <head> (unless it is never closed), <title>,
 * <script>, <style>, <svg>... are dropped; a "<" that does not start a tag is ordinary text.
 */
export function parseHtmlToBlocks(html: string): FlowBlock[] {
  const builder = new BlockBuilder();
  const src = html.replace(/\r\n?/g, '\n');
  const n = src.length;
  let i = 0;
  let textStart = 0;
  const flushText = (end: number) => {
    if (end > textStart) builder.text(src.slice(textStart, end));
  };

  while (i < n) {
    const lt = src.indexOf('<', i);
    if (lt < 0) break;
    if (src.startsWith('<!--', lt)) {
      flushText(lt);
      const end = src.indexOf('-->', lt + 4);
      i = end < 0 ? n : end + 3;
      textStart = i;
      continue;
    }
    const next = src.charAt(lt + 1);
    if (next === '!' || next === '?') {
      flushText(lt);
      const end = src.indexOf('>', lt);
      i = end < 0 ? n : end + 1;
      textStart = i;
      continue;
    }
    const m = /^<(\/?)([a-zA-Z][a-zA-Z0-9:_-]*)/.exec(src.substr(lt, 64));
    if (!m) {
      i = lt + 1; // a bare "<" in text ("a < b")
      continue;
    }
    flushText(lt);
    let j = lt + m[0].length;
    let quote = '';
    while (j < n) {
      const ch = src.charAt(j);
      if (quote) {
        if (ch === quote) quote = '';
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      }
      j++;
    }
    const inner = src.slice(lt + m[0].length, j);
    const closing = m[1] === '/';
    const name = m[2].toLowerCase();
    i = Math.min(j + 1, n);
    textStart = i;
    if (closing) {
      builder.close(name);
      continue;
    }
    const selfClosing = /\/\s*$/.test(inner);
    if (RAW_SKIP_TAGS.has(name) && !selfClosing) {
      const re = new RegExp(`</${name}\\s*>`, 'ig');
      re.lastIndex = i;
      const mm = re.exec(src);
      i = mm ? mm.index + mm[0].length : n;
      textStart = i;
      continue;
    }
    if (name === 'head') {
      const re = /<\/head\s*>|<body[\s>]/gi;
      re.lastIndex = i;
      const mm = re.exec(src);
      if (mm) {
        i = mm[0].toLowerCase().startsWith('<body') ? mm.index : mm.index + mm[0].length;
        textStart = i;
      }
      continue;
    }
    builder.open(name, parseAttrs(inner.replace(/\/\s*$/, '')));
    if (selfClosing && !VOID_TAGS.has(name)) builder.close(name);
  }
  flushText(n);
  return builder.finish();
}

/** True when something would be visible: non-blank text or an image. */
export function flowHasContent(blocks: FlowBlock[]): boolean {
  for (const block of blocks) {
    switch (block.type) {
      case 'image':
        return true;
      case 'table':
        if (block.rows.some((row) => row.cells.some((cell) => /\S/.test(runsText(cell.runs))))) return true;
        break;
      case 'heading':
      case 'paragraph':
      case 'list-item':
        if (/\S/.test(runsText(block.runs))) return true;
        break;
      default:
        break;
    }
  }
  return false;
}

/* ------------------------------------------------------------------------------------------ */
/* Layout                                                                                      */
/* ------------------------------------------------------------------------------------------ */

export type FlowPageSize = 'A4' | 'Letter' | 'Legal' | 'A3';
export type FlowOrientation = 'portrait' | 'landscape';

export const FLOW_PAGE_SIZES: Record<FlowPageSize, { width: number; height: number }> = {
  A4: { width: 595, height: 842 },
  Letter: { width: 612, height: 792 },
  Legal: { width: 612, height: 1008 },
  A3: { width: 842, height: 1191 },
};

export interface FlowMargins {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export type FlowImageLoader = (src: string) => Promise<Uint8Array | null>;

export interface FlowLayoutOptions {
  pageSize?: FlowPageSize;
  orientation?: FlowOrientation;
  /** Margins in pt (one number for all sides). Default 40. */
  margin?: number | Partial<FlowMargins>;
  /** Body font size in pt. Default 11. */
  fontSize?: number;
  /** Fetches image bytes for non-data: sources. Default: fetch() in the browser, skipped in Node. */
  loadImage?: FlowImageLoader;
}

export interface FlowRenderReport {
  bytes: Uint8Array;
  pageCount: number;
  /** Distinct characters no available font could draw (replaced with "?"). */
  missingCharacters: string[];
  /** Images that could not be loaded or decoded. */
  skippedImages: number;
  /** True when DejaVu Sans had to be embedded (non-WinAnsi text). */
  unicodeFont: boolean;
}

export function resolveFlowPage(pageSize: FlowPageSize = 'A4', orientation: FlowOrientation = 'portrait'): { width: number; height: number } {
  const base = FLOW_PAGE_SIZES[pageSize] ?? FLOW_PAGE_SIZES.A4;
  return orientation === 'landscape' ? { width: base.height, height: base.width } : { width: base.width, height: base.height };
}

export function resolveFlowMargins(margin: number | Partial<FlowMargins> | undefined, fallback = 40): FlowMargins {
  if (typeof margin === 'number') {
    const m = Number.isFinite(margin) && margin >= 0 ? margin : fallback;
    return { top: m, right: m, bottom: m, left: m };
  }
  const pick = (v: number | undefined) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : fallback);
  return { top: pick(margin?.top), right: pick(margin?.right), bottom: pick(margin?.bottom), left: pick(margin?.left) };
}

// Symbol-font characters mammoth maps from Word's w:sym runs (Wingdings arrows); DejaVu has the
// plain arrows but not these.
const SYMBOL_FALLBACKS: Record<number, string> = {
  0x1f850: '←', 0x1f851: '↑', 0x1f852: '→', 0x1f853: '↓',
  0x1f868: '←', 0x1f869: '↑', 0x1f86a: '→', 0x1f86b: '↓',
  0x1f844: '←', 0x1f845: '↑', 0x1f846: '→', 0x1f847: '↓',
};

function symbolFallback(text: string): string {
  let out = '';
  let changed = false;
  for (const ch of Array.from(text)) {
    const cp = ch.codePointAt(0) as number;
    const repl = cp >= 0x1f800 ? SYMBOL_FALLBACKS[cp] : undefined;
    if (repl) {
      out += repl;
      changed = true;
    } else {
      out += ch;
    }
  }
  return changed ? out : text;
}

interface StyleKeyParts {
  bold: boolean;
  italic: boolean;
  mono: boolean;
}

interface Token {
  text: string;
  style: StyleKeyParts;
  underline: boolean;
  link?: string;
}

type TokenOrBreak = Token | 'break';

interface Piece {
  text: string;
  font: PDFFont;
  width: number;
  underline: boolean;
  link?: string;
}

interface Line {
  pieces: Piece[];
  width: number;
}

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47];
const JPEG_SIG = [0xff, 0xd8, 0xff];

function hasSignature(bytes: Uint8Array, sig: number[]): boolean {
  if (bytes.length < sig.length) return false;
  for (let i = 0; i < sig.length; i++) if (bytes[i] !== sig[i]) return false;
  return true;
}

function decodeDataUri(src: string): Uint8Array | null {
  const comma = src.indexOf(',');
  if (comma < 0) return null;
  const meta = src.slice(5, comma);
  const payload = src.slice(comma + 1);
  try {
    if (/;base64$/i.test(meta)) {
      const clean = payload.replace(/[^A-Za-z0-9+/=]/g, '');
      const bin = atob(clean);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    }
    return new TextEncoder().encode(decodeURIComponent(payload));
  } catch {
    return null;
  }
}

const isBrowser = () => typeof window !== 'undefined' && typeof document !== 'undefined';

async function defaultImageLoader(src: string): Promise<Uint8Array | null> {
  if (!isBrowser() || typeof fetch !== 'function') return null;
  try {
    const response = await fetch(src);
    if (!response.ok) return null;
    return new Uint8Array(await response.arrayBuffer());
  } catch {
    return null;
  }
}

/** Browser only: GIF/WebP/SVG/BMP -> PNG through a canvas so pdf-lib can embed them. */
async function rasterizeToPng(bytes: Uint8Array): Promise<Uint8Array | null> {
  if (!isBrowser()) return null;
  try {
    const blob = new Blob([bytes as BlobPart]);
    const url = URL.createObjectURL(blob);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('image decode failed'));
        el.src = url;
      });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, img.naturalWidth);
      canvas.height = Math.max(1, img.naturalHeight);
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(img, 0, 0);
      const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
      return png ? new Uint8Array(await png.arrayBuffer()) : null;
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch {
    return null;
  }
}

// Column widths are derived from measured text; without a tolerance (w + pad) - pad can land one
// ulp below w and hard-break a word that fits exactly.
const FIT_EPSILON = 0.05;
const ASCII_RE = /^[\x20-\x7e\n]*$/;
const HEADING_SIZES: Record<FlowHeadingLevel, number> = { 1: 2, 2: 1.6, 3: 1.35, 4: 1.18, 5: 1.05, 6: 1 };
const LINE_HEIGHT = 1.35;
const CELL_PAD = 4;

/**
 * Lays the blocks out on new pages of a fresh PDFDocument and returns the saved bytes plus a
 * report of what could not be rendered faithfully (missing glyphs, skipped images).
 */
export async function renderFlowToPdf(blocks: FlowBlock[], options: FlowLayoutOptions = {}): Promise<FlowRenderReport> {
  const pdfLib = await import('pdf-lib');
  const { PDFDocument, StandardFonts, rgb } = pdfLib;
  const doc = await PDFDocument.create();
  const pageDims = resolveFlowPage(options.pageSize, options.orientation);
  const margins = resolveFlowMargins(options.margin, 40);
  const baseSize = options.fontSize && options.fontSize > 0 ? options.fontSize : 11;
  const contentWidth = Math.max(20, pageDims.width - margins.left - margins.right);
  const top = pageDims.height - margins.top;
  const bottom = margins.bottom;
  if (top - bottom < baseSize * LINE_HEIGHT * 2) {
    throw new ConvertToPdfError('MARGINS_TOO_LARGE', 'The margins leave no room for content on the page.');
  }
  const loadImage = options.loadImage ?? defaultImageLoader;

  const black = rgb(0, 0, 0);
  const linkColor = rgb(0.05, 0.3, 0.7);
  const ruleColor = rgb(0.7, 0.7, 0.7);
  const headerFill = rgb(0.93, 0.93, 0.93);
  const quoteBar = rgb(0.8, 0.8, 0.8);

  // ---- fonts: one decision (Helvetica vs DejaVu) for the whole document ----
  const allTexts: string[] = [];
  const collectRuns = (runs: FlowRun[]) => {
    for (const r of runs) allTexts.push(symbolFallback(r.text));
  };
  for (const block of blocks) {
    if (block.type === 'table') for (const row of block.rows) for (const cell of row.cells) collectRuns(cell.runs);
    else if (block.type === 'heading' || block.type === 'paragraph') collectRuns(block.runs);
    else if (block.type === 'list-item') {
      collectRuns(block.runs);
      allTexts.push(block.marker);
    }
  }
  const fontCache = new Map<string, Promise<PDFFont>>();
  let unicodeFont = false;
  const fontFor = (style: StyleKeyParts): Promise<PDFFont> => {
    const key = `${style.mono ? 'm' : 's'}${style.bold ? 'b' : ''}${style.italic ? 'i' : ''}`;
    let pending = fontCache.get(key);
    if (!pending) {
      const standard = style.mono
        ? style.bold && style.italic
          ? StandardFonts.CourierBoldOblique
          : style.bold
            ? StandardFonts.CourierBold
            : style.italic
              ? StandardFonts.CourierOblique
              : StandardFonts.Courier
        : undefined;
      pending = embedFontForText(doc, allTexts, { bold: style.bold, italic: style.italic, standard }).then((r) => {
        if (r.unicode) unicodeFont = true;
        return r.font;
      });
      fontCache.set(key, pending);
    }
    return pending;
  };

  const missing: string[] = [];
  const missingSeen = new Set<string>();
  const sanitize = (font: PDFFont, text: string): string => {
    if (ASCII_RE.test(text)) return text; // every font here has printable ASCII; skip the Unicode work
    const r = sanitizeForFont(font, text);
    for (const ch of r.missing) {
      if (!missingSeen.has(ch)) {
        missingSeen.add(ch);
        missing.push(ch);
      }
    }
    return r.text;
  };

  // ---- tokens ----
  const tokenize = (runs: FlowRun[], pre: boolean): TokenOrBreak[] => {
    const out: TokenOrBreak[] = [];
    let parts: { text: string; style: StyleKeyParts; underline: boolean; link?: string }[] = [];
    const endToken = () => {
      if (!parts.length) return;
      // A word split across differently styled runs is drawn in one style (the one covering most
      // of it) so it stays a single text run - pdf viewers and extractors see one word.
      const counts = new Map<string, { n: number; part: (typeof parts)[number] }>();
      for (const p of parts) {
        const key = `${p.style.bold ? 'b' : ''}${p.style.italic ? 'i' : ''}${p.style.mono ? 'm' : ''}${p.underline ? 'u' : ''}|${p.link ?? ''}`;
        const entry = counts.get(key);
        if (entry) entry.n += p.text.length;
        else counts.set(key, { n: p.text.length, part: p });
      }
      let best = parts[0];
      let bestN = -1;
      counts.forEach((entry) => {
        if (entry.n > bestN) {
          bestN = entry.n;
          best = entry.part;
        }
      });
      out.push({ text: parts.map((p) => p.text).join(''), style: best.style, underline: best.underline, link: best.link });
      parts = [];
    };
    for (const run of runs) {
      const style: StyleKeyParts = { bold: !!run.bold, italic: !!run.italic, mono: !!run.mono };
      const text = normalizeText(symbolFallback(run.text));
      const segments = pre ? text.split(/(\n)/) : text.split(/( +|\n)/);
      for (const seg of segments) {
        if (!seg) continue;
        if (seg === '\n') {
          endToken();
          out.push('break');
        } else if (!pre && /^ +$/.test(seg)) {
          endToken();
        } else {
          parts.push({ text: seg, style, underline: !!run.underline, link: run.link });
        }
      }
    }
    endToken();
    return out;
  };

  const layoutTokens = async (tokens: TokenOrBreak[], size: number, maxWidth: number): Promise<Line[]> => {
    const lines: Line[] = [];
    let cur: Piece[] = [];
    let curWidth = 0;
    const closeLine = () => {
      lines.push({ pieces: cur, width: curWidth });
      cur = [];
      curWidth = 0;
    };
    const width = (font: PDFFont, text: string) => font.widthOfTextAtSize(text, size);
    for (let idx = 0; idx < tokens.length; idx++) {
      const tok = tokens[idx];
      if (tok === 'break') {
        closeLine();
        continue;
      }
      const font = await fontFor(tok.style);
      let text = sanitize(font, tok.text);
      if (!text) continue;
      let w = width(font, text);
      if (cur.length) {
        const last = cur[cur.length - 1];
        const spaceWidth = width(last.font, ' ');
        if (curWidth + spaceWidth + w <= maxWidth + FIT_EPSILON) {
          if (last.font === font && last.underline === tok.underline && last.link === tok.link) {
            last.text += ' ' + text;
            last.width += spaceWidth + w;
          } else {
            last.text += ' ';
            last.width += spaceWidth;
            cur.push({ text, font, width: w, underline: tok.underline, link: tok.link });
          }
          curWidth += spaceWidth + w;
          continue;
        }
        closeLine();
      }
      if (w > maxWidth + FIT_EPSILON) {
        const chunks = wrapText(font, text, size, maxWidth);
        for (let c = 0; c < chunks.length - 1; c++) {
          const cw = width(font, chunks[c]);
          lines.push({ pieces: [{ text: chunks[c], font, width: cw, underline: tok.underline, link: tok.link }], width: cw });
        }
        text = chunks[chunks.length - 1];
        w = width(font, text);
      }
      cur.push({ text, font, width: w, underline: tok.underline, link: tok.link });
      curWidth = w;
    }
    if (cur.length || !lines.length) closeLine();
    return lines;
  };

  // ---- pages ----
  let page: PDFPage | null = null;
  let y = top;
  let pageCount = 0;
  const newPage = () => {
    page = doc.addPage([pageDims.width, pageDims.height]);
    pageCount++;
    y = top;
    return page;
  };
  // Raw content-stream operators instead of page.drawText/drawRectangle: pdf-lib's helpers validate
  // and build ~15 operators per call (and drawText({ font }) registers two new /Font resource keys
  // every time), which made a 150k-cell sheet take minutes. Fonts are registered once per page and
  // the fill colour is only re-emitted when it changes.
  const fontKeys = new WeakMap<PDFPage, Map<PDFFont, PDFName>>();
  const fontKeyOn = (p: PDFPage, font: PDFFont): PDFName => {
    let keys = fontKeys.get(p);
    if (!keys) {
      keys = new Map();
      fontKeys.set(p, keys);
    }
    let key = keys.get(font);
    if (!key) {
      key = p.node.newFontDictionary(font.name, font.ref);
      keys.set(font, key);
    }
    return key;
  };
  const fillColors = new WeakMap<PDFPage, ReturnType<typeof rgb>>();
  const drawText = (p: PDFPage, text: string, font: PDFFont, x: number, yy: number, size: number, color: ReturnType<typeof rgb>) => {
    const ops = [];
    if (fillColors.get(p) !== color) {
      ops.push(pdfLib.setFillingColor(color));
      fillColors.set(p, color);
    }
    ops.push(
      pdfLib.beginText(),
      pdfLib.setFontAndSize(fontKeyOn(p, font), size),
      pdfLib.setTextMatrix(1, 0, 0, 1, x, yy),
      pdfLib.showText(font.encodeText(text)),
      pdfLib.endText(),
    );
    p.pushOperators(...ops);
  };
  /** Strokes every rectangle in one path (cell borders of a row). */
  const strokeRects = (p: PDFPage, rects: Array<{ x: number; y: number; w: number; h: number }>, color: ReturnType<typeof rgb>, width: number) => {
    if (!rects.length) return;
    p.pushOperators(
      pdfLib.pushGraphicsState(),
      pdfLib.setStrokingColor(color),
      pdfLib.setLineWidth(width),
      ...rects.map((r) => pdfLib.rectangle(r.x, r.y, r.w, r.h)),
      pdfLib.stroke(),
      pdfLib.popGraphicsState(),
    );
  };
  const fillRects = (p: PDFPage, rects: Array<{ x: number; y: number; w: number; h: number }>, color: ReturnType<typeof rgb>) => {
    if (!rects.length) return;
    p.pushOperators(
      pdfLib.pushGraphicsState(),
      pdfLib.setFillingColor(color),
      ...rects.map((r) => pdfLib.rectangle(r.x, r.y, r.w, r.h)),
      pdfLib.fill(),
      pdfLib.popGraphicsState(),
    );
  };
  const ensureSpace = (h: number): PDFPage => {
    if (!page) return newPage();
    if (y - h < bottom && y < top) return newPage();
    return page;
  };

  const drawLine = (line: Line, x: number, size: number, lineHeight: number, align: FlowAlign = 'left', maxWidth = 0) => {
    const p = ensureSpace(lineHeight);
    const baseline = y - size;
    let px = x;
    if (align === 'right' && maxWidth > 0) px = x + maxWidth - line.width;
    else if (align === 'center' && maxWidth > 0) px = x + (maxWidth - line.width) / 2;
    for (const piece of line.pieces) {
      if (piece.text) {
        drawText(p, piece.text, piece.font, px, baseline, size, piece.link ? linkColor : black);
        if (piece.underline || piece.link) {
          p.drawLine({
            start: { x: px, y: baseline - size * 0.12 },
            end: { x: px + piece.width, y: baseline - size * 0.12 },
            thickness: Math.max(0.4, size / 18),
            color: piece.link ? linkColor : black,
          });
        }
      }
      px += piece.width;
    }
    y -= lineHeight;
  };

  const drawParagraphLines = (lines: Line[], x: number, size: number, extra?: (p: PDFPage, lineTop: number, lineHeight: number) => void) => {
    const lineHeight = size * LINE_HEIGHT;
    for (const line of lines) {
      const p = ensureSpace(lineHeight);
      if (extra) extra(p, y, lineHeight);
      drawLine(line, x, size, lineHeight);
    }
  };

  const imageCache = new Map<string, Promise<PDFImage | null>>();
  let skippedImages = 0;
  const embedImage = (src: string): Promise<PDFImage | null> => {
    let pending = imageCache.get(src);
    if (!pending) {
      pending = (async () => {
        const bytes = src.startsWith('data:') ? decodeDataUri(src) : await loadImage(src);
        if (!bytes || !bytes.length) return null;
        try {
          if (hasSignature(bytes, PNG_SIG)) return await doc.embedPng(bytes);
          if (hasSignature(bytes, JPEG_SIG)) return await doc.embedJpg(bytes);
          const png = await rasterizeToPng(bytes);
          return png ? await doc.embedPng(png) : null;
        } catch {
          return null;
        }
      })();
      imageCache.set(src, pending);
    }
    return pending;
  };

  // ---- tables ----
  const drawTable = async (block: Extract<FlowBlock, { type: 'table' }>) => {
    const size = block.fontSize && block.fontSize > 0 ? block.fontSize : baseSize * 0.9;
    const lineHeight = size * LINE_HEIGHT;
    const rows = block.rows.filter((r) => r.cells.length);
    if (!rows.length) return;
    const spanOf = (cell: FlowCell) => Math.max(1, cell.colSpan ?? 1);
    let columns = 0;
    for (const row of rows) columns = Math.max(columns, row.cells.reduce((acc, c) => acc + spanOf(c), 0));
    if (!columns) return;

    const tokensOf = rows.map((row) => row.cells.map((cell) => tokenize(cell.runs, false)));

    let widths: number[];
    if (block.columnWidths && block.columnWidths.length) {
      widths = [];
      for (let c = 0; c < columns; c++) {
        const w = block.columnWidths[c];
        widths.push(typeof w === 'number' && w > 0 ? w : 60);
      }
    } else {
      const minCol = new Array<number>(columns).fill(size * 2 + 2 * CELL_PAD);
      const maxCol = new Array<number>(columns).fill(size * 2 + 2 * CELL_PAD);
      for (let r = 0; r < rows.length; r++) {
        let c = 0;
        for (let i = 0; i < rows[r].cells.length; i++) {
          const cell = rows[r].cells[i];
          const span = spanOf(cell);
          if (span === 1 && c < columns) {
            let longest = 0;
            let lineWidth = 0;
            let widest = 0;
            for (const tok of tokensOf[r][i]) {
              if (tok === 'break') {
                widest = Math.max(widest, lineWidth);
                lineWidth = 0;
                continue;
              }
              const font = await fontFor(tok.style);
              const w = font.widthOfTextAtSize(sanitize(font, tok.text), size);
              longest = Math.max(longest, w);
              lineWidth += (lineWidth ? font.widthOfTextAtSize(' ', size) : 0) + w;
            }
            widest = Math.max(widest, lineWidth);
            minCol[c] = Math.max(minCol[c], Math.min(longest, contentWidth / 2) + 2 * CELL_PAD);
            maxCol[c] = Math.max(maxCol[c], widest + 2 * CELL_PAD);
          }
          c += span;
        }
      }
      const sumMin = minCol.reduce((a, b) => a + b, 0);
      const sumMax = maxCol.reduce((a, b) => a + b, 0);
      if (sumMax <= contentWidth) widths = maxCol;
      else if (sumMin <= contentWidth) {
        const extra = contentWidth - sumMin;
        const flex = sumMax - sumMin;
        widths = minCol.map((w, c) => w + (flex > 0 ? (extra * (maxCol[c] - minCol[c])) / flex : 0));
      } else widths = minCol.map((w) => (w * contentWidth) / sumMin);
    }
    const total = widths.reduce((a, b) => a + b, 0);
    if (total > contentWidth) widths = widths.map((w) => (w * contentWidth) / total);

    interface LaidCell {
      x: number;
      width: number;
      lines: Line[];
      header: boolean;
      align: FlowAlign;
    }
    const layoutRow = async (r: number): Promise<LaidCell[]> => {
      const out: LaidCell[] = [];
      let c = 0;
      let x = margins.left;
      for (let i = 0; i < rows[r].cells.length && c < columns; i++) {
        const cell = rows[r].cells[i];
        const span = Math.min(spanOf(cell), columns - c);
        let width = 0;
        for (let k = 0; k < span; k++) width += widths[c + k];
        const lines = await layoutTokens(tokensOf[r][i], size, Math.max(2, width - 2 * CELL_PAD));
        out.push({ x, width, lines, header: !!cell.header || !!rows[r].header, align: cell.align ?? 'left' });
        x += width;
        c += span;
      }
      return out;
    };

    const drawSegment = (p: PDFPage, cells: LaidCell[], take: number, isHeader: boolean) => {
      const segH = Math.max(take, 1) * lineHeight + 2 * CELL_PAD;
      const rects = cells.map((cell) => ({ x: cell.x, y: y - segH, w: cell.width, h: segH }));
      fillRects(p, rects.filter((_, i) => isHeader || cells[i].header), headerFill);
      strokeRects(p, rects, ruleColor, 0.5);
      for (const cell of cells) {
        const startY = y;
        for (let k = 0; k < take && k < cell.lines.length; k++) {
          const line = cell.lines[k];
          const baseline = startY - CELL_PAD - k * lineHeight - size;
          let px = cell.x + CELL_PAD;
          const inner = cell.width - 2 * CELL_PAD;
          if (cell.align === 'right') px = cell.x + CELL_PAD + inner - line.width;
          else if (cell.align === 'center') px = cell.x + CELL_PAD + (inner - line.width) / 2;
          for (const piece of line.pieces) {
            if (piece.text) drawText(p, piece.text, piece.font, px, baseline, size, piece.link ? linkColor : black);
            px += piece.width;
          }
        }
      }
      y -= segH;
    };

    const headerRows = Math.min(block.headerRows, rows.length - 1, 4);
    const headerLaid: LaidCell[][] = [];
    for (let r = 0; r < headerRows; r++) headerLaid.push(await layoutRow(r));
    const headerHeight = headerLaid.reduce((acc, cells) => acc + Math.max(1, ...cells.map((c) => c.lines.length)) * lineHeight + 2 * CELL_PAD, 0);

    const drawHeaderRows = (p: PDFPage) => {
      for (const cells of headerLaid) {
        drawSegment(p, cells, Math.max(1, ...cells.map((c) => c.lines.length)), true);
      }
    };

    // Do not start a table with only its header at the very bottom of a page.
    ensureSpace(headerHeight + lineHeight + 2 * CELL_PAD);
    let startedOnPage = page;
    for (let r = 0; r < rows.length; r++) {
      const cells = r < headerRows ? headerLaid[r] : await layoutRow(r);
      const remaining = cells.map((c) => c.lines.slice());
      let first = true;
      for (;;) {
        const maxLines = Math.max(0, ...remaining.map((l) => l.length));
        let capacity = Math.floor((y - bottom - 2 * CELL_PAD) / lineHeight);
        if (capacity < 1 && y < top) {
          newPage();
          if (r >= headerRows) drawHeaderRows(page as PDFPage);
          capacity = Math.floor((y - bottom - 2 * CELL_PAD) / lineHeight);
        }
        if (capacity < 1) capacity = 1;
        const take = Math.min(Math.max(maxLines, 1), capacity);
        const p = page ?? newPage();
        if (p !== startedOnPage && first && r >= headerRows && y === top) drawHeaderRows(p);
        startedOnPage = page;
        drawSegment(p, cells.map((c, i) => ({ ...c, lines: remaining[i] })), take, r < headerRows);
        for (let i = 0; i < remaining.length; i++) remaining[i] = remaining[i].slice(take);
        first = false;
        if (!remaining.some((l) => l.length)) break;
        newPage();
        if (r >= headerRows) drawHeaderRows(page as PDFPage);
        startedOnPage = page;
      }
    }
    y -= baseSize * 0.6;
  };

  // ---- blocks ----
  for (const block of blocks) {
    switch (block.type) {
      case 'page-break':
        if (page && y < top) newPage();
        break;
      case 'rule': {
        const p = ensureSpace(baseSize);
        p.drawLine({ start: { x: margins.left, y: y - baseSize * 0.5 }, end: { x: margins.left + contentWidth, y: y - baseSize * 0.5 }, thickness: 0.6, color: ruleColor });
        y -= baseSize;
        break;
      }
      case 'heading': {
        const size = baseSize * HEADING_SIZES[block.level];
        const lines = await layoutTokens(tokenize(block.runs.map((r) => ({ ...r, bold: true })), false), size, contentWidth);
        if (!lines.some((l) => l.pieces.length)) break;
        if (page && y < top) y -= size * 0.6;
        ensureSpace(size * LINE_HEIGHT + baseSize * LINE_HEIGHT * 2);
        drawParagraphLines(lines, margins.left, size);
        y -= size * 0.3;
        break;
      }
      case 'paragraph': {
        const pre = block.style === 'pre';
        const size = pre ? baseSize * 0.92 : baseSize;
        const indent = block.style === 'blockquote' ? 20 : 0;
        const runs = pre ? block.runs.map((r) => ({ ...r, mono: true })) : block.runs;
        const lines = await layoutTokens(tokenize(runs, pre), size, contentWidth - indent);
        if (!lines.some((l) => l.pieces.length)) break;
        drawParagraphLines(
          lines,
          margins.left + indent,
          size,
          block.style === 'blockquote'
            ? (p, lineTop, lineHeight) =>
                p.drawLine({ start: { x: margins.left + 8, y: lineTop }, end: { x: margins.left + 8, y: lineTop - lineHeight }, thickness: 2, color: quoteBar })
            : undefined,
        );
        y -= size * 0.5;
        break;
      }
      case 'list-item': {
        const indent = 16 + Math.min(block.depth, 8) * 18;
        const lines = await layoutTokens(tokenize(block.runs, false), baseSize, contentWidth - indent);
        if (!lines.some((l) => l.pieces.length)) break;
        const lineHeight = baseSize * LINE_HEIGHT;
        const p = ensureSpace(lineHeight);
        if (block.marker) {
          const font = await fontFor({ bold: false, italic: false, mono: false });
          const marker = sanitize(font, block.marker);
          const mw = font.widthOfTextAtSize(marker, baseSize);
          drawText(p, marker, font, margins.left + indent - 5 - mw, y - baseSize, baseSize, black);
        }
        drawParagraphLines(lines, margins.left + indent, baseSize);
        y -= baseSize * 0.2;
        break;
      }
      case 'image': {
        const image = await embedImage(block.src);
        if (!image) {
          skippedImages++;
          break;
        }
        const natural = image.scale(0.75);
        let w = block.width ? block.width * 0.75 : natural.width;
        let h = block.height ? block.height * 0.75 : block.width ? (natural.height * w) / natural.width : natural.height;
        if (!(w > 0) || !(h > 0)) {
          w = natural.width;
          h = natural.height;
        }
        const maxH = top - bottom - baseSize;
        const scale = Math.min(1, contentWidth / w, maxH / h);
        w *= scale;
        h *= scale;
        const p = ensureSpace(h + baseSize * 0.4);
        p.drawImage(image, { x: margins.left, y: y - h, width: w, height: h });
        y -= h + baseSize * 0.6;
        break;
      }
      case 'table':
        await drawTable(block);
        break;
      default:
        break;
    }
  }

  if (!page) newPage();
  const bytes = await doc.save();
  return { bytes, pageCount, missingCharacters: missing, skippedImages, unicodeFont };
}

/* ------------------------------------------------------------------------------------------ */
/* Convenience                                                                                 */
/* ------------------------------------------------------------------------------------------ */

/** Decodes an uploaded HTML file honouring its BOM / <meta charset>; falls back to windows-1252 for invalid UTF-8. */
export function decodeHtmlBytes(bytes: Uint8Array): string {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return new TextDecoder('utf-8').decode(bytes.subarray(3));
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 4096));
  const meta = /<meta[^>]*charset\s*=\s*["']?\s*([a-zA-Z0-9_:.-]+)/i.exec(head);
  const label = meta ? meta[1].toLowerCase() : null;
  if (label && !/^(utf-?8|unicode-1-1-utf-8)$/.test(label)) {
    try {
      return new TextDecoder(label).decode(bytes);
    } catch {
      // unknown label: fall through to UTF-8 detection
    }
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

/** True for inputs that are clearly not markup/text (PDF, images, archives, NUL bytes). */
export function looksBinary(text: string, bytes?: Uint8Array): boolean {
  if (bytes && (hasSignature(bytes, PNG_SIG) || hasSignature(bytes, JPEG_SIG) || hasSignature(bytes, [0x25, 0x50, 0x44, 0x46]) || hasSignature(bytes, [0x50, 0x4b, 0x03, 0x04]) || hasSignature(bytes, [0xd0, 0xcf, 0x11, 0xe0]))) {
    return true;
  }
  const sample = text.slice(0, 4096);
  if (/^\s*%PDF-/.test(sample)) return true;
  let controls = 0;
  for (let i = 0; i < sample.length; i++) {
    const c = sample.charCodeAt(i);
    if (c === 0) return true;
    if (c < 9 || (c > 13 && c < 32)) controls++;
  }
  return sample.length > 0 && controls / sample.length > 0.05;
}
