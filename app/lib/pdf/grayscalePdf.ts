/**
 * Grayscale PDF: every page is rendered as the reader sees it, its pixels are converted to gray
 * with the chosen formula and the image is placed over the page (see pageRaster.ts, `content:
 * 'keep'`): what the reader sees and prints is neutral gray, while the original text stays
 * selectable and searchable underneath.
 */
import { DEFAULT_RASTER_DPI, mapCanvasPixels, rasterizePages, type RasterTransform } from './pageRaster';

export type GrayscaleMethod = 'luminosity' | 'average' | 'desaturation';

export const GRAYSCALE_METHODS: readonly GrayscaleMethod[] = ['luminosity', 'average', 'desaturation'];
export const DEFAULT_GRAYSCALE_METHOD: GrayscaleMethod = 'luminosity';

export interface GrayscaleOptions {
  method?: GrayscaleMethod;
  /** Output resolution of the page images (default 150 DPI). */
  dpi?: number;
  /** JPEG quality 0..1 of the page images (default 0.9). */
  quality?: number;
  onProgress?: (done: number, total: number) => void;
}

/** Gray level of one RGB pixel for the given method (0..255). */
export function grayLevel(r: number, g: number, b: number, method: GrayscaleMethod): number {
  switch (method) {
    case 'average':
      return (r + g + b) / 3;
    case 'desaturation':
      return (Math.max(r, g, b) + Math.min(r, g, b)) / 2;
    default:
      // Rec. 601 luma: the perceptual weights every "convert to grayscale" feature uses.
      return 0.299 * r + 0.587 * g + 0.114 * b;
  }
}

/** Converts RGBA pixels to gray in place (alpha untouched). */
export function grayscalePixels(data: Uint8ClampedArray, method: GrayscaleMethod = DEFAULT_GRAYSCALE_METHOD): void {
  for (let i = 0; i < data.length; i += 4) {
    const v = grayLevel(data[i], data[i + 1], data[i + 2], method);
    data[i] = v;
    data[i + 1] = v;
    data[i + 2] = v;
  }
}

export function grayscaleTransform(method: GrayscaleMethod = DEFAULT_GRAYSCALE_METHOD): RasterTransform {
  return (ctx, canvas) => mapCanvasPixels(ctx, canvas, (data) => grayscalePixels(data, method));
}

/**
 * Convert every page of a PDF to grayscale. Browser only (canvas). Throws PdfToolError with a
 * user-facing message for empty, non-PDF, corrupt or password-protected input.
 */
export async function grayscalePdf(
  file: File | Blob | Uint8Array,
  opts: GrayscaleOptions = {},
): Promise<Uint8Array> {
  const { method = DEFAULT_GRAYSCALE_METHOD, dpi = DEFAULT_RASTER_DPI, quality = 0.9, onProgress } = opts;
  return rasterizePages(file, {
    dpi,
    format: 'jpeg',
    quality,
    transform: grayscaleTransform(method),
    keepAnnotations: 'links',
    content: 'keep',
    onProgress,
  });
}

/**
 * Download grayscale PDF
 */
export function downloadGrayscalePdf(pdfBytes: Uint8Array, filename: string): void {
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
