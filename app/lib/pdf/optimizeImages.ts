import { loadPdfLib } from './pdfErrors';
import { pruneUnreachableObjects } from './pageOps';
import { recodeImagesInDocument, type ImageRecodeReport } from './imageRecode';

export type OptimizeProfile = 'screen' | 'ebook' | 'print';

/** Longest image side (px) per target profile, as promised by the UI buttons. */
export const OPTIMIZE_PROFILE_MAX_RES: Readonly<Record<OptimizeProfile, number>> = {
  screen: 960,
  ebook: 1600,
  print: 3000,
};

export interface OptimizeImagesOptions {
  /** JPEG quality 0–1 (default 0.75). */
  quality?: number;
  /** Maximum width or height in pixels after scaling (longest side). Overrides `profile`. */
  maxResolution?: number;
  /** Size profile (default 'ebook' = 1600 px) used when `maxResolution` is not given. */
  profile?: OptimizeProfile;
}

export interface OptimizeImagesResult {
  bytes: Uint8Array;
  originalSize: number;
  optimizedSize: number;
  /** True when no image could be made smaller and `bytes` is the untouched original. */
  unchanged: boolean;
  images: ImageRecodeReport;
}

/**
 * Recompress and downscale every reachable image XObject in place (JPEG, Flate/PNG-style, LZW ...;
 * JPX/JBIG2/CCITT/CMYK-JPEG and lookup-table colour spaces are left untouched). The output is
 * never larger than the input.
 */
export async function optimizeImagesDetailed(
  file: File | Blob | Uint8Array | ArrayBuffer,
  options: OptimizeImagesOptions = {},
): Promise<OptimizeImagesResult> {
  const quality = options.quality ?? 0.75;
  const maxResolution = options.maxResolution ?? OPTIMIZE_PROFILE_MAX_RES[options.profile ?? 'ebook'];

  const original =
    file instanceof Uint8Array ? file : file instanceof ArrayBuffer ? new Uint8Array(file) : new Uint8Array(await file.arrayBuffer());
  const pdfDoc = await loadPdfLib(original, { updateMetadata: false });

  const images = await recodeImagesInDocument(pdfDoc, { quality, maxLongestSide: maxResolution });
  pruneUnreachableObjects(pdfDoc);

  const saved = await pdfDoc.save({ useObjectStreams: true, addDefaultPage: false });
  const smaller = images.recoded > 0 && saved.length < original.length;
  return {
    bytes: smaller ? saved : original,
    originalSize: original.length,
    optimizedSize: smaller ? saved.length : original.length,
    unchanged: !smaller,
    images,
  };
}

/** Bytes-only variant of optimizeImagesDetailed. */
export async function optimizeImages(
  file: File | Blob | Uint8Array | ArrayBuffer,
  options: OptimizeImagesOptions = {},
): Promise<Uint8Array> {
  return (await optimizeImagesDetailed(file, options)).bytes;
}

export function downloadOptimizedPdf(pdfBytes: Uint8Array, filename: string): void {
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
