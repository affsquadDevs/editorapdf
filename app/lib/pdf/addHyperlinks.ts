import { PDFDict, PDFFont, PDFName, PDFString, rgb } from 'pdf-lib';
import { loadPdfLib } from './pdfErrors';
import { getPageView, normalizedRectToView, placeTextInView, viewRectToPdfRect } from './pageGeometry';
import { describeUnsupportedCharacters, prepareText, wrapText } from './unicodeText';

/** Top-left origin: x,y in [0,1]; y grows downward from top. w,h are fractions of page width/height. */
export interface HyperlinkRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Hyperlink {
  url: string;
  pageNumber: number;
  /** Optional visible label drawn inside the link rectangle */
  label?: string;
  rect: HyperlinkRect;
  fontSize?: number;
}

export interface HyperlinkWarning {
  code: 'UNSUPPORTED_CHARACTERS';
  /** Distinct label characters no available font can draw (they were replaced with "?"). */
  characters: string[];
  /** English default text; the UI can build a localised one from `characters`. */
  message: string;
}

export interface HyperlinkOptions {
  hyperlinks: Hyperlink[];
  /** Called for non-fatal problems; the links are still written. */
  onWarning?: (warning: HyperlinkWarning) => void;
}

const MIN_DIM = 0.02;
const LABEL_PADDING_X = 2;
const LABEL_PADDING_Y = 1;
const LABEL_LINE_HEIGHT = 1.15;
const MIN_FONT_SIZE = 6;
const MAX_FONT_SIZE = 48;
const ELLIPSIS = '…';

function clampRect(r: HyperlinkRect): HyperlinkRect {
  let { x, y, w, h } = r;
  w = Math.max(MIN_DIM, Math.min(1, w));
  h = Math.max(MIN_DIM, Math.min(1, h));
  x = Math.max(0, Math.min(1 - w, x));
  y = Math.max(0, Math.min(1 - h, y));
  return { x, y, w, h };
}

/** Ensure http(s):// or mailto: (bare domains and bare e-mail addresses are upgraded). */
export function normalizeUrl(input: string): string {
  const s = input.trim();
  if (!s) return '';
  if (/^https?:\/\//i.test(s) || /^mailto:/i.test(s)) return s;
  if (/^[^\s@/:]+@[^\s@/:]+\.[a-z]{2,}$/i.test(s)) return `mailto:${s}`;
  if (/^[\w.-]+\.[a-z]{2,}(?::\d+)?(?:[/?#]|$)/i.test(s)) return `https://${s}`;
  return s;
}

/**
 * The ASCII form of a link target that is safe to store in /URI, or null when the value is
 * not a usable http(s)/mailto address ("https://" alone, "mailto:" alone, garbage).
 */
export function toPdfUri(uri: string): string | null {
  const s = uri.trim();
  if (/^https?:\/\//i.test(s)) {
    try {
      const u = new URL(s);
      if (!u.hostname) return null;
      // The URL parser percent-encodes non-ASCII and spaces and punycodes IDN hosts.
      return u.href;
    } catch {
      return null;
    }
  }
  if (/^mailto:/i.test(s)) {
    const address = s.slice('mailto:'.length).trim();
    if (!address || !/@/.test(address.split('?')[0])) return null;
    return `mailto:${encodeURI(address)}`;
  }
  return null;
}

/** True when the (already normalised) URL will be accepted by `addHyperlinks`. */
export function isValidLinkUrl(uri: string): boolean {
  return toPdfUri(uri) !== null;
}

function validateUrlForPdf(uri: string, index: number): string {
  if (!uri) throw new Error(`URL is required for each link (link ${index})`);
  if (!/^https?:\/\//i.test(uri) && !/^mailto:/i.test(uri)) {
    throw new Error(`Unsupported URL scheme: ${uri}. Use http(s) or mailto:.`);
  }
  const ascii = toPdfUri(uri);
  if (ascii === null) {
    throw new Error(`Link ${index} needs a valid URL: "${uri}" has no address.`);
  }
  return ascii;
}

/**
 * A /URI must be a 7-bit ASCII literal string; after `toPdfUri` only the string delimiters
 * and the escape character itself still need escaping.
 */
function uriString(ascii: string): PDFString {
  return PDFString.of(ascii.replace(/[\\()]/g, '\\$&'));
}

interface LabelLayout {
  size: number;
  lineHeight: number;
  lines: string[];
}

function truncateWithEllipsis(font: PDFFont, line: string, size: number, maxWidth: number): string {
  if (font.widthOfTextAtSize(line + ELLIPSIS, size) <= maxWidth) return line + ELLIPSIS;
  const chars = Array.from(line);
  while (chars.length > 0) {
    chars.pop();
    const candidate = chars.join('').trimEnd() + ELLIPSIS;
    if (font.widthOfTextAtSize(candidate, size) <= maxWidth) return candidate;
  }
  return ELLIPSIS;
}

/**
 * Lines that fit inside a visualW x visualH box: shrink the font down to 6pt first, then
 * cut the last line with an ellipsis so nothing is ever drawn below the box.
 */
function layoutLabel(font: PDFFont, text: string, visualW: number, visualH: number, requested?: number): LabelLayout {
  const maxWidth = Math.max(4, visualW - 2 * LABEL_PADDING_X);
  const usableH = Math.max(0, visualH - 2 * LABEL_PADDING_Y);
  let size = Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, requested ?? Math.min(14, visualH * 0.55)));
  size = Math.max(MIN_FONT_SIZE, Math.min(size, visualH * 0.65));

  const fit = (s: number) => {
    const lineHeight = s * LABEL_LINE_HEIGHT;
    const maxLines = Math.max(1, Math.floor(usableH / lineHeight));
    return { lineHeight, maxLines, lines: wrapText(font, text, s, maxWidth) };
  };

  let attempt = fit(size);
  while (attempt.lines.length > attempt.maxLines && size > MIN_FONT_SIZE) {
    size = Math.max(MIN_FONT_SIZE, size - 1);
    attempt = fit(size);
  }
  let lines = attempt.lines;
  if (lines.length > attempt.maxLines) {
    lines = lines.slice(0, attempt.maxLines);
    const last = lines.length - 1;
    lines[last] = truncateWithEllipsis(font, lines[last], size, maxWidth);
  }
  return { size, lineHeight: attempt.lineHeight, lines };
}

/**
 * Add clickable URI link annotations. Optionally draws label text inside each rectangle.
 */
export async function addHyperlinks(
  file: File,
  options: HyperlinkOptions,
): Promise<Uint8Array> {
  const { hyperlinks, onWarning } = options;

  if (!hyperlinks || hyperlinks.length === 0) {
    throw new Error('At least one hyperlink is required');
  }

  const pdfDoc = await loadPdfLib(file);
  const totalPages = pdfDoc.getPageCount();

  // Validate everything before touching the document so a bad row never leaves a half-written file.
  const prepared = hyperlinks.map((link, i) => {
    const uri = normalizeUrl(link.url);
    const ascii = validateUrlForPdf(uri, i + 1);
    if (!Number.isInteger(link.pageNumber) || link.pageNumber < 1 || link.pageNumber > totalPages) {
      throw new Error(`Invalid page number ${link.pageNumber} for link "${uri}"`);
    }
    return { link, ascii, label: (link.label ?? '').trim() };
  });

  // One font decision for the whole run so labels look consistent (Helvetica when every label
  // is WinAnsi, DejaVu Sans otherwise).
  const labels = prepared.map((p) => p.label).filter(Boolean);
  let font: PDFFont | null = null;
  let sanitized = new Map<string, string>();
  if (labels.length > 0) {
    const result = await prepareText(pdfDoc, labels, { singleLine: true });
    font = result.font;
    sanitized = new Map(labels.map((label, i) => [label, result.texts[i]]));
    if (result.missing.length && onWarning) {
      onWarning({
        code: 'UNSUPPORTED_CHARACTERS',
        characters: result.missing,
        message: describeUnsupportedCharacters(result.missing),
      });
    }
  }

  const context = pdfDoc.context;
  for (const { link, ascii, label } of prepared) {
    const page = pdfDoc.getPage(link.pageNumber - 1);
    const view = getPageView(page);
    const rect = clampRect(link.rect);
    const viewRect = normalizedRectToView(view, { x: rect.x, y: rect.y, width: rect.w, height: rect.h });
    const [llx, lly, urx, ury] = viewRectToPdfRect(view, viewRect);

    const annotDict = PDFDict.withContext(context);
    annotDict.set(PDFName.of('Type'), PDFName.of('Annot'));
    annotDict.set(PDFName.of('Subtype'), PDFName.of('Link'));
    annotDict.set(PDFName.of('Rect'), context.obj([llx, lly, urx, ury]));
    annotDict.set(PDFName.of('Border'), context.obj([0, 0, 0]));

    const actionDict = PDFDict.withContext(context);
    actionDict.set(PDFName.of('Type'), PDFName.of('Action'));
    actionDict.set(PDFName.of('S'), PDFName.of('URI'));
    actionDict.set(PDFName.of('URI'), uriString(ascii));
    annotDict.set(PDFName.of('A'), actionDict);

    const annotRef = context.register(annotDict);
    page.node.addAnnot(annotRef);

    const text = label ? (sanitized.get(label) ?? '').trim() : '';
    if (text && font) {
      const layout = layoutLabel(font, text, viewRect.width, viewRect.height, link.fontSize);
      layout.lines.forEach((line, i) => {
        if (!line) return;
        const placement = placeTextInView(view, {
          x: viewRect.x + LABEL_PADDING_X,
          baseline: viewRect.y + LABEL_PADDING_Y + layout.size * 0.88 + i * layout.lineHeight,
        });
        page.drawText(line, {
          x: placement.x,
          y: placement.y,
          size: layout.size,
          font,
          color: rgb(0, 0.2, 0.75),
          rotate: placement.rotate,
        });
      });
    }
  }

  return pdfDoc.save();
}

export function downloadHyperlinkedPdf(pdfBytes: Uint8Array, filename: string): void {
  const blob = new Blob([pdfBytes as BlobPart], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename.endsWith('.pdf') ? filename : `${filename}.pdf`;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
