import type { PDFPageProxy } from 'pdfjs-dist';
import { loadPdfDocument } from './pdfRender';
import { isAllPages, parsePageRanges } from './pageRange';

/** 'page' = the slide takes the size of the PDF page (portrait stays portrait). */
export type PptxSlideSize = 'page' | '16:9' | '4:3';

export interface PdfToPptxOptions {
  pageRange?: string; // Optional page range (e.g., "1-5", "1,3,5", "all")
  slideSize?: PptxSlideSize; // default 'page'
  /** JPEG quality of the slide bitmaps, 0-1 (default 0.85). */
  imageQuality?: number;
  /** Longest side of a rendered page in pixels (default 2000). */
  maxImagePx?: number;
}

/** A page could not be rasterised (canvas unavailable / out of memory / pdf.js render error). */
export class PageRenderError extends Error {
  readonly code = 'PDF_PAGE_RENDER_FAILED' as const;

  constructor(readonly pageNumber: number, cause?: unknown) {
    super(`Page ${pageNumber} could not be rendered, so the presentation was not created.`);
    this.name = 'PageRenderError';
    if (cause !== undefined) (this as { cause?: unknown }).cause = cause;
  }
}

export function isPageRenderError(err: unknown): err is PageRenderError {
  return err instanceof PageRenderError || (!!err && typeof err === 'object' && (err as { code?: unknown }).code === 'PDF_PAGE_RENDER_FAILED');
}

const PT_PER_INCH = 72;
// PowerPoint refuses slides larger than 56 in on a side.
const MAX_SLIDE_INCHES = 56;
const MIN_SLIDE_INCHES = 1;
const FIXED_LAYOUTS: Record<Exclude<PptxSlideSize, 'page'>, { name: string; width: number; height: number }> = {
  '16:9': { name: 'LAYOUT_WIDE', width: 13.333, height: 7.5 },
  '4:3': { name: 'LAYOUT_4x3', width: 10, height: 7.5 },
};

function pageSizeInches(page: PDFPageProxy): { width: number; height: number } {
  // getViewport applies /Rotate and the page boxes, so a rotated page reports its displayed size.
  const viewport = page.getViewport({ scale: 1 });
  return { width: viewport.width / PT_PER_INCH, height: viewport.height / PT_PER_INCH };
}

function slideSizeForPage(size: { width: number; height: number }): { width: number; height: number } {
  const longest = Math.max(size.width, size.height);
  const shortest = Math.min(size.width, size.height);
  const scale = Math.min(MAX_SLIDE_INCHES / longest, 1) * Math.max(MIN_SLIDE_INCHES / shortest, 1);
  return { width: size.width * scale, height: size.height * scale };
}

/**
 * Rasterise a page to a JPEG data URL. The longest side is bounded so a tall or huge page
 * cannot exhaust canvas memory, and JPEG keeps photo-heavy decks ~10x smaller than PNG.
 */
async function renderPageToJpeg(page: PDFPageProxy, maxPx: number, quality: number): Promise<string> {
  const base = page.getViewport({ scale: 1 });
  const scale = maxPx / Math.max(base.width, base.height);
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(viewport.width));
  canvas.height = Math.max(1, Math.round(viewport.height));
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Could not get canvas context');
  try {
    // JPEG has no alpha channel: give transparent areas a paper-white background.
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: context, viewport }).promise;
    return canvas.toDataURL('image/jpeg', quality);
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

/**
 * Convert PDF pages to a PPTX deck: one picture slide per page, the slide sized like the page
 * (or a fixed 16:9 / 4:3 canvas with the page contain-fitted and centred).
 */
export async function pdfToPptx(file: File, options: PdfToPptxOptions = {}): Promise<Uint8Array> {
  const { pageRange, slideSize = 'page', imageQuality = 0.85, maxImagePx = 2000 } = options;

  const pptxModule = await import('pptxgenjs');
  const PptxGenJS: any = (pptxModule as any).default?.default || (pptxModule as any).default || pptxModule;

  const pdfDoc = await loadPdfDocument(file);
  try {
    const totalPages = pdfDoc.numPages;
    const pagesToConvert = isAllPages(pageRange)
      ? Array.from({ length: totalPages }, (_, i) => i + 1)
      : Array.from(new Set(parsePageRanges(pageRange, totalPages, { openRanges: false }).map((i) => i + 1))).sort((a, b) => a - b);

    const pptx = new PptxGenJS();
    let slide: { width: number; height: number };
    if (slideSize === 'page') {
      slide = slideSizeForPage(pageSizeInches(await pdfDoc.getPage(pagesToConvert[0])));
      pptx.defineLayout({ name: 'PDF_PAGE', width: slide.width, height: slide.height });
      pptx.layout = 'PDF_PAGE';
    } else {
      const fixed = FIXED_LAYOUTS[slideSize];
      pptx.layout = fixed.name;
      slide = { width: fixed.width, height: fixed.height };
    }

    for (const pageNumber of pagesToConvert) {
      const page = await pdfDoc.getPage(pageNumber);
      const size = pageSizeInches(page);
      let dataUrl: string;
      try {
        dataUrl = await renderPageToJpeg(page, maxImagePx, imageQuality);
      } catch (err) {
        throw new PageRenderError(pageNumber, err);
      } finally {
        page.cleanup();
      }
      // Contain-fit: pages that differ from the slide keep their proportions and are centred.
      const fit = Math.min(slide.width / size.width, slide.height / size.height);
      const w = size.width * fit;
      const h = size.height * fit;
      pptx.addSlide().addImage({ data: dataUrl, x: (slide.width - w) / 2, y: (slide.height - h) / 2, w, h });
    }

    // 'uint8array' goes straight to a typed array; 'array' made JSZip build a JS Array with one
    // element per byte, which V8 refuses beyond ~130 MB ("Invalid array length").
    const out: unknown = await pptx.write({ outputType: 'uint8array' });
    if (out instanceof Uint8Array) return out;
    if (out instanceof ArrayBuffer) return new Uint8Array(out);
    throw new Error('Failed to generate the PPTX file.');
  } finally {
    await pdfDoc.destroy();
  }
}

/**
 * Download PowerPoint file
 */
export function downloadPptx(pptxBytes: Uint8Array, filename: string): void {
  const blob = new Blob([pptxBytes as BlobPart], {
    type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename.endsWith('.pptx') ? filename : `${filename}.pptx`;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
