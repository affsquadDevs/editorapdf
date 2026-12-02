import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFObject, PDFRef, degrees, rgb } from 'pdf-lib';
import {
  getPageView,
  normalizeBox,
  normalizedRectToView,
  normalizeViewRect,
  placeRectInView,
  viewRectToPdfRect,
  type PageView,
  type PdfRect,
  type ViewRect,
} from './pageGeometry';
import { loadPdfLib, toPdfBytes } from './pdfErrors';
import { pruneUnreachableObjects } from './pageOps';
import { getPdfjs, openPdfjsDocument } from './pdfjsLoader';

export interface RedactionArea {
  pageNumber: number; // 1-based
  x: number; // Normalized 0-1 (left position, in the displayed page)
  y: number; // Normalized 0-1 (top position, screen coordinates)
  width: number; // Normalized 0-1
  height: number; // Normalized 0-1
}

/** Bitmap of one page with the redaction boxes already painted black. */
export interface RasterizedPage {
  data: Uint8Array;
  format: 'png' | 'jpeg';
  width: number;
  height: number;
}

export interface RasterizeRequest {
  /** 0-based page index. */
  pageIndex: number;
  /** Boxes to paint solid black, in view points (displayed page, top-left origin, y down). */
  boxes: ViewRect[];
  /** Pixels per view point. */
  scale: number;
  viewWidth: number;
  viewHeight: number;
}

export interface PageRasterizer {
  render(req: RasterizeRequest): Promise<RasterizedPage>;
  close?(): Promise<void> | void;
}

export type RasterizerFactory = (bytes: Uint8Array) => Promise<PageRasterizer>;

export interface RedactPdfOptions {
  file: File | Blob | ArrayBuffer | Uint8Array;
  redactions: RedactionArea[];
  /** Renders pages to bitmaps. Defaults to pdf.js on a canvas (browser only). */
  rasterizer?: RasterizerFactory;
  /** Resolution of the rasterised pages (default 200). */
  dpi?: number;
}

export type RedactErrorCode = 'REDACT_NO_AREAS' | 'REDACT_AREAS_OUT_OF_RANGE';

const REDACT_MESSAGES: Record<RedactErrorCode, string> = {
  REDACT_NO_AREAS: 'No redaction areas specified. Select at least one area to black out.',
  REDACT_AREAS_OUT_OF_RANGE: 'Some of the selected areas are on pages this PDF does not have. Please select the areas again.',
};

export class RedactError extends Error {
  readonly code: RedactErrorCode;
  constructor(code: RedactErrorCode) {
    super(REDACT_MESSAGES[code]);
    this.name = 'RedactError';
    this.code = code;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/** `instanceof` is unreliable across bundles, so also accept the duck-typed shape. */
export function isRedactError(err: unknown): err is RedactError {
  if (err instanceof RedactError) return true;
  return !!err && typeof err === 'object' && (err as { name?: unknown }).name === 'RedactError' && typeof (err as { code?: unknown }).code === 'string';
}

export const REDACT_DPI = 200;
/** Canvas area cap (iOS Safari refuses larger canvases). */
export const REDACT_MAX_PIXELS = 16_000_000;

const N = (name: string) => PDFName.of(name);

/** Pixels per point for a page of the given displayed size: `dpi`, reduced so the bitmap stays under the canvas cap. */
export function redactionScale(viewWidth: number, viewHeight: number, dpi = REDACT_DPI): number {
  const wanted = dpi / 72;
  const area = Math.max(1, viewWidth * viewHeight);
  return Math.min(wanted, Math.sqrt(REDACT_MAX_PIXELS / area));
}

/** The box in view points (displayed page, top-left origin), clamped to the page. */
export function redactionBoxToView(view: PageView, area: RedactionArea): ViewRect {
  const r = normalizeViewRect(normalizedRectToView(view, { x: area.x, y: area.y, width: area.width, height: area.height }));
  const x0 = Math.max(0, Math.min(view.viewWidth, r.x));
  const y0 = Math.max(0, Math.min(view.viewHeight, r.y));
  const x1 = Math.max(0, Math.min(view.viewWidth, r.x + r.width));
  const y1 = Math.max(0, Math.min(view.viewHeight, r.y + r.height));
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/** The box in PDF user space (`/Rect` order), for the vector fill and the annotation hit-test. */
export function redactionBoxToPdfRect(view: PageView, area: RedactionArea): PdfRect {
  return viewRectToPdfRect(view, redactionBoxToView(view, area));
}

/** True when the (normalised) rectangles overlap by more than a hairline. */
export function rectsIntersect(a: PdfRect, b: PdfRect, epsilon = 0.01): boolean {
  const ax0 = Math.min(a[0], a[2]), ax1 = Math.max(a[0], a[2]);
  const ay0 = Math.min(a[1], a[3]), ay1 = Math.max(a[1], a[3]);
  const bx0 = Math.min(b[0], b[2]), bx1 = Math.max(b[0], b[2]);
  const by0 = Math.min(b[1], b[3]), by1 = Math.max(b[1], b[3]);
  return Math.min(ax1, bx1) - Math.max(ax0, bx0) > epsilon && Math.min(ay1, by1) - Math.max(ay0, by0) > epsilon;
}

// ---------------------------------------------------------------------------------------------
// Default rasterizer: pdf.js on a canvas (browser)
// ---------------------------------------------------------------------------------------------

const JPEG_QUALITY = 0.92;

async function createCanvasRasterizer(bytes: Uint8Array): Promise<PageRasterizer> {
  if (typeof document === 'undefined') {
    throw new Error('Redaction needs a browser canvas to rasterise pages.');
  }
  const pdfjs = await getPdfjs();
  const doc = await openPdfjsDocument(bytes);
  return {
    async render(req) {
      const page = await doc.getPage(req.pageIndex + 1);
      const viewport = page.getViewport({ scale: req.scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.ceil(viewport.width));
      canvas.height = Math.max(1, Math.ceil(viewport.height));
      const g = canvas.getContext('2d');
      if (!g) throw new Error('Could not get canvas context');
      g.fillStyle = '#fff';
      g.fillRect(0, 0, canvas.width, canvas.height);
      // Annotations are not baked into the bitmap: the ones under a box are deleted, the others stay
      // live annotations on top of the image.
      await page.render({ canvasContext: g, viewport, annotationMode: pdfjs.AnnotationMode.DISABLE }).promise;
      g.fillStyle = '#000';
      for (const b of req.boxes) {
        // One extra pixel on every side swallows anti-aliased glyph edges at the box border.
        const x = Math.floor(b.x * req.scale) - 1;
        const y = Math.floor(b.y * req.scale) - 1;
        const w = Math.ceil((b.x + b.width) * req.scale) - x + 1;
        const h = Math.ceil((b.y + b.height) * req.scale) - y + 1;
        g.fillRect(x, y, w, h);
      }
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', JPEG_QUALITY));
      if (!blob) throw new Error('Could not encode the rasterised page');
      const data = new Uint8Array(await blob.arrayBuffer());
      canvas.width = 0;
      canvas.height = 0;
      return { data, format: 'jpeg', width: viewport.width, height: viewport.height };
    },
    close: () => doc.destroy().then(() => undefined),
  };
}

// ---------------------------------------------------------------------------------------------
// Annotation / form clean-up
// ---------------------------------------------------------------------------------------------

function lookupDict(doc: PDFDocument, obj: PDFObject | undefined): PDFDict | null {
  const v = obj instanceof PDFRef ? doc.context.lookup(obj) : obj;
  return v instanceof PDFDict ? v : null;
}

function annotRect(doc: PDFDocument, annot: PDFDict): PdfRect | null {
  const raw = annot.get(N('Rect'));
  const arr = raw instanceof PDFRef ? doc.context.lookup(raw) : raw;
  if (!(arr instanceof PDFArray) || arr.size() < 4) return null;
  const nums = arr.asArray().slice(0, 4).map((n) => {
    const v = n instanceof PDFRef ? doc.context.lookup(n) : n;
    return v instanceof PDFNumber ? v.asNumber() : NaN;
  });
  const box = normalizeBox(nums as PdfRect);
  return box ? [box.x, box.y, box.x + box.width, box.y + box.height] : null;
}

/** Terminal form field a widget belongs to (the widget itself when field and widget are merged). */
function fieldOfWidget(doc: PDFDocument, widgetRef: PDFObject, widget: PDFDict): { ref: PDFObject; dict: PDFDict } {
  if (widget.has(N('T')) || widget.has(N('FT'))) return { ref: widgetRef, dict: widget };
  const parentRef = widget.get(N('Parent'));
  const parent = lookupDict(doc, parentRef);
  if (parent && parentRef) return { ref: parentRef, dict: parent };
  return { ref: widgetRef, dict: widget };
}

function refsOf(doc: PDFDocument, obj: PDFObject | undefined): PDFObject[] {
  const v = obj instanceof PDFRef ? doc.context.lookup(obj) : obj;
  return v instanceof PDFArray ? v.asArray() : [];
}

function removeFromArray(doc: PDFDocument, holder: PDFDict, key: string, target: PDFObject): void {
  const arr = holder.get(N(key));
  const v = arr instanceof PDFRef ? doc.context.lookup(arr) : arr;
  if (!(v instanceof PDFArray)) return;
  const kept = v.asArray().filter((r) => r !== target);
  if (kept.length !== v.size()) holder.set(N(key), doc.context.obj(kept));
}

/**
 * Removes a terminal field: every widget of it from every page, the field from its parent / the
 * AcroForm, parents that became childless, and the field from the calculation order.
 */
function removeField(doc: PDFDocument, field: { ref: PDFObject; dict: PDFDict }): void {
  const kids = refsOf(doc, field.dict.get(N('Kids')));
  const widgetRefs = kids.length > 0 ? kids : [field.ref];
  for (const page of doc.getPages()) {
    for (const ref of widgetRefs) removeFromArray(doc, page.node, 'Annots', ref);
  }
  const acroForm = lookupDict(doc, doc.catalog.get(N('AcroForm')));
  let current = field;
  for (let depth = 0; depth < 64; depth++) {
    const parentRef = current.dict.get(N('Parent'));
    const parent = lookupDict(doc, parentRef);
    if (parent && parentRef) {
      removeFromArray(doc, parent, 'Kids', current.ref);
      if (refsOf(doc, parent.get(N('Kids'))).length > 0) break;
      current = { ref: parentRef, dict: parent };
      continue;
    }
    if (acroForm) removeFromArray(doc, acroForm, 'Fields', current.ref);
    break;
  }
  if (acroForm) removeFromArray(doc, acroForm, 'CO', field.ref);
}

/** Drops every annotation (and the form field behind a widget) whose /Rect intersects a redaction box. */
function removeIntersectingAnnotations(doc: PDFDocument, page: PDFDict, rects: PdfRect[]): void {
  const annotsRaw = page.get(N('Annots'));
  const annots = annotsRaw instanceof PDFRef ? doc.context.lookup(annotsRaw) : annotsRaw;
  if (!(annots instanceof PDFArray)) return;
  const removed = new Set<PDFObject>();
  const widgets: Array<{ ref: PDFObject; dict: PDFDict }> = [];
  for (const ref of annots.asArray()) {
    const dict = lookupDict(doc, ref);
    if (!dict) continue;
    const rect = annotRect(doc, dict);
    if (!rect || !rects.some((r) => rectsIntersect(r, rect))) continue;
    removed.add(ref);
    if (dict.get(N('Subtype')) === N('Widget')) widgets.push({ ref, dict });
  }
  if (removed.size === 0) return;
  // Popups and replies of a removed markup annotation go with it.
  for (const ref of annots.asArray()) {
    const dict = lookupDict(doc, ref);
    if (!dict) continue;
    const parent = dict.get(N('Parent'));
    const irt = dict.get(N('IRT'));
    if ((parent && removed.has(parent)) || (irt && removed.has(irt))) removed.add(ref);
    const popup = dict.get(N('Popup'));
    if (popup && removed.has(ref) && popup instanceof PDFRef) removed.add(popup);
  }
  const kept = annots.asArray().filter((r) => !removed.has(r));
  if (kept.length === 0) page.delete(N('Annots'));
  else page.set(N('Annots'), doc.context.obj(kept));
  for (const w of widgets) removeField(doc, fieldOfWidget(doc, w.ref, w.dict));
}

// ---------------------------------------------------------------------------------------------
// Redaction
// ---------------------------------------------------------------------------------------------

/**
 * Permanently redacts the given areas. Every page that carries a redaction is rendered to a bitmap
 * with the boxes painted solid black, and its content (text, images, vector art, resources) is
 * replaced by that bitmap at the original page size; annotations under a box are deleted together
 * with their form fields. Pages without redactions are left untouched. Objects that became
 * unreachable are pruned so nothing survives in the saved bytes.
 */
export async function redactPdf(options: RedactPdfOptions): Promise<Uint8Array> {
  if (!options.redactions || options.redactions.length === 0) {
    throw new RedactError('REDACT_NO_AREAS');
  }

  const bytes = await toPdfBytes(options.file);
  const doc = await loadPdfLib(bytes, { updateMetadata: false });
  const totalPages = doc.getPageCount();

  const byPage = new Map<number, RedactionArea[]>();
  for (const area of options.redactions) {
    const n = Number(area.pageNumber);
    if (!Number.isInteger(n) || n < 1 || n > totalPages) throw new RedactError('REDACT_AREAS_OUT_OF_RANGE');
    const list = byPage.get(n) ?? [];
    list.push(area);
    byPage.set(n, list);
  }

  const rasterizer = await (options.rasterizer ?? createCanvasRasterizer)(bytes);
  try {
    const pageNumbers = Array.from(byPage.keys()).sort((a, b) => a - b);
    for (const pageNumber of pageNumbers) {
      const page = doc.getPage(pageNumber - 1);
      const view = getPageView(page);
      const areas = byPage.get(pageNumber) ?? [];
      const boxes = areas.map((a) => redactionBoxToView(view, a)).filter((b) => b.width > 0 && b.height > 0);
      const rects = boxes.map((b) => viewRectToPdfRect(view, b));
      const scale = redactionScale(view.viewWidth, view.viewHeight, options.dpi);

      const raster = await rasterizer.render({ pageIndex: pageNumber - 1, boxes, scale, viewWidth: view.viewWidth, viewHeight: view.viewHeight });
      const image = raster.format === 'png' ? await doc.embedPng(raster.data) : await doc.embedJpg(raster.data);

      // The original content, resources, structure links and thumbnail must not stay reachable.
      removeIntersectingAnnotations(doc, page.node, rects);
      const node = page.node;
      node.delete(N('Contents'));
      node.set(N('Resources'), doc.context.obj({}));
      for (const key of ['StructParents', 'Thumb', 'B', 'PieceInfo', 'Metadata']) node.delete(N(key));
      page.setRotation(degrees(view.rotation));

      const placement = placeRectInView(view, { x: 0, y: 0, width: view.viewWidth, height: view.viewHeight });
      page.drawImage(image, { x: placement.x, y: placement.y, width: placement.width, height: placement.height, rotate: placement.rotate });
      for (const [x1, y1, x2, y2] of rects) {
        page.drawRectangle({ x: x1, y: y1, width: x2 - x1, height: y2 - y1, color: rgb(0, 0, 0), borderWidth: 0 });
      }
    }
  } finally {
    await rasterizer.close?.();
  }

  // Tagged-PDF structure can carry the redacted text (ActualText / Alt) and points at content that no longer exists.
  doc.catalog.delete(N('StructTreeRoot'));
  doc.catalog.delete(N('MarkInfo'));

  pruneUnreachableObjects(doc);
  return doc.save({ useObjectStreams: false, addDefaultPage: false, updateFieldAppearances: false });
}

/**
 * Download redacted PDF
 */
export function downloadRedactedPdf(
  pdfBytes: Uint8Array,
  filename: string
): void {
  const blob = new Blob([pdfBytes as BlobPart], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
