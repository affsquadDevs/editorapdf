import { rgb, StandardFonts } from 'pdf-lib';
import { loadPdfLib } from './pdfErrors';
import { getPageView, normalizedToView, placeCenteredTextInView, placeRectInView } from './pageGeometry';
import { prepareText, UnsupportedCharactersError } from './unicodeText';

/**
 * Height (in points) of the box the position selector shows a typed signature in by default.
 * The preview renders the typed name at `fontSize` inside a box of this height, so a box the
 * user resized to `height` means the name should come out at `fontSize * height / 80`.
 */
export const TYPED_SIGNATURE_BOX_HEIGHT = 80;
/** Default width of the selector box; a typed name wider than this widens the box instead of shrinking. */
export const TYPED_SIGNATURE_BOX_WIDTH = 200;
/** Horizontal padding (points) around a typed name in its preview box. */
export const TYPED_SIGNATURE_BOX_PADDING = 20;

export interface SignatureOptions {
  signatureType: 'draw' | 'type' | 'image';
  signatureData: string; // Data URL for draw/image, text for type
  pageNumber: number; // 1-based page number
  /** Centre of the signature, normalised 0-1 against the page AS DISPLAYED (pdf.js viewport: /Rotate + CropBox applied). */
  x: number;
  y: number;
  /** Box the preview showed, in points of the displayed page (defaults 200x80). Images are contain-fitted into it. */
  width?: number;
  /** For typed signatures the box height drives the size: fontSize * height / TYPED_SIGNATURE_BOX_HEIGHT. */
  height?: number;
  fontSize?: number; // Font size for typed signatures (optional, defaults to 24)
  fontFamily?: string; // Font family for typed signatures (optional, defaults to 'Helvetica')
}

/**
 * Decode a data: URL without fetch(): the site's CSP has no `data:` in connect-src, so a
 * fetch(dataUrl) would be blocked the day the policy is enforced.
 */
export function dataUrlToBytes(dataUrl: string): Uint8Array {
  const comma = dataUrl.indexOf(',');
  if (!/^data:/i.test(dataUrl) || comma < 0) {
    throw new Error('The signature image is not valid. Please draw or upload it again.');
  }
  const meta = dataUrl.slice(5, comma);
  const payload = dataUrl.slice(comma + 1);
  if (/;base64$/i.test(meta)) {
    const binary = atob(payload.replace(/\s/g, ''));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }
  return new TextEncoder().encode(decodeURIComponent(payload));
}

function standardFontFor(fontFamily: string): StandardFonts {
  switch (fontFamily.toLowerCase()) {
    case 'times':
      return StandardFonts.TimesRoman;
    case 'courier':
      return StandardFonts.Courier;
    default:
      return StandardFonts.Helvetica;
  }
}

/**
 * Add signature to PDF
 */
export async function signPdf(
  file: File,
  options: SignatureOptions
): Promise<Uint8Array> {
  if (!options.signatureData || options.signatureData.trim().length === 0) {
    throw new Error('Signature data is required');
  }

  if (!(options.pageNumber >= 1)) {
    throw new Error('Page number must be at least 1');
  }

  const pdfDoc = await loadPdfLib(file);

  const totalPages = pdfDoc.getPageCount();
  if (options.pageNumber > totalPages) {
    throw new Error(`Page number ${options.pageNumber} exceeds total pages (${totalPages})`);
  }

  const page = pdfDoc.getPage(options.pageNumber - 1);
  // The position selector normalises the click against the pdf.js viewport, so every
  // placement goes through the same view (CropBox + /Rotate) to land where the preview showed it.
  const view = getPageView(page);
  const centre = normalizedToView(view, options.x, options.y);

  const sigWidth = options.width || TYPED_SIGNATURE_BOX_WIDTH;
  const sigHeight = options.height || TYPED_SIGNATURE_BOX_HEIGHT;

  if (options.signatureType === 'draw' || options.signatureType === 'image') {
    const imageBytes = dataUrlToBytes(options.signatureData);

    let image;
    try {
      image = await pdfDoc.embedPng(imageBytes);
    } catch {
      try {
        image = await pdfDoc.embedJpg(imageBytes);
      } catch {
        throw new Error('Failed to embed image. Please ensure the image is in PNG or JPEG format.');
      }
    }

    // Contain-fit into the box exactly like the preview (object-fit: contain), small images included.
    const imgDims = image.scale(1);
    const scale = Math.min(sigWidth / imgDims.width, sigHeight / imgDims.height);
    const scaledWidth = imgDims.width * scale;
    const scaledHeight = imgDims.height * scale;

    const placement = placeRectInView(view, {
      x: centre.x - scaledWidth / 2,
      y: centre.y - scaledHeight / 2,
      width: scaledWidth,
      height: scaledHeight,
    });
    page.drawImage(image, {
      x: placement.x,
      y: placement.y,
      width: placement.width,
      height: placement.height,
      rotate: placement.rotate,
    });
  } else if (options.signatureType === 'type') {
    const baseSize = options.fontSize || 24;
    const size = options.height ? baseSize * (options.height / TYPED_SIGNATURE_BOX_HEIGHT) : baseSize;
    const standard = standardFontFor(options.fontFamily || 'Helvetica');

    // Non-WinAnsi names (Cyrillic, Polish, ...) get DejaVu Sans embedded instead of a raw pdf-lib error.
    const { font, texts, missing } = await prepareText(pdfDoc, options.signatureData, {
      standard,
      singleLine: true,
    });
    if (missing.length) throw new UnsupportedCharactersError(missing);
    const text = texts[0].trim();
    if (!text) throw new Error('Signature data is required');

    const textWidth = font.widthOfTextAtSize(text, size);
    const placement = placeCenteredTextInView(view, { cx: centre.x, cy: centre.y, textWidth, size });
    page.drawText(text, {
      x: placement.x,
      y: placement.y,
      size,
      font,
      color: rgb(0, 0, 0),
      rotate: placement.rotate,
    });
  }

  return pdfDoc.save();
}

/**
 * Browser only. Re-encodes an uploaded signature image through a canvas so that the bytes handed
 * to signPdf show exactly what the browser previewed: EXIF orientation is applied (pdf-lib embeds
 * JPEGs as stored, i.e. sideways for most phone photos), odd JPEG variants and WebP become PNG,
 * and huge photos are downscaled. Falls back to the raw data URL when the image cannot be decoded.
 */
export async function signatureImageToDataUrl(file: File, maxSide = 2000): Promise<string> {
  const rawDataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error ?? new Error('Could not read the image file'));
    reader.readAsDataURL(file);
  });

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not decode the image'));
      el.src = rawDataUrl;
    });
    if (!img.naturalWidth || !img.naturalHeight) return rawDataUrl;
    const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return rawDataUrl;
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/png');
  } catch {
    return rawDataUrl;
  }
}

/**
 * Download signed PDF
 */
export function downloadSignedPdf(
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
