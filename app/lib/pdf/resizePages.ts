import { PDFArray, PDFDict, PDFName, PDFNumber, PDFRef, type PDFDocument } from 'pdf-lib';
import { loadPdfLib } from './pdfErrors';
import { isAllPages, parsePageRanges } from './pageRange';
import { getVisibleBox } from './pageGeometry';

export type ResizePreset = 'A4' | 'A3' | 'A5' | 'Letter' | 'Legal' | 'Tabloid' | 'custom';

/** Which way round the target sheet goes. 'auto' follows the source page (landscape stays landscape). */
export type ResizeOrientation = 'auto' | 'portrait' | 'landscape';

export interface ResizeOptions {
  pageSize?: ResizePreset;
  /** Required for pageSize 'custom'; width/height in points. */
  customSize?: { width: number; height: number };
  pageRange?: string;
  /** Scale the page content (and annotations) proportionally to fit the new sheet (default true). */
  scaleContent?: boolean;
  /** Default 'auto' for presets; a custom size is used exactly as typed unless an orientation is forced. */
  orientation?: ResizeOrientation;
}

/** Preset sheet sizes in points, portrait. */
export const PAGE_SIZES: Readonly<Record<Exclude<ResizePreset, 'custom'>, { width: number; height: number }>> = {
  A4: { width: 595, height: 842 },
  A3: { width: 842, height: 1191 },
  A5: { width: 420, height: 595 },
  Letter: { width: 612, height: 792 },
  Legal: { width: 612, height: 1008 },
  Tabloid: { width: 792, height: 1224 },
};

/** PDF 32000 implementation limits for a page dimension, in points (3 pt .. 200 in). */
export const MIN_PAGE_SIZE_PT = 3;
export const MAX_PAGE_SIZE_PT = 14400;

/** Thrown for an unusable target size before the document is touched. */
export class ResizeSizeError extends Error {
  readonly code: 'SIZE_INVALID' | 'SIZE_OUT_OF_RANGE' | 'PRESET_UNKNOWN';

  constructor(code: ResizeSizeError['code'], message: string) {
    super(message);
    this.name = 'ResizeSizeError';
    this.code = code;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

function resolveTargetSize(options: ResizeOptions): { width: number; height: number; isCustom: boolean } {
  const { pageSize = 'A4', customSize } = options;
  if (pageSize === 'custom') {
    const width = customSize?.width;
    const height = customSize?.height;
    if (width === undefined || height === undefined || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
      throw new ResizeSizeError('SIZE_INVALID', 'Enter a valid page width and height greater than 0 for the custom size.');
    }
    if (width < MIN_PAGE_SIZE_PT || height < MIN_PAGE_SIZE_PT || width > MAX_PAGE_SIZE_PT || height > MAX_PAGE_SIZE_PT) {
      throw new ResizeSizeError(
        'SIZE_OUT_OF_RANGE',
        `The custom page size must be between ${MIN_PAGE_SIZE_PT} pt (1 mm) and ${MAX_PAGE_SIZE_PT} pt (5080 mm) in width and height.`,
      );
    }
    return { width, height, isCustom: true };
  }
  const size = PAGE_SIZES[pageSize];
  if (!size) throw new ResizeSizeError('PRESET_UNKNOWN', `Unknown page size preset: ${String(pageSize)}`);
  return { ...size, isCustom: false };
}

/**
 * Resize PDF pages to a preset or custom sheet. The visible page (CropBox ∩ MediaBox) is scaled
 * proportionally onto the new sheet and centred; annotations, form widgets and internal link
 * destinations follow the content. Pages keep their /Rotate, and for presets the sheet is turned
 * to match the source page's orientation unless the caller forces one.
 */
export async function resizePages(file: File, options: ResizeOptions = {}): Promise<Uint8Array> {
  const { pageRange, scaleContent = true, orientation = 'auto' } = options;
  const target = resolveTargetSize(options);

  const pdfDoc = await loadPdfLib(file, { updateMetadata: false });
  const totalPages = pdfDoc.getPageCount();

  const pagesToResize = isAllPages(pageRange)
    ? Array.from({ length: totalPages }, (_, i) => i)
    : parsePageRanges(pageRange, totalPages);

  const scales = new Map<PDFRef, number>();

  for (const pageIndex of pagesToResize) {
    const page = pdfDoc.getPage(pageIndex);
    const vis = getVisibleBox(page);

    // Orientation is decided on the unrotated visible box: a landscape MediaBox stored with
    // /Rotate 90 is displayed portrait, and keeping the sheet landscape keeps it displayed portrait.
    let { width: tw, height: th } = target;
    const wantLandscape =
      orientation === 'landscape' ? true : orientation === 'portrait' ? false : target.isCustom ? tw > th : vis.width > vis.height;
    if (wantLandscape !== tw > th && !(tw === th)) [tw, th] = [th, tw];

    let s = 1;
    if (scaleContent) {
      s = Math.min(tw / vis.width, th / vis.height);
      page.scaleContent(s, s);
      page.scaleAnnotations(s, s);
    }
    scales.set(page.ref, s);

    // Centre by moving the page boxes instead of translating content: annotations and link
    // destinations then only need the scale, never a shift.
    const x = vis.x * s - (tw - vis.width * s) / 2;
    const y = vis.y * s - (th - vis.height * s) / 2;
    page.setMediaBox(x, y, tw, th);
    page.setCropBox(x, y, tw, th);
    for (const key of ['BleedBox', 'TrimBox', 'ArtBox']) page.node.delete(PDFName.of(key));
  }

  if (scaleContent) rescaleDestinations(pdfDoc, scales);

  return pdfDoc.save();
}

/* ------------------------------------------------------------------------------------------ */
/* Link / outline destinations: [page /XYZ left top zoom] etc. point into user space, so they    */
/* must follow the content scale of their target page.                                          */
/* ------------------------------------------------------------------------------------------ */

const DEST_COORD_SLOTS: Record<string, number[]> = {
  XYZ: [2, 3],
  FitH: [2],
  FitV: [2],
  FitR: [2, 3, 4, 5],
  FitBH: [2],
  FitBV: [2],
};

function rescaleDestinations(doc: PDFDocument, scales: Map<PDFRef, number>): void {
  const ctx = doc.context;
  const seenArrays = new Set<PDFArray>();
  const seenDicts = new Set<PDFDict>();

  const scaleDest = (dest: unknown): void => {
    const arr = dest instanceof PDFRef ? ctx.lookup(dest) : dest;
    if (!(arr instanceof PDFArray) || seenArrays.has(arr) || arr.size() < 2) return;
    seenArrays.add(arr);
    const pageRef = arr.get(0);
    const fit = arr.get(1);
    if (!(pageRef instanceof PDFRef) || !(fit instanceof PDFName)) return;
    const s = scales.get(pageRef);
    if (s === undefined || s === 1) return;
    for (const slot of DEST_COORD_SLOTS[fit.decodeText()] ?? []) {
      const n = arr.lookup(slot);
      if (n instanceof PDFNumber) arr.set(slot, PDFNumber.of(n.asNumber() * s));
    }
  };

  // A destination holder: a dict with /Dest, an action (/A or /OpenAction) with /S /GoTo and /D,
  // or a bare destination array.
  const scaleHolder = (holder: unknown): void => {
    const obj = holder instanceof PDFRef ? ctx.lookup(holder) : holder;
    if (obj instanceof PDFArray) return scaleDest(obj);
    if (!(obj instanceof PDFDict) || seenDicts.has(obj)) return;
    seenDicts.add(obj);
    scaleDest(obj.get(PDFName.of('Dest')));
    const d = obj.get(PDFName.of('D'));
    if (d !== undefined) scaleDest(d);
    const action = obj.get(PDFName.of('A'));
    if (action !== undefined) scaleHolder(action);
    const next = obj.get(PDFName.of('Next'));
    if (next !== undefined) scaleHolder(next);
  };

  for (const page of doc.getPages()) {
    const annots = page.node.Annots();
    if (!annots) continue;
    for (let i = 0; i < annots.size(); i++) scaleHolder(annots.get(i));
  }

  // Outline tree (First/Next siblings), guarded against cycles by seenDicts.
  const walkOutline = (itemRef: unknown): void => {
    let item = itemRef instanceof PDFRef ? ctx.lookup(itemRef) : itemRef;
    let guard = 0;
    while (item instanceof PDFDict && !seenDicts.has(item) && guard++ < 100000) {
      scaleHolder(item);
      const first = item.get(PDFName.of('First'));
      if (first !== undefined) walkOutline(first);
      const next = item.get(PDFName.of('Next'));
      item = next instanceof PDFRef ? ctx.lookup(next) : next;
    }
  };
  const outlines = doc.catalog.lookupMaybe(PDFName.of('Outlines'), PDFDict);
  if (outlines) walkOutline(outlines.get(PDFName.of('First')));

  const dests = doc.catalog.lookupMaybe(PDFName.of('Dests'), PDFDict);
  if (dests) for (const [, value] of dests.entries()) scaleHolder(value);

  // /Names /Dests name tree: Kids recursion, Names = [key value key value ...].
  const walkNameTree = (nodeRef: unknown): void => {
    const node = nodeRef instanceof PDFRef ? ctx.lookup(nodeRef) : nodeRef;
    if (!(node instanceof PDFDict) || seenDicts.has(node)) return;
    seenDicts.add(node);
    const kids = node.lookupMaybe(PDFName.of('Kids'), PDFArray);
    if (kids) for (let i = 0; i < kids.size(); i++) walkNameTree(kids.get(i));
    const names = node.lookupMaybe(PDFName.of('Names'), PDFArray);
    if (names) for (let i = 1; i < names.size(); i += 2) scaleHolder(names.get(i));
  };
  const nameDict = doc.catalog.lookupMaybe(PDFName.of('Names'), PDFDict);
  const destTree = nameDict?.get(PDFName.of('Dests'));
  if (destTree !== undefined) walkNameTree(destTree);

  const openAction = doc.catalog.get(PDFName.of('OpenAction'));
  if (openAction !== undefined) scaleHolder(openAction);
}

/**
 * Download resized PDF
 */
export function downloadResizedPdf(pdfBytes: Uint8Array, filename: string): void {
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
