/**
 * Shared "turn PDF pages into images" helper (browser only: needs <canvas>).
 *
 * Several tools must throw away the vector content of a page and keep only what the user SEES:
 * grayscale / invert colours (pixel transforms), redaction (black boxes burnt into an image),
 * flatten-to-image, ... They all share the same three hard parts, solved once here:
 *
 *   1. the page is rendered with pdf.js exactly as the viewer shows it (CropBox, /Rotate, annotation
 *      appearance streams, form-field values), at a chosen DPI;
 *   2. the image goes back into the SAME pdf-lib document, in place, so document-level structures
 *      (outlines, metadata, named destinations, attachments, pages that were not selected) survive;
 *   3. the page geometry is rebuilt around the image: the new MediaBox is the displayed size in
 *      points, /Rotate is 0 and the CropBox is gone (the image already is the displayed, rotated
 *      page), and /Link annotations are re-mapped into that new user space so they keep working.
 *
 * `content: 'keep'` is the variant used by the colour tools: the original content stays UNDER the
 * opaque image (the "text under page image" construction of OCR'd scans), the page boxes and
 * rotation are left alone, and text therefore remains selectable and searchable while the reader
 * sees only the image.
 *
 * Page objects that are listed more than once in the page tree (what the Duplicate Pages tool
 * emits) are processed once, so "Duplicate Pages -> Invert Colours" cannot double-invert.
 */
import {
  PDFArray,
  PDFDict,
  PDFName,
  PDFNumber,
  PDFRef,
  concatTransformationMatrix,
  degrees,
  drawObject,
  popGraphicsState,
  pushGraphicsState,
  type PDFDocument,
  type PDFPage,
} from 'pdf-lib';
import type { PDFDocumentProxy } from 'pdfjs-dist/types/src/display/api';
import { PdfToolError, loadPdfLib, toPdfBytes } from './pdfErrors';
import { openPdfjsDocument } from './pdfjsLoader';
import { getPageView, pdfToViewPoint, viewObjectMatrix, type PageView, type PdfRect } from './pageGeometry';
import { pruneUnreachableObjects } from './pageOps';

export type RasterFormat = 'jpeg' | 'png';
export type RasterColorSpace = 'rgb' | 'gray';
export type RasterTransform = (
  ctx: CanvasRenderingContext2D,
  canvas: HTMLCanvasElement,
  pageIndex: number,
) => void | Promise<void>;

export interface RasterizePagesOptions {
  /** 0-based indices of the pages to rasterise (default: every page). Order and repeats are ignored. */
  pages?: number[];
  /** Render scale (1 = 72 DPI). Takes precedence over `dpi`. */
  scale?: number;
  /** Output resolution in dots per inch (default 150). */
  dpi?: number;
  /** 'jpeg' (default, lossy, small) or 'png' (lossless Flate-compressed pixels, no PNG container). */
  format?: RasterFormat;
  /** JPEG quality 0..1 (default 0.9). Ignored for 'png'. */
  quality?: number;
  /**
   * 'gray' stores one 8-bit channel in /DeviceGray instead of RGB. Only applied to the lossless
   * 'png' format: a <canvas> cannot encode single-channel JPEGs, so 'jpeg' + 'gray' stores an RGB
   * JPEG whose pixels are neutral (R = G = B).
   */
  colorSpace?: RasterColorSpace;
  /** Called after each page has been rendered, before it is encoded: pixel ops, overlays, ... */
  transform?: RasterTransform;
  /** 'links' (default) keeps /Link annotations (re-mapped to the new geometry); 'none' drops all. */
  keepAnnotations?: 'links' | 'none';
  /**
   * 'replace' (default): the image IS the page (new MediaBox = displayed size, /Rotate 0, CropBox
   * removed, old content and resources gone). 'keep': the image is drawn on top of the untouched
   * original content so text stays selectable; boxes and rotation are left as they were.
   */
  content?: 'replace' | 'keep';
  onProgress?: (done: number, total: number) => void;
}

export const DEFAULT_RASTER_DPI = 150;
/** Upper bound for one rendered page (pixels): keeps the canvas + ImageData copy well under ~130 MB. */
export const MAX_RASTER_PIXELS = 16_000_000;
const MIN_RASTER_SCALE = 0.1;

/* ------------------------------------------------------------------------------------------ */
/* Pure helpers (unit-tested in Node)                                                          */
/* ------------------------------------------------------------------------------------------ */

/**
 * Render scale for a page displayed at `viewWidth x viewHeight` points: `scale` wins over `dpi`
 * (default 150 DPI); the result is capped so the bitmap stays below MAX_RASTER_PIXELS and never
 * drops below MIN_RASTER_SCALE.
 */
export function resolveRasterScale(
  opts: Pick<RasterizePagesOptions, 'scale' | 'dpi'>,
  viewWidth: number,
  viewHeight: number,
): number {
  let scale =
    typeof opts.scale === 'number' && Number.isFinite(opts.scale) && opts.scale > 0
      ? opts.scale
      : (typeof opts.dpi === 'number' && Number.isFinite(opts.dpi) && opts.dpi > 0 ? opts.dpi : DEFAULT_RASTER_DPI) / 72;
  const area = Math.max(1, viewWidth) * Math.max(1, viewHeight);
  const cap = Math.sqrt(MAX_RASTER_PIXELS / area);
  if (scale > cap) scale = cap;
  return Math.max(MIN_RASTER_SCALE, scale);
}

/** De-duplicated, ascending 0-based page indices; anything outside 0..pageCount-1 is an error. */
export function resolvePageIndices(pages: number[] | undefined, pageCount: number): number[] {
  if (pageCount < 1) throw new PdfToolError('PDF_NO_PAGES');
  if (!pages) return Array.from({ length: pageCount }, (_, i) => i);
  const set = new Set<number>();
  for (const p of pages) {
    if (!Number.isInteger(p) || p < 0 || p >= pageCount) {
      throw new PdfToolError(
        'INVALID_PAGE_RANGE',
        `Page ${Number.isInteger(p) ? p + 1 : String(p)} does not exist: this PDF has ${pageCount} page${pageCount === 1 ? '' : 's'}.`,
      );
    }
    set.add(p);
  }
  return Array.from(set).sort((a, b) => a - b);
}

/**
 * Maps a point of the ORIGINAL user space into the user space of the rasterised page
 * (`content: 'replace'`): origin at the bottom-left of the displayed page, y up, no rotation.
 */
export function rasterPoint(view: PageView, x: number, y: number): { x: number; y: number } {
  const v = pdfToViewPoint(view, x, y);
  return { x: v.x, y: view.viewHeight - v.y };
}

/** Annotation /Rect of the original page -> /Rect on the rasterised page (normalised corners). */
export function rasterRect(view: PageView, rect: PdfRect): PdfRect {
  const a = rasterPoint(view, rect[0], rect[1]);
  const b = rasterPoint(view, rect[2], rect[3]);
  return [Math.min(a.x, b.x), Math.min(a.y, b.y), Math.max(a.x, b.x), Math.max(a.y, b.y)];
}

/**
 * Runs `fn` over the RGBA pixels of a canvas and writes them back. The common shape of every
 * pixel transform (grayscale, invert, ...): `fn` mutates `data` in place.
 */
export function mapCanvasPixels(
  ctx: CanvasRenderingContext2D,
  canvas: HTMLCanvasElement,
  fn: (data: Uint8ClampedArray, width: number, height: number) => void,
): void {
  const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
  fn(image.data, image.width, image.height);
  ctx.putImageData(image, 0, 0);
}

/* ------------------------------------------------------------------------------------------ */
/* Rendering + encoding (browser)                                                              */
/* ------------------------------------------------------------------------------------------ */

function makeCanvas(): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Could not get canvas context');
  return { canvas, ctx };
}

async function renderPage(
  pdf: PDFDocumentProxy,
  pageNumber: number,
  scale: number,
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
): Promise<{ width: number; height: number }> {
  const page = await pdf.getPage(pageNumber);
  try {
    // No explicit rotation: pdf.js applies /Rotate and the CropBox itself, i.e. we get the page
    // exactly as displayed. pdf.js also paints the white paper background.
    const viewport = page.getViewport({ scale });
    const width = Math.max(1, Math.round(viewport.width));
    const height = Math.max(1, Math.round(viewport.height));
    canvas.width = width;
    canvas.height = height;
    await page.render({ canvasContext: ctx, viewport }).promise;
    return { width, height };
  } finally {
    page.cleanup();
  }
}

function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('Canvas encoding failed'))),
      type,
      quality,
    );
  });
}

async function encodeCanvas(
  doc: PDFDocument,
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  format: RasterFormat,
  quality: number,
  colorSpace: RasterColorSpace,
): Promise<PDFRef> {
  if (format === 'jpeg') {
    const blob = await canvasToBlob(canvas, 'image/jpeg', quality);
    const image = await doc.embedJpg(await blob.arrayBuffer());
    await image.embed();
    return image.ref;
  }
  // Lossless: the raw samples, Flate-compressed (what a PNG would hold, minus the container).
  const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const channels = colorSpace === 'gray' ? 1 : 3;
  const samples = new Uint8Array(width * height * channels);
  if (channels === 1) {
    for (let i = 0, j = 0; i < data.length; i += 4, j++) samples[j] = data[i];
  } else {
    for (let i = 0, j = 0; i < data.length; i += 4, j += 3) {
      samples[j] = data[i];
      samples[j + 1] = data[i + 1];
      samples[j + 2] = data[i + 2];
    }
  }
  const stream = doc.context.flateStream(samples, {
    Type: 'XObject',
    Subtype: 'Image',
    Width: width,
    Height: height,
    ColorSpace: channels === 1 ? 'DeviceGray' : 'DeviceRGB',
    BitsPerComponent: 8,
  });
  return doc.context.register(stream);
}

/* ------------------------------------------------------------------------------------------ */
/* Putting the image back into the page                                                        */
/* ------------------------------------------------------------------------------------------ */

const PAGE_BOXES = ['CropBox', 'BleedBox', 'TrimBox', 'ArtBox'] as const;

function replacePageWithImage(doc: PDFDocument, page: PDFPage, view: PageView, imageRef: PDFRef): void {
  const { context } = doc;
  const { viewWidth: w, viewHeight: h } = view;
  const node = page.node;
  node.set(PDFName.of('MediaBox'), context.obj([0, 0, w, h]));
  for (const box of PAGE_BOXES) {
    node.delete(PDFName.of(box));
    // A box inherited from an ancestor /Pages node would still clip the new page.
    if (node.getInheritableAttribute(PDFName.of(box))) node.set(PDFName.of(box), context.obj([0, 0, w, h]));
  }
  page.setRotation(degrees(0));
  node.delete(PDFName.of('Group'));
  const name = PDFName.of('Im0');
  node.set(PDFName.of('Resources'), context.obj({ XObject: { Im0: imageRef } }));
  const content = context.contentStream([
    pushGraphicsState(),
    concatTransformationMatrix(w, 0, 0, h, 0, 0),
    drawObject(name),
    popGraphicsState(),
  ]);
  node.set(PDFName.of('Contents'), context.register(content));
}

function drawImageOverPage(page: PDFPage, view: PageView, imageRef: PDFRef): void {
  const name = page.node.newXObject('Raster', imageRef);
  // Image in its own frame (bottom-left origin, y up, view-sized) -> user space, upright on screen
  // whatever /Rotate and the CropBox origin are.
  const m = viewObjectMatrix(view, { x: 0, y: 0, width: view.viewWidth, height: view.viewHeight });
  page.pushOperators(
    pushGraphicsState(),
    concatTransformationMatrix(...m),
    concatTransformationMatrix(view.viewWidth, 0, 0, view.viewHeight, 0, 0),
    drawObject(name),
    popGraphicsState(),
  );
}

function numberArray(doc: PDFDocument, arr: PDFArray | undefined): number[] | null {
  if (!arr) return null;
  const out: number[] = [];
  for (let i = 0; i < arr.size(); i++) {
    const n = doc.context.lookup(arr.get(i));
    if (!(n instanceof PDFNumber)) return null;
    out.push(n.asNumber());
  }
  return out;
}

/** Keeps only the wanted annotations; in 'replace' mode their rectangles follow the new geometry. */
function stripAnnotations(
  doc: PDFDocument,
  page: PDFPage,
  view: PageView,
  keep: 'links' | 'none',
  remap: boolean,
): void {
  const annots = page.node.Annots();
  if (!annots) return;
  if (keep === 'none') {
    page.node.delete(PDFName.of('Annots'));
    return;
  }
  const kept: Array<PDFRef | PDFDict> = [];
  for (let i = 0; i < annots.size(); i++) {
    const item = annots.get(i);
    const dict = doc.context.lookup(item);
    if (!(dict instanceof PDFDict)) continue;
    if (dict.get(PDFName.of('Subtype')) !== PDFName.of('Link')) continue;
    if (remap) {
      const rect = numberArray(doc, dict.lookupMaybe(PDFName.of('Rect'), PDFArray));
      if (rect && rect.length === 4) {
        dict.set(PDFName.of('Rect'), doc.context.obj(rasterRect(view, rect as PdfRect)));
      }
      const quads = numberArray(doc, dict.lookupMaybe(PDFName.of('QuadPoints'), PDFArray));
      if (quads && quads.length % 8 === 0) {
        const mapped: number[] = [];
        for (let q = 0; q < quads.length; q += 2) {
          const p = rasterPoint(view, quads[q], quads[q + 1]);
          mapped.push(p.x, p.y);
        }
        dict.set(PDFName.of('QuadPoints'), doc.context.obj(mapped));
      }
    }
    kept.push(item instanceof PDFRef ? item : dict);
  }
  if (kept.length === 0) page.node.delete(PDFName.of('Annots'));
  else page.node.set(PDFName.of('Annots'), doc.context.obj(kept));
}

/* ------------------------------------------------------------------------------------------ */
/* Public entry points                                                                         */
/* ------------------------------------------------------------------------------------------ */

/**
 * Renders the selected pages with pdf.js and replaces them by (or covers them with) the rendered
 * image, in place. Throws PdfToolError for empty / non-PDF / encrypted / corrupt input and for
 * page indices outside the document.
 */
export async function rasterizePages(
  input: File | Blob | Uint8Array | ArrayBuffer,
  opts: RasterizePagesOptions = {},
): Promise<Uint8Array> {
  const {
    format = 'jpeg',
    quality = 0.9,
    colorSpace = 'rgb',
    transform,
    keepAnnotations = 'links',
    content = 'replace',
    onProgress,
  } = opts;
  const bytes = await toPdfBytes(input);
  // pdf-lib first: it fails fast (and with the friendly message) on bad input, before pdf.js is even loaded.
  const doc = await loadPdfLib(bytes, { updateMetadata: false });
  const indices = resolvePageIndices(opts.pages, doc.getPageCount());
  const pdf = await openPdfjsDocument(bytes);
  try {
    if (pdf.numPages < doc.getPageCount()) throw new PdfToolError('PDF_CORRUPT');
    const pages = doc.getPages();
    const { canvas, ctx } = makeCanvas();
    const seen = new Set<string>();
    let done = 0;
    for (const index of indices) {
      const page = pages[index];
      const key = page.ref.toString();
      if (seen.has(key)) {
        onProgress?.(++done, indices.length);
        continue;
      }
      seen.add(key);
      const view = getPageView(page);
      const scale = resolveRasterScale(opts, view.viewWidth, view.viewHeight);
      await renderPage(pdf, index + 1, scale, canvas, ctx);
      if (transform) await transform(ctx, canvas, index);
      const imageRef = await encodeCanvas(doc, canvas, ctx, format, quality, colorSpace);
      if (content === 'keep') drawImageOverPage(page, view, imageRef);
      else replacePageWithImage(doc, page, view, imageRef);
      stripAnnotations(doc, page, view, keepAnnotations, content !== 'keep');
      onProgress?.(++done, indices.length);
    }
    // Release the bitmap before the (memory-hungry) save.
    canvas.width = 0;
    canvas.height = 0;
    // Form fields whose widgets were just burnt into the images would survive as invisible fields
    // and make viewers announce an interactive form; drop the form once no page keeps widgets.
    if (pages.every((p) => seen.has(p.ref.toString()))) doc.catalog.delete(PDFName.of('AcroForm'));
    pruneUnreachableObjects(doc);
    return await doc.save();
  } finally {
    await pdf.destroy();
  }
}

export interface PagePreviewOptions {
  /** 0-based page to show (default 0). */
  pageIndex?: number;
  /** Width of the preview bitmap in CSS pixels (default 320). */
  maxWidth?: number;
  transform?: RasterTransform;
}

export interface PagePreview {
  /** data: URL of the page as it is. */
  before: string;
  /** data: URL of the page after `transform` (equal to `before` when no transform was given). */
  after: string;
  width: number;
  height: number;
}

/**
 * Small before/after preview of one page for the settings cards: the page rendered as-is and
 * again after `transform`, both as data: URLs. Shares every rendering decision with
 * rasterizePages, so what the preview shows is what the output will contain.
 */
export async function renderPagePreview(
  input: File | Blob | Uint8Array | ArrayBuffer,
  opts: PagePreviewOptions = {},
): Promise<PagePreview> {
  const { pageIndex = 0, maxWidth = 320, transform } = opts;
  const bytes = await toPdfBytes(input);
  const pdf = await openPdfjsDocument(bytes);
  try {
    if (pageIndex < 0 || pageIndex >= pdf.numPages) throw new PdfToolError('INVALID_PAGE_RANGE');
    const probe = await pdf.getPage(pageIndex + 1);
    const base = probe.getViewport({ scale: 1 });
    probe.cleanup();
    const scale = Math.min(2, Math.max(MIN_RASTER_SCALE, maxWidth / Math.max(1, base.width)));
    const { canvas, ctx } = makeCanvas();
    const { width, height } = await renderPage(pdf, pageIndex + 1, scale, canvas, ctx);
    const before = canvas.toDataURL('image/jpeg', 0.85);
    if (transform) await transform(ctx, canvas, pageIndex);
    const after = transform ? canvas.toDataURL('image/jpeg', 0.85) : before;
    canvas.width = 0;
    canvas.height = 0;
    return { before, after, width, height };
  } finally {
    await pdf.destroy();
  }
}
