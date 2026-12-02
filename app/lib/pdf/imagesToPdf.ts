import { PDFDocument, degrees, type PDFImage } from 'pdf-lib';

export interface ImagesToPdfOptions {
  pageSize?: 'A4' | 'Letter' | 'A3' | 'A5' | 'Custom';
  orientation?: 'portrait' | 'landscape';
  fitToPage?: boolean; // If true, images are scaled to fit page; if false, page is sized to image
  margin?: number; // Margin in points (1 point = 1/72 inch)
  customWidth?: number; // Custom width in points (only if pageSize is 'Custom')
  customHeight?: number; // Custom height in points (only if pageSize is 'Custom')
}

/** Image container recognised from the first bytes of the file (File.type only mirrors the extension). */
export type SniffedImageFormat =
  | 'png'
  | 'jpeg'
  | 'gif'
  | 'bmp'
  | 'webp'
  | 'avif'
  | 'heic'
  | 'tiff'
  | 'svg'
  | 'ico'
  | 'unknown';

const ASCII = (bytes: Uint8Array, start: number, length: number) =>
  String.fromCharCode.apply(null, Array.from(bytes.subarray(start, start + length)));

/**
 * Detects the real container from magic bytes. Browsers derive File.type from the extension, so a
 * JPEG saved as "photo.png" (a very common download artefact) arrives as image/png.
 */
export function sniffImageFormat(bytes: Uint8Array): SniffedImageFormat {
  if (bytes.length >= 8 && bytes[0] === 0x89 && ASCII(bytes, 1, 3) === 'PNG') return 'png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg';
  if (bytes.length >= 6 && (ASCII(bytes, 0, 6) === 'GIF87a' || ASCII(bytes, 0, 6) === 'GIF89a')) return 'gif';
  if (bytes.length >= 12 && ASCII(bytes, 0, 4) === 'RIFF' && ASCII(bytes, 8, 4) === 'WEBP') return 'webp';
  if (bytes.length >= 2 && ASCII(bytes, 0, 2) === 'BM') return 'bmp';
  if (bytes.length >= 12 && ASCII(bytes, 4, 4) === 'ftyp') {
    const brand = ASCII(bytes, 8, 4);
    if (brand.startsWith('avi')) return 'avif';
    if (brand.startsWith('hei') || brand.startsWith('mif')) return 'heic';
  }
  if (bytes.length >= 4 && (ASCII(bytes, 0, 4) === 'II*\0' || ASCII(bytes, 0, 4) === 'MM\0*')) return 'tiff';
  if (bytes.length >= 4 && bytes[0] === 0 && bytes[1] === 0 && bytes[2] === 1 && bytes[3] === 0) return 'ico';
  // SVG is text: skip a BOM / whitespace and look for an XML or <svg start.
  const head = ASCII(bytes, 0, Math.min(bytes.length, 512)).replace(/^﻿|^\xEF\xBB\xBF/, '').trimStart();
  if (head.startsWith('<') && /<svg[\s>]/i.test(head)) return 'svg';
  return 'unknown';
}

const MIME_BY_FORMAT: Record<Exclude<SniffedImageFormat, 'unknown'>, string> = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  bmp: 'image/bmp',
  webp: 'image/webp',
  avif: 'image/avif',
  heic: 'image/heic',
  tiff: 'image/tiff',
  svg: 'image/svg+xml',
  ico: 'image/x-icon',
};

/**
 * EXIF Orientation (tag 0x0112) of a JPEG, 1-8; 1 when absent or unreadable.
 * Walks the marker segments up to SOS and reads IFD0 of the APP1 "Exif" block.
 */
export function readJpegOrientation(bytes: Uint8Array): number {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return 1;
  let pos = 2;
  while (pos + 4 <= bytes.length) {
    if (bytes[pos] !== 0xff) return 1;
    const marker = bytes[pos + 1];
    if (marker === 0xff) {
      pos += 1; // fill byte
      continue;
    }
    // Standalone markers (RSTn, TEM, SOI/EOI) have no length.
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      pos += 2;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) return 1; // EOI / SOS: no EXIF after this point
    const length = (bytes[pos + 2] << 8) | bytes[pos + 3];
    if (length < 2) return 1;
    const segStart = pos + 4;
    const segEnd = pos + 2 + length;
    if (marker === 0xe1 && segEnd <= bytes.length && ASCII(bytes, segStart, 6) === 'Exif\0\0') {
      return readTiffOrientation(bytes, segStart + 6, segEnd);
    }
    pos = segEnd;
  }
  return 1;
}

function readTiffOrientation(bytes: Uint8Array, tiff: number, end: number): number {
  if (tiff + 8 > end) return 1;
  const order = ASCII(bytes, tiff, 2);
  const little = order === 'II';
  if (!little && order !== 'MM') return 1;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint16(tiff + 2, little) !== 0x2a) return 1;
  const ifd = tiff + view.getUint32(tiff + 4, little);
  if (ifd + 2 > end) return 1;
  const count = view.getUint16(ifd, little);
  for (let i = 0; i < count; i++) {
    const entry = ifd + 2 + i * 12;
    if (entry + 12 > end) return 1;
    if (view.getUint16(entry, little) !== 0x0112) continue;
    const type = view.getUint16(entry + 2, little);
    const value = type === 3 ? view.getUint16(entry + 8, little) : view.getUint32(entry + 8, little);
    return value >= 1 && value <= 8 ? value : 1;
  }
  return 1;
}

interface DecodedRaster {
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
}

interface CanvasSource {
  source: CanvasImageSource;
  width: number;
  height: number;
  release: () => void;
}

const MAX_CANVAS_SIDE = 32767;
const MAX_CANVAS_AREA = 268_435_456;

async function loadImageElement(blob: Blob): Promise<CanvasSource> {
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('The image could not be decoded by your browser'));
      el.src = url;
    });
    // <img> honours EXIF orientation itself (CSS image-orientation: from-image is the default).
    return {
      source: img,
      width: img.naturalWidth,
      height: img.naturalHeight,
      release: () => URL.revokeObjectURL(url),
    };
  } catch (err) {
    URL.revokeObjectURL(url);
    throw err;
  }
}

/** Decodes any browser-supported raster (GIF first frame, BMP, WebP, AVIF, SVG, ...) to a canvas, upright. */
async function decodeToCanvas(bytes: Uint8Array, mime: string): Promise<DecodedRaster> {
  if (typeof document === 'undefined') {
    throw new Error('This image format can only be converted in a browser');
  }
  const blob = new Blob([bytes as BlobPart], mime ? { type: mime } : undefined);
  let src: CanvasSource | null = null;
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
      src = { source: bitmap, width: bitmap.width, height: bitmap.height, release: () => bitmap.close() };
    } catch {
      // Not every browser decodes every container through createImageBitmap (SVG in Chrome, for
      // example); <img> is the wider net.
      src = null;
    }
  }
  if (!src) src = await loadImageElement(blob);
  try {
    const { width, height } = src;
    if (!width || !height) {
      throw new Error('The image has no intrinsic size (for example an SVG without width/height)');
    }
    if (width > MAX_CANVAS_SIDE || height > MAX_CANVAS_SIDE || width * height > MAX_CANVAS_AREA) {
      throw new Error(`The image (${width} x ${height} px) is too large for your browser to decode`);
    }
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not get canvas context');
    ctx.drawImage(src.source, 0, 0);
    return { canvas, width, height };
  } finally {
    src.release();
  }
}

function canvasToBytes(canvas: HTMLCanvasElement, mime: 'image/png' | 'image/jpeg', quality?: number): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error('The image could not be re-encoded (canvas size limit exceeded?)'));
          return;
        }
        blob.arrayBuffer().then((buf) => resolve(new Uint8Array(buf)), reject);
      },
      mime,
      quality,
    );
  });
}

function hasTransparentPixels(canvas: HTMLCanvasElement): boolean {
  const ctx = canvas.getContext('2d');
  if (!ctx) return true;
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] !== 255) return true;
  }
  return false;
}

/** Lossy containers are re-encoded as JPEG (a 5 MB WebP photo as PNG would become a 30 MB PDF). */
const LOSSY_FORMATS = new Set<SniffedImageFormat>(['webp', 'avif', 'heic', 'jpeg']);

function isLosslessWebp(bytes: Uint8Array): boolean {
  // RIFF....WEBP then the first chunk: 'VP8L' is lossless, 'VP8X' carries flags (bit 4 = alpha).
  const chunk = ASCII(bytes, 12, 4);
  if (chunk === 'VP8L') return true;
  if (chunk === 'VP8X') {
    const flags = bytes[20] ?? 0;
    return (flags & 0x10) !== 0; // alpha: keep it (PNG)
  }
  return false;
}

interface Prepared {
  image: PDFImage;
  /** Size as displayed (EXIF rotation applied). */
  width: number;
  height: number;
  /** pdf-lib rotation to apply at draw time (lossless EXIF handling for 3/6/8). */
  rotate: 0 | 90 | 180 | 270;
}

async function embedRasterised(pdfDoc: PDFDocument, bytes: Uint8Array, mime: string, format: SniffedImageFormat): Promise<PDFImage> {
  const { canvas } = await decodeToCanvas(bytes, mime);
  const lossy = LOSSY_FORMATS.has(format) && !(format === 'webp' && isLosslessWebp(bytes));
  if (lossy && !hasTransparentPixels(canvas)) {
    return pdfDoc.embedJpg(await canvasToBytes(canvas, 'image/jpeg', 0.92));
  }
  return pdfDoc.embedPng(await canvasToBytes(canvas, 'image/png'));
}

async function prepareImage(pdfDoc: PDFDocument, file: File): Promise<Prepared> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const format = sniffImageFormat(bytes);
  const mime = format === 'unknown' ? file.type : MIME_BY_FORMAT[format];

  if (format === 'png') {
    try {
      const image = await pdfDoc.embedPng(bytes);
      return { image, width: image.width, height: image.height, rotate: 0 };
    } catch (err) {
      // UPNG rejects some valid-but-unusual PNGs; the browser decoder is the fallback.
      if (typeof document === 'undefined') throw err;
      const image = await embedRasterised(pdfDoc, bytes, mime, format);
      return { image, width: image.width, height: image.height, rotate: 0 };
    }
  }

  if (format === 'jpeg') {
    const orientation = readJpegOrientation(bytes);
    // Mirrored orientations cannot be expressed as a rotation; re-encode them upright.
    if (orientation === 2 || orientation === 4 || orientation === 5 || orientation === 7) {
      if (typeof document !== 'undefined') {
        const image = await embedRasterised(pdfDoc, bytes, mime, format);
        return { image, width: image.width, height: image.height, rotate: 0 };
      }
    }
    try {
      const image = await pdfDoc.embedJpg(bytes);
      const rotate: Prepared['rotate'] = orientation === 3 ? 180 : orientation === 6 ? 90 : orientation === 8 ? 270 : 0;
      const swap = rotate === 90 || rotate === 270;
      return {
        image,
        width: swap ? image.height : image.width,
        height: swap ? image.width : image.height,
        rotate,
      };
    } catch (err) {
      if (typeof document === 'undefined') throw err;
      const image = await embedRasterised(pdfDoc, bytes, mime, format);
      return { image, width: image.width, height: image.height, rotate: 0 };
    }
  }

  if (format === 'unknown' && typeof document === 'undefined') {
    throw new Error(`Unsupported image format: ${file.type || file.name}`);
  }
  // GIF, BMP, WebP, AVIF, SVG, ... and anything else the browser can decode.
  const image = await embedRasterised(pdfDoc, bytes, mime, format);
  return { image, width: image.width, height: image.height, rotate: 0 };
}

/**
 * Convert images to PDF
 */
export async function imagesToPdf(
  imageFiles: File[],
  options: ImagesToPdfOptions = {}
): Promise<Uint8Array> {
  const {
    pageSize = 'A4',
    orientation = 'portrait',
    fitToPage = true,
    margin = 0,
    customWidth,
    customHeight,
  } = options;

  if (imageFiles.length === 0) {
    throw new Error('No image files provided');
  }

  // Create a new PDF document
  const pdfDoc = await PDFDocument.create();

  // Define page dimensions based on page size
  const getPageDimensions = (): { width: number; height: number } => {
    if (pageSize === 'Custom' && customWidth && customHeight) {
      return { width: customWidth, height: customHeight };
    }

    // Standard page sizes in points (1 point = 1/72 inch)
    const dimensions: Record<string, { width: number; height: number }> = {
      A4: { width: 595, height: 842 },
      Letter: { width: 612, height: 792 },
      A3: { width: 842, height: 1191 },
      A5: { width: 420, height: 595 },
    };

    const dims = dimensions[pageSize] || dimensions.A4;
    return orientation === 'landscape'
      ? { width: dims.height, height: dims.width }
      : dims;
  };

  const pageDims = getPageDimensions();
  const availableWidth = pageDims.width - margin * 2;
  const availableHeight = pageDims.height - margin * 2;

  // Process each image
  for (const imageFile of imageFiles) {
    try {
      const prepared = await prepareImage(pdfDoc, imageFile);

      // Calculate dimensions for the image on the page (displayed size, EXIF rotation applied)
      let imageWidth: number;
      let imageHeight: number;
      let pageWidth: number;
      let pageHeight: number;

      if (fitToPage) {
        // Scale image to fit within available page area
        const scaleX = availableWidth / prepared.width;
        const scaleY = availableHeight / prepared.height;
        const scale = Math.min(scaleX, scaleY, 1); // Don't scale up

        imageWidth = prepared.width * scale;
        imageHeight = prepared.height * scale;
        pageWidth = pageDims.width;
        pageHeight = pageDims.height;
      } else {
        // Page size matches image size (with optional margin)
        imageWidth = prepared.width;
        imageHeight = prepared.height;
        pageWidth = prepared.width + margin * 2;
        pageHeight = prepared.height + margin * 2;
      }

      // Create a new page
      const page = pdfDoc.addPage([pageWidth, pageHeight]);

      // Calculate position to center image (if fitToPage) or add margin
      const x = fitToPage
        ? margin + (availableWidth - imageWidth) / 2
        : margin;
      const y = fitToPage
        ? pageHeight - margin - imageHeight - (availableHeight - imageHeight) / 2
        : pageHeight - margin - imageHeight;

      // pdf-lib rotates about (x, y); shift the anchor so the rotated image lands in the box
      // (bx, by, dw, dh) that the layout above computed. For 90/270 the image's own width is the
      // displayed height and vice versa.
      switch (prepared.rotate) {
        case 90:
          page.drawImage(prepared.image, { x, y: y + imageHeight, width: imageHeight, height: imageWidth, rotate: degrees(-90) });
          break;
        case 270:
          page.drawImage(prepared.image, { x: x + imageWidth, y, width: imageHeight, height: imageWidth, rotate: degrees(90) });
          break;
        case 180:
          page.drawImage(prepared.image, { x: x + imageWidth, y: y + imageHeight, width: imageWidth, height: imageHeight, rotate: degrees(180) });
          break;
        default:
          page.drawImage(prepared.image, { x, y, width: imageWidth, height: imageHeight });
      }
    } catch (err) {
      // UPNG throws plain strings, so `instanceof Error` alone would print "Unknown error".
      const reason = typeof err === 'string' ? err : err instanceof Error ? err.message : String(err);
      throw new Error(`Failed to process image ${imageFile.name}: ${reason}`);
    }
  }

  // Generate PDF bytes
  const pdfBytes = await pdfDoc.save();
  return pdfBytes;
}

/**
 * Download PDF file
 */
export function downloadPdf(pdfBytes: Uint8Array, filename: string): void {
  const blob = new Blob([pdfBytes as BlobPart], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
