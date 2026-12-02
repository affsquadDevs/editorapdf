import { loadPdfDocument, renderPageToCanvas } from './pdfRender';
import { isAllPages, parsePageRanges } from './pageRange';

export type ImageFormat = 'PNG' | 'JPEG' | 'WebP';

export interface PdfToImagesOptions {
  format: ImageFormat;
  quality?: number; // 0-1 for JPEG/WebP, ignored for PNG
  scale?: number; // Scale factor (1 = original size, 2 = double size, etc.)
  pageRange?: string; // Optional page range (e.g., "1-5", "1,3,5", "all")
}

export interface ImageResult {
  dataUrl: string;
  filename: string;
  pageNumber: number;
}

// Chrome refuses canvases above 32767 px per side or ~268 MP in area: toDataURL() then
// returns "data:," and the user would download an empty file with a success card.
const MAX_CANVAS_SIDE = 32767;
const MAX_CANVAS_AREA = 268_435_456;

/** Base name for the output files: the PDF name without its extension (dots inside are kept). */
export function imageBaseName(pdfName: string): string {
  return pdfName.replace(/\.pdf$/i, '') || 'document';
}

/**
 * Convert PDF pages to images
 */
export async function pdfToImages(
  file: File | Blob,
  options: PdfToImagesOptions
): Promise<ImageResult[]> {
  const { format, quality = 0.92, scale = 2, pageRange } = options;

  // Load PDF document
  const pdfDoc = await loadPdfDocument(file);
  try {
    const totalPages = pdfDoc.numPages;

    // Strict page selection: a page outside the document, a reversed range or a stray token is an
    // error, never a silently converted last page (parsePageRanges throws PdfToolError).
    const pagesToConvert = isAllPages(pageRange)
      ? Array.from({ length: totalPages }, (_, i) => i + 1)
      : parsePageRanges(pageRange, totalPages)
          .map((i) => i + 1)
          .sort((a, b) => a - b);

    if (pagesToConvert.length === 0) {
      throw new Error('No valid pages to convert');
    }

    // Convert each page
    const results: ImageResult[] = [];
    const baseName = imageBaseName(file instanceof File ? file.name : 'document.pdf');

    for (const pageNumber of pagesToConvert) {
      const page = await pdfDoc.getPage(pageNumber);
      const viewport = page.getViewport({ scale });
      const width = Math.floor(viewport.width);
      const height = Math.floor(viewport.height);
      if (width > MAX_CANVAS_SIDE || height > MAX_CANVAS_SIDE || width * height > MAX_CANVAS_AREA) {
        throw new Error(
          `Page ${pageNumber} at ${scale}x would be ${width} x ${height} pixels, which is more than your browser can render. Lower the resolution scale and try again.`
        );
      }

      // Create canvas
      const canvas = document.createElement('canvas');

      // Render page to canvas
      await renderPageToCanvas(pdfDoc, pageNumber, canvas, scale);

      // Convert canvas to image
      let dataUrl: string;
      let extension: string;

      switch (format) {
        case 'PNG':
          dataUrl = canvas.toDataURL('image/png');
          extension = 'png';
          break;
        case 'JPEG':
          dataUrl = canvas.toDataURL('image/jpeg', quality);
          extension = 'jpg';
          break;
        case 'WebP':
          // WebP support check
          if (canvas.toDataURL('image/webp').startsWith('data:image/webp')) {
            dataUrl = canvas.toDataURL('image/webp', quality);
            extension = 'webp';
          } else {
            // Fallback to JPEG if WebP not supported
            dataUrl = canvas.toDataURL('image/jpeg', quality);
            extension = 'jpg';
          }
          break;
        default:
          throw new Error(`Unsupported format: ${format}`);
      }

      // Release the bitmap memory right away; long documents at 4x add up quickly.
      canvas.width = 0;
      canvas.height = 0;

      if (!dataUrl || dataUrl === 'data:,') {
        throw new Error(
          `Page ${pageNumber} could not be rendered at ${scale}x (${width} x ${height} pixels). Lower the resolution scale and try again.`
        );
      }

      // Generate filename
      const filename = pagesToConvert.length === 1
        ? `${baseName}.${extension}`
        : `${baseName}_page_${pageNumber}.${extension}`;

      results.push({
        dataUrl,
        filename,
        pageNumber,
      });
    }

    return results;
  } finally {
    await pdfDoc.destroy().catch(() => undefined);
  }
}

/**
 * Download images as files (sequential download with proper delays)
 */
export async function downloadImages(images: ImageResult[]): Promise<void> {
  if (images.length === 0) return;

  // For single image, download immediately
  if (images.length === 1) {
    const image = images[0];
    const link = document.createElement('a');
    link.href = image.dataUrl;
    link.download = image.filename;
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    // Clean up after a short delay
    setTimeout(() => {
      if (document.body.contains(link)) {
        document.body.removeChild(link);
      }
    }, 100);
    return;
  }

  // For multiple images, download sequentially with proper delays
  // Use async/await to ensure each download completes before starting the next
  for (let i = 0; i < images.length; i++) {
    const image = images[i];

    // Convert data URL to Blob URL for better browser compatibility
    const response = await fetch(image.dataUrl);
    const blob = await response.blob();
    const blobUrl = URL.createObjectURL(blob);

    // Create download link
    const link = document.createElement('a');
    link.href = blobUrl;
    link.download = image.filename;
    link.style.display = 'none';

    // Append to body
    document.body.appendChild(link);

    // Trigger download
    link.click();

    // Wait a bit before cleaning up and starting next download
    // Longer delay helps browsers process the download properly
    await new Promise<void>((resolve) => {
      setTimeout(() => {
        // Clean up
        if (document.body.contains(link)) {
          document.body.removeChild(link);
        }
        URL.revokeObjectURL(blobUrl);
        resolve();
      }, 800); // 800ms delay between downloads to ensure browser processes each one
    });
  }
}

/** "<pdf name>_images.zip"; derived from the image names when the caller has no PDF name. */
export function zipFileName(images: ImageResult[], baseName?: string): string {
  const base = baseName ?? images[0]?.filename.replace(/(_page_\d+)?\.[^.]+$/, '') ?? 'document';
  return `${base}_images.zip`;
}

/**
 * Download images as a ZIP file (requires JSZip, falls back to sequential download)
 */
export async function downloadImagesAsZip(images: ImageResult[], baseName?: string): Promise<void> {
  // Only try to use JSZip on client side
  if (typeof window === 'undefined') {
    // Server-side: use sequential download
    await downloadImages(images);
    return;
  }

  try {
    // Try to dynamically import JSZip
    const jszipModule = await import('jszip');
    const JSZip = jszipModule.default;
    const zip = new JSZip();

    // Add all images to zip
    for (const image of images) {
      const base64Data = image.dataUrl.split(',')[1];
      if (!base64Data) continue;
      const binaryData = Uint8Array.from(atob(base64Data), c => c.charCodeAt(0));
      zip.file(image.filename, binaryData);
    }

    // Check if any files were added
    const fileCount = Object.keys(zip.files).length;
    if (fileCount === 0) {
      throw new Error('No images were added to ZIP archive');
    }

    // Generate zip file (images are already compressed; DEFLATE only costs time)
    const zipBlob = await zip.generateAsync({ type: 'blob', compression: 'STORE' });

    // Download zip
    const link = document.createElement('a');
    link.href = URL.createObjectURL(zipBlob);
    link.download = zipFileName(images, baseName);
    link.style.display = 'none';

    document.body.appendChild(link);
    link.click();

    // Clean up after a delay
    setTimeout(() => {
      document.body.removeChild(link);
      URL.revokeObjectURL(link.href);
    }, 100);
  } catch (err) {
    console.error('Error creating ZIP file, falling back to sequential download:', err);
    // Fallback to individual downloads
    await downloadImages(images);
  }
}
