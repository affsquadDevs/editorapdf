import { loadPdfLib } from './pdfErrors';
import { pruneUnreachableObjects } from './pageOps';
import {
  deflateUnfilteredStreams,
  recodeImagesInDocument,
  type ImageRecodeReport,
} from './imageRecode';

export type CompressionLevel = 'low' | 'medium' | 'high';

export interface CompressPdfOptions {
  /** Compression level (default 'medium'). */
  quality?: CompressionLevel;
  /** Clear Title/Author/Subject/Keywords/Creator/Producer (default false; dates are never touched). */
  removeMetadata?: boolean;
  /** Recompress embedded images (default true; a no-op outside the browser). */
  optimizeImages?: boolean;
}

export interface CompressPdfResult {
  bytes: Uint8Array;
  originalSize: number;
  compressedSize: number;
  /** True when nothing could be saved and `bytes` is the untouched original. */
  unchanged: boolean;
  level: CompressionLevel;
  images: ImageRecodeReport;
}

/**
 * What each level does to raster images. Every level also deflates unfiltered streams, packs
 * objects into object streams and drops unreachable objects.
 *
 *   low    - JPEG quality 85 %, images downscaled to at most 3000 px on the longest side
 *            (print-safe: ~300 dpi on an A4 page)
 *   medium - JPEG quality 70 %, at most 2000 px (sharp on screen and on a desk printer)
 *   high   - JPEG quality 50 %, at most 1200 px (for e-mailing: readable, visibly softer photos)
 */
export const COMPRESSION_PRESETS: Readonly<Record<CompressionLevel, { jpegQuality: number; maxLongestSide: number }>> = {
  low: { jpegQuality: 0.85, maxLongestSide: 3000 },
  medium: { jpegQuality: 0.7, maxLongestSide: 2000 },
  high: { jpegQuality: 0.5, maxLongestSide: 1200 },
};

/**
 * Compress a PDF. Encrypted input is rejected with a friendly PdfToolError (pdf-lib cannot
 * decrypt, so re-saving would produce an unreadable file). The result is never larger than the
 * input: when nothing can be saved the original bytes come back with `unchanged: true`.
 */
export async function compressPdfDetailed(
  file: File | Blob | Uint8Array | ArrayBuffer,
  options: CompressPdfOptions = {},
): Promise<CompressPdfResult> {
  const { quality = 'medium', removeMetadata = false, optimizeImages = true } = options;
  const preset = COMPRESSION_PRESETS[quality] ?? COMPRESSION_PRESETS.medium;

  const original =
    file instanceof Uint8Array ? file : file instanceof ArrayBuffer ? new Uint8Array(file) : new Uint8Array(await file.arrayBuffer());

  // updateMetadata:false keeps Producer / ModDate exactly as they were.
  const pdfDoc = await loadPdfLib(original, { updateMetadata: false });

  if (removeMetadata) {
    pdfDoc.setTitle('');
    pdfDoc.setAuthor('');
    pdfDoc.setSubject('');
    pdfDoc.setKeywords([]);
    pdfDoc.setProducer('');
    pdfDoc.setCreator('');
  }

  let images: ImageRecodeReport = { found: 0, recoded: 0, skipped: 0, bytesBefore: 0, bytesAfter: 0 };
  if (optimizeImages) {
    images = await recodeImagesInDocument(pdfDoc, {
      quality: preset.jpegQuality,
      maxLongestSide: preset.maxLongestSide,
    });
  }

  deflateUnfilteredStreams(pdfDoc);
  pruneUnreachableObjects(pdfDoc);

  const saved = await pdfDoc.save({ useObjectStreams: true, addDefaultPage: false });
  const smaller = saved.length < original.length;
  return {
    bytes: smaller ? saved : original,
    originalSize: original.length,
    compressedSize: smaller ? saved.length : original.length,
    unchanged: !smaller,
    level: quality,
    images,
  };
}

/** Compress PDF to reduce file size (bytes only; see compressPdfDetailed for the report). */
export async function compressPdf(
  file: File | Blob | Uint8Array | ArrayBuffer,
  options: CompressPdfOptions = {},
): Promise<Uint8Array> {
  return (await compressPdfDetailed(file, options)).bytes;
}

/**
 * Download compressed PDF
 */
export function downloadCompressedPdf(pdfBytes: Uint8Array, filename: string): void {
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
