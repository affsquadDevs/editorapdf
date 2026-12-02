import { rgb, type PDFDocument, type PDFFont, type PDFImage } from 'pdf-lib';
import { loadPdfLib } from './pdfErrors';
import { isAllPages, parsePageRanges } from './pageRange';
import {
  getPageView,
  placeCenteredTextInView,
  placeRectInView,
  rotatedExtent,
  type PageView,
} from './pageGeometry';
import { embedFontForText, sanitizeForFont, UnsupportedCharactersError } from './unicodeText';

export interface WatermarkConfig {
  id: string;
  type: 'text' | 'image';
  text?: string;
  imageFile?: File;
  imageDataUrl?: string;
  position: 'center' | 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right' | 'diagonal' | 'custom';
  customX?: number; // 0-1 from the left of the displayed page
  customY?: number; // 0-1 from the BOTTOM of the displayed page (what the preview's drag produces)
  opacity: number; // 0-100
  rotation: number; // degrees, CSS convention (positive = clockwise on screen), same as the preview
  fontSize?: number; // for text watermarks
  color?: { r: number; g: number; b: number }; // RGB 0-1
  scale?: number; // for image watermarks (0-1)
  pages?: number[]; // Specific pages to apply this watermark (1-based). If not set, applies to all pages
}

export interface WatermarkOptions {
  watermarks?: WatermarkConfig[]; // Array of watermarks to apply
  pageRange?: string; // Pages to apply watermark (default: all)
  // Legacy support for single watermark
  text?: string;
  image?: File;
  position?: 'center' | 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right' | 'diagonal';
  opacity?: number; // 0-1
  rotation?: number;
  fontSize?: number;
  color?: { r: number; g: number; b: number };
}

export type WatermarkErrorCode =
  | 'WATERMARK_NONE'
  | 'WATERMARK_NO_TEXT'
  | 'WATERMARK_NO_IMAGE'
  | 'WATERMARK_UNSUPPORTED_IMAGE'
  | 'WATERMARK_NO_PAGES';

/**
 * Validation failures the user can fix in the watermark editor. `index` is the 1-based number of
 * the offending watermark as the UI lists it; the UI maps `code` to a translated sentence.
 */
export class WatermarkError extends Error {
  readonly code: WatermarkErrorCode;
  readonly index?: number;

  constructor(code: WatermarkErrorCode, message: string, index?: number) {
    super(message);
    this.name = 'WatermarkError';
    this.code = code;
    this.index = index;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export function isWatermarkError(err: unknown): err is WatermarkError {
  return err instanceof Error && err.name === 'WatermarkError' && typeof (err as { code?: unknown }).code === 'string';
}

export const DEFAULT_WATERMARK_COLOR = { r: 0.7, g: 0.7, b: 0.7 };
export const DEFAULT_WATERMARK_FONT_SIZE = 48;
export const DEFAULT_WATERMARK_IMAGE_SCALE = 0.5;
/** Minimum distance (points) between a corner-preset watermark and the page edge. */
export const WATERMARK_CORNER_MARGIN = 10;

/** Centre of each preset as fractions of the displayed page: x from the left, y from the BOTTOM. */
export const WATERMARK_PRESET_ANCHORS: Record<Exclude<WatermarkConfig['position'], 'custom'>, { x: number; y: number }> = {
  center: { x: 0.5, y: 0.5 },
  diagonal: { x: 0.5, y: 0.5 },
  'top-left': { x: 0.1, y: 0.9 },
  'top-right': { x: 0.9, y: 0.9 },
  'bottom-left': { x: 0.1, y: 0.1 },
  'bottom-right': { x: 0.9, y: 0.1 },
};

const CORNER_PRESETS: ReadonlySet<WatermarkConfig['position']> = new Set<WatermarkConfig['position']>(['top-left', 'top-right', 'bottom-left', 'bottom-right']);

/** Normalised anchor of a watermark (x from the left, y from the bottom), custom positions included. */
export function watermarkAnchor(watermark: Pick<WatermarkConfig, 'position' | 'customX' | 'customY'>): { x: number; y: number } {
  if (watermark.position === 'custom' && watermark.customX !== undefined && watermark.customY !== undefined) {
    return { x: watermark.customX, y: watermark.customY };
  }
  return WATERMARK_PRESET_ANCHORS[watermark.position as Exclude<WatermarkConfig['position'], 'custom'>] ?? WATERMARK_PRESET_ANCHORS.center;
}

/**
 * Centre of a watermark in view points (top-left origin, y down) for a page displayed
 * `viewWidth` x `viewHeight`. `boxWidth`/`boxHeight` are the UNROTATED size of the mark in the
 * same units. The four corner presets are pulled inwards so the rotated bounding box stays on the
 * page (a mark that cannot fit is centred on that axis). The preview calls this with the measured
 * overlay size, the lib with the font/image metrics, so both agree.
 */
export function resolveWatermarkCentre(
  viewWidth: number,
  viewHeight: number,
  watermark: Pick<WatermarkConfig, 'position' | 'customX' | 'customY' | 'rotation'>,
  boxWidth: number,
  boxHeight: number,
  margin = WATERMARK_CORNER_MARGIN,
): { x: number; y: number } {
  const anchor = watermarkAnchor(watermark);
  let cx = anchor.x * viewWidth;
  let cy = (1 - anchor.y) * viewHeight;
  if (CORNER_PRESETS.has(watermark.position) && boxWidth > 0 && boxHeight > 0) {
    const ext = rotatedExtent(boxWidth, boxHeight, watermark.rotation ?? 0);
    cx = clampCentre(cx, ext.width, viewWidth, margin);
    cy = clampCentre(cy, ext.height, viewHeight, margin);
  }
  return { x: cx, y: cy };
}

function clampCentre(centre: number, extent: number, total: number, margin: number): number {
  const half = extent / 2;
  if (extent + 2 * margin > total) return total / 2;
  return Math.min(Math.max(centre, half + margin), total - half - margin);
}

function clampOpacity(opacity: number | undefined): number {
  const value = (opacity ?? 30) / 100;
  if (!Number.isFinite(value)) return 0.3;
  return Math.min(1, Math.max(0, value));
}

function channel(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : fallback;
}

function dataUrlToBytes(dataUrl: string): { bytes: Uint8Array; type: string } {
  const comma = dataUrl.indexOf(',');
  const header = comma >= 0 ? dataUrl.slice(0, comma) : '';
  const base64Data = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
  const binaryString = atob(base64Data);
  const bytes = new Uint8Array(binaryString.length);
  for (let i = 0; i < binaryString.length; i++) bytes[i] = binaryString.charCodeAt(i);
  const type = header.includes('image/png') ? 'image/png' : /image\/jpe?g/.test(header) ? 'image/jpeg' : '';
  return { bytes, type };
}

async function embedWatermarkImage(pdfDoc: PDFDocument, watermark: WatermarkConfig, index: number): Promise<PDFImage> {
  let bytes: Uint8Array;
  let type: string;
  if (watermark.imageFile) {
    bytes = new Uint8Array(await watermark.imageFile.arrayBuffer());
    type = watermark.imageFile.type;
  } else {
    ({ bytes, type } = dataUrlToBytes(watermark.imageDataUrl as string));
  }
  if (type === 'image/png') return pdfDoc.embedPng(bytes);
  if (type === 'image/jpeg' || type === 'image/jpg') return pdfDoc.embedJpg(bytes);
  throw new WatermarkError('WATERMARK_UNSUPPORTED_IMAGE', 'Unsupported image format. Use PNG or JPEG.', index);
}

/**
 * Browser-only fallback for glyphs the embedded fonts lack (CJK, emoji): the text is painted on a
 * canvas at 4x and stamped as a PNG with the same centre/rotation maths as an image watermark.
 */
async function rasterizeText(
  text: string,
  fontSize: number,
  color: { r: number; g: number; b: number },
): Promise<{ bytes: Uint8Array; widthPt: number; heightPt: number } | null> {
  if (typeof document === 'undefined') return null;
  const SCALE = 4;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const font = `${fontSize * SCALE}px sans-serif`;
  ctx.font = font;
  const measured = ctx.measureText(text).width;
  const width = Math.max(1, Math.ceil(measured));
  const height = Math.max(1, Math.ceil(fontSize * SCALE));
  canvas.width = width;
  canvas.height = height;
  ctx.font = font;
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = `rgb(${Math.round(color.r * 255)}, ${Math.round(color.g * 255)}, ${Math.round(color.b * 255)})`;
  // Baseline of a line-height:1 box sits ~0.8em below its top for common sans-serif fonts.
  ctx.fillText(text, 0, height * 0.8);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) return null;
  return { bytes: new Uint8Array(await blob.arrayBuffer()), widthPt: width / SCALE, heightPt: height / SCALE };
}

interface PreparedTextWatermark {
  kind: 'text';
  text: string;
  font: PDFFont;
  fontSize: number;
  textWidth: number;
}
interface PreparedImageWatermark {
  kind: 'image';
  image: PDFImage;
  width: number;
  height: number;
}
type PreparedWatermark = PreparedTextWatermark | PreparedImageWatermark;

/**
 * Add watermark to PDF
 */
export async function addWatermark(
  file: File,
  options: WatermarkOptions = {}
): Promise<Uint8Array> {
  // Support both new (watermarks array) and legacy (single watermark) formats
  let watermarks: WatermarkConfig[] = [];

  if (options.watermarks && options.watermarks.length > 0) {
    watermarks = options.watermarks;
  } else if (options.text || options.image) {
    watermarks = [{
      id: 'legacy-1',
      type: options.text ? 'text' : 'image',
      text: options.text,
      imageFile: options.image,
      position: options.position || 'diagonal',
      opacity: (options.opacity ?? 0.3) * 100,
      rotation: options.rotation ?? -45,
      fontSize: options.fontSize || DEFAULT_WATERMARK_FONT_SIZE,
      color: options.color || DEFAULT_WATERMARK_COLOR,
      scale: DEFAULT_WATERMARK_IMAGE_SCALE,
    }];
  }

  if (watermarks.length === 0) {
    throw new WatermarkError('WATERMARK_NONE', 'Please add at least one watermark');
  }

  // Validate before touching the file: a silent no-op "Done!" is worse than an error.
  watermarks.forEach((watermark, i) => {
    const n = i + 1;
    if (watermark.type === 'text') {
      if (!watermark.text || watermark.text.trim() === '') {
        throw new WatermarkError('WATERMARK_NO_TEXT', `Watermark ${n} has no text. Enter the watermark text or remove it.`, n);
      }
    } else if (watermark.type === 'image') {
      if (!watermark.imageFile && !watermark.imageDataUrl) {
        throw new WatermarkError('WATERMARK_NO_IMAGE', `Watermark ${n} is an image watermark but no image was chosen. Pick a PNG or JPEG file or switch it to text.`, n);
      }
    } else {
      throw new WatermarkError('WATERMARK_NO_TEXT', `Watermark ${n} has no text. Enter the watermark text or remove it.`, n);
    }
  });

  const pdfDoc = await loadPdfLib(file);
  const totalPages = pdfDoc.getPageCount();

  const pagesToWatermark = isAllPages(options.pageRange)
    ? Array.from({ length: totalPages }, (_, i) => i)
    : parsePageRanges(options.pageRange, totalPages);

  // Pages each watermark applies to (0-based); stale entries from another document are dropped.
  const pageSets = watermarks.map((watermark, i) => {
    if (!watermark.pages || watermark.pages.length === 0) return null;
    const valid = watermark.pages.filter((p) => Number.isInteger(p) && p >= 1 && p <= totalPages).map((p) => p - 1);
    if (valid.length === 0) {
      throw new WatermarkError(
        'WATERMARK_NO_PAGES',
        `Watermark ${i + 1} is set to pages that do not exist in this document (it has ${totalPages} page${totalPages === 1 ? '' : 's'}). Change "Apply to pages".`,
        i + 1,
      );
    }
    return new Set(valid);
  });

  // One font decision for every text watermark so a document never mixes Helvetica and DejaVu.
  const textWatermarks = watermarks.filter((w) => w.type === 'text');
  const { font } = textWatermarks.length > 0
    ? await embedFontForText(pdfDoc, textWatermarks.map((w) => w.text as string))
    : { font: null as PDFFont | null };

  const prepared: PreparedWatermark[] = [];
  for (let i = 0; i < watermarks.length; i++) {
    const watermark = watermarks[i];
    if (watermark.type === 'text') {
      const fontSize = watermark.fontSize || DEFAULT_WATERMARK_FONT_SIZE;
      const { text, missing } = sanitizeForFont(font as PDFFont, watermark.text as string, { singleLine: true });
      if (missing.length === 0) {
        prepared.push({ kind: 'text', text, font: font as PDFFont, fontSize, textWidth: (font as PDFFont).widthOfTextAtSize(text, fontSize) });
        continue;
      }
      const raster = await rasterizeText((watermark.text as string).trim(), fontSize, {
        r: channel(watermark.color?.r, DEFAULT_WATERMARK_COLOR.r),
        g: channel(watermark.color?.g, DEFAULT_WATERMARK_COLOR.g),
        b: channel(watermark.color?.b, DEFAULT_WATERMARK_COLOR.b),
      });
      if (!raster) throw new UnsupportedCharactersError(missing);
      prepared.push({ kind: 'image', image: await pdfDoc.embedPng(raster.bytes), width: raster.widthPt, height: raster.heightPt });
    } else {
      const image = await embedWatermarkImage(pdfDoc, watermark, i + 1);
      const dims = image.scale(watermark.scale || DEFAULT_WATERMARK_IMAGE_SCALE);
      prepared.push({ kind: 'image', image, width: dims.width, height: dims.height });
    }
  }

  let drawn = 0;
  for (const pageIndex of pagesToWatermark) {
    const page = pdfDoc.getPage(pageIndex);
    const view: PageView = getPageView(page);

    for (let i = 0; i < watermarks.length; i++) {
      const pages = pageSets[i];
      if (pages && !pages.has(pageIndex)) continue;
      const watermark = watermarks[i];
      const item = prepared[i];
      const opacity = clampOpacity(watermark.opacity);
      const rotation = Number.isFinite(watermark.rotation) ? watermark.rotation : 0;

      if (item.kind === 'text') {
        const centre = resolveWatermarkCentre(view.viewWidth, view.viewHeight, { ...watermark, rotation }, item.textWidth, item.fontSize);
        const place = placeCenteredTextInView(view, {
          cx: centre.x,
          cy: centre.y,
          textWidth: item.textWidth,
          size: item.fontSize,
          rotateDeg: rotation,
        });
        page.drawText(item.text, {
          x: place.x,
          y: place.y,
          size: item.fontSize,
          font: item.font,
          color: rgb(
            channel(watermark.color?.r, DEFAULT_WATERMARK_COLOR.r),
            channel(watermark.color?.g, DEFAULT_WATERMARK_COLOR.g),
            channel(watermark.color?.b, DEFAULT_WATERMARK_COLOR.b),
          ),
          opacity,
          rotate: place.rotate,
        });
      } else {
        const centre = resolveWatermarkCentre(view.viewWidth, view.viewHeight, { ...watermark, rotation }, item.width, item.height);
        const place = placeRectInView(
          view,
          { x: centre.x - item.width / 2, y: centre.y - item.height / 2, width: item.width, height: item.height },
          rotation,
        );
        page.drawImage(item.image, {
          x: place.x,
          y: place.y,
          width: place.width,
          height: place.height,
          opacity,
          rotate: place.rotate,
        });
      }
      drawn++;
    }
  }

  if (drawn === 0) {
    throw new WatermarkError('WATERMARK_NO_PAGES', 'No watermark was applied - check the selected pages.');
  }

  return await pdfDoc.save();
}

/**
 * Download watermarked PDF
 */
export function downloadWatermarkedPdf(pdfBytes: Uint8Array, filename: string): void {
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
