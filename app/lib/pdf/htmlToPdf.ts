import {
  parseHtmlToBlocks,
  renderFlowToPdf,
  flowHasContent,
  decodeHtmlBytes,
  looksBinary,
  ConvertToPdfError,
  type FlowBlock,
  type FlowMargins,
  type FlowOrientation,
  type FlowPageSize,
} from './htmlFlowLayout';

export interface HtmlToPdfOptions {
  pageSize?: FlowPageSize;
  orientation?: FlowOrientation;
  /** Margins in pt: one number for all sides or per side. Default 40 (about 14 mm). */
  margin?: number | Partial<FlowMargins>;
}

export interface HtmlToPdfReport {
  bytes: Uint8Array;
  pageCount: number;
  /** Distinct characters no available font could draw (replaced with "?"). */
  missingCharacters: string[];
  /** Images that could not be loaded (relative/cross-origin URLs, unsupported formats). */
  skippedImages: number;
}

/**
 * Converts an HTML file (or a raw HTML string) to a paginated PDF entirely in the browser.
 * Text, headings, lists, tables, inline formatting and embedded images are laid out by
 * ./htmlFlowLayout; CSS layout is not reproduced (there is no rendering engine client-side).
 */
export async function htmlToPdfWithReport(input: string | File, options: HtmlToPdfOptions = {}): Promise<HtmlToPdfReport> {
  let html: string;
  if (typeof input === 'string') {
    html = input;
  } else {
    const bytes = new Uint8Array(await input.arrayBuffer());
    if (!bytes.length) {
      throw new ConvertToPdfError('HTML_EMPTY_FILE', 'This file is empty (0 bytes). Please upload an HTML file that contains content.');
    }
    if (looksBinary('', bytes)) throw notHtml();
    html = decodeHtmlBytes(bytes);
  }
  if (looksBinary(html)) throw notHtml();

  const blocks = parseHtmlToBlocks(html);
  if (!flowHasContent(blocks)) throw noContent();

  const report = await renderFlowToPdf(blocks, {
    pageSize: options.pageSize,
    orientation: options.orientation,
    margin: options.margin ?? 40,
    fontSize: 11,
  });
  // An image-only page whose images could not be embedded would otherwise "succeed" as a blank PDF.
  if (!hasText(blocks) && report.skippedImages >= countImages(blocks)) throw noContent();
  return {
    bytes: report.bytes,
    pageCount: report.pageCount,
    missingCharacters: report.missingCharacters,
    skippedImages: report.skippedImages,
  };
}

/** Convert HTML to PDF (bytes only; see `htmlToPdfWithReport` for warnings). */
export async function htmlToPdf(input: string | File, options: HtmlToPdfOptions = {}): Promise<Uint8Array> {
  return (await htmlToPdfWithReport(input, options)).bytes;
}

function notHtml(): ConvertToPdfError {
  return new ConvertToPdfError('HTML_NOT_HTML', 'This file is not an HTML document. Please upload an .html or .htm file.');
}

function noContent(): ConvertToPdfError {
  return new ConvertToPdfError('HTML_NO_CONTENT', 'No text or images were found in this HTML file, so there is nothing to convert.');
}

function hasText(blocks: FlowBlock[]): boolean {
  return flowHasContent(blocks.filter((b) => b.type !== 'image'));
}

function countImages(blocks: FlowBlock[]): number {
  return blocks.filter((b) => b.type === 'image').length;
}

/**
 * Download PDF file
 */
export function downloadPdf(pdfBytes: Uint8Array, filename: string): void {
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
