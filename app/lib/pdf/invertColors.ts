/**
 * Invert Colors (dark mode): every page is rendered as the reader sees it, its pixels are
 * transformed and the image is placed over the page (see pageRaster.ts, `content: 'keep'`), so the
 * reader sees the dark version while the original text stays selectable and searchable.
 *
 *   full  - exact negative (255 - c), its own inverse
 *   smart - dark mode that keeps hues: lightness is inverted in HSL, hue and saturation stay
 *           (white paper -> black, black text -> white, red stays red instead of turning cyan)
 *   sepia - warm "old paper" tone: gray (luma) multiplied by a paper colour
 */
import { DEFAULT_RASTER_DPI, mapCanvasPixels, rasterizePages, type RasterTransform } from './pageRaster';

export type InvertMode = 'full' | 'smart' | 'sepia';

export const INVERT_MODES: readonly InvertMode[] = ['full', 'smart', 'sepia'];
export const DEFAULT_INVERT_MODE: InvertMode = 'full';

export interface InvertColorsOptions {
  mode?: InvertMode;
  /** Output resolution of the page images (default 150 DPI). */
  dpi?: number;
  /** JPEG quality 0..1 of the page images (default 0.9). */
  quality?: number;
  onProgress?: (done: number, total: number) => void;
}

const SEPIA_PAPER: readonly [number, number, number] = [0.96, 0.87, 0.7];

/** Inverts the HSL lightness of one RGB pixel, keeping hue and saturation. */
export function invertLightness(r: number, g: number, b: number): [number, number, number] {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max === min) return [255 - r, 255 - g, 255 - b];
  const l = (max + min) / 510;
  const s = (max - min) / 255 / (1 - Math.abs(2 * l - 1));
  const l2 = 1 - l;
  const chroma = (1 - Math.abs(2 * l2 - 1)) * s * 255;
  const min2 = l2 * 255 - chroma / 2;
  const k = chroma / (max - min);
  return [min2 + (r - min) * k, min2 + (g - min) * k, min2 + (b - min) * k];
}

/** Transforms RGBA pixels in place according to `mode` (alpha untouched). */
export function invertPixels(data: Uint8ClampedArray, mode: InvertMode = DEFAULT_INVERT_MODE): void {
  if (mode === 'smart') {
    for (let i = 0; i < data.length; i += 4) {
      const [r, g, b] = invertLightness(data[i], data[i + 1], data[i + 2]);
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
    }
  } else if (mode === 'sepia') {
    for (let i = 0; i < data.length; i += 4) {
      const y = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      data[i] = y * SEPIA_PAPER[0];
      data[i + 1] = y * SEPIA_PAPER[1];
      data[i + 2] = y * SEPIA_PAPER[2];
    }
  } else {
    for (let i = 0; i < data.length; i += 4) {
      data[i] = 255 - data[i];
      data[i + 1] = 255 - data[i + 1];
      data[i + 2] = 255 - data[i + 2];
    }
  }
}

export function invertTransform(mode: InvertMode = DEFAULT_INVERT_MODE): RasterTransform {
  return (ctx, canvas) => mapCanvasPixels(ctx, canvas, (data) => invertPixels(data, mode));
}

/**
 * Invert the colours of every page of a PDF. Browser only (canvas). Throws PdfToolError with a
 * user-facing message for empty, non-PDF, corrupt or password-protected input.
 */
export async function invertColors(
  file: File | Blob | Uint8Array,
  opts: InvertColorsOptions = {},
): Promise<Uint8Array> {
  const { mode = DEFAULT_INVERT_MODE, dpi = DEFAULT_RASTER_DPI, quality = 0.9, onProgress } = opts;
  return rasterizePages(file, {
    dpi,
    format: 'jpeg',
    quality,
    transform: invertTransform(mode),
    keepAnnotations: 'links',
    content: 'keep',
    onProgress,
  });
}

/**
 * Download inverted PDF
 */
export function downloadInvertedPdf(pdfBytes: Uint8Array, filename: string): void {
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
