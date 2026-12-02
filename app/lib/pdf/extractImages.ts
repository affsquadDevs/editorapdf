import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import {
  PDFArray,
  PDFBool,
  PDFDict,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  PDFStream,
  decodePDFRawStream,
  type PDFDocument,
} from 'pdf-lib';
import { loadPdfDocument } from './pdfRender';
import { getPdfjs } from './pdfjsLoader';
import { isAllPages, parsePageRanges } from './pageRange';

export interface ExtractImagesOptions {
  pageRange?: string;
  format?: 'PNG' | 'JPEG';
  quality?: number; // For JPEG, 0-1
}

export interface ExtractedImageFile {
  dataUrl: string;
  pageNumber: number;
  /** Running number of the image inside its page (1-based). */
  index: number;
  format: 'PNG' | 'JPEG';
  mimeType: 'image/png' | 'image/jpeg';
  width: number;
  height: number;
  /** 'original' = the untouched DCTDecode (JPEG) stream; 'canvas' = re-encoded from the decoded pixels. */
  source: 'original' | 'canvas';
}

// pdf.js decoded-image shapes handed to the main thread (ImageKind values from pdfjs-dist).
interface DecodedImageObject {
  width: number;
  height: number;
  bitmap?: ImageBitmap | null;
  data?: Uint8Array | Uint8ClampedArray | null;
  kind?: number;
}

const IMAGE_KIND = { GRAYSCALE_1BPP: 1, RGB_24BPP: 2, RGBA_32BPP: 3 } as const;

const MAX_CANVAS_SIDE = 32767;
const MAX_CANVAS_AREA = 268_435_456;

function isDecodedImage(value: unknown): value is DecodedImageObject {
  if (!value || typeof value !== 'object') return false;
  const v = value as DecodedImageObject;
  return typeof v.width === 'number' && typeof v.height === 'number' && (!!v.bitmap || !!v.data);
}

/** Resolves a decoded image from page.objs / page.commonObjs; null when pdf.js could not decode it. */
function getImageObject(page: PDFPageProxy, name: string): Promise<DecodedImageObject | null> {
  // Images reused on several pages are promoted to global objects ('g_<doc>_img_p1_1') that live in
  // commonObjs; page-local ones ('img_p0_1') in objs.
  const store = name.startsWith('g_') ? page.commonObjs : page.objs;
  try {
    if (store.has(name)) {
      const obj = store.get(name);
      return Promise.resolve(isDecodedImage(obj) ? obj : null);
    }
  } catch {
    // fall through to the callback form
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), 10_000);
    try {
      store.get(name, (obj: unknown) => {
        clearTimeout(timer);
        resolve(isDecodedImage(obj) ? obj : null);
      });
    } catch {
      clearTimeout(timer);
      resolve(null);
    }
  });
}

function drawDecodedImage(ctx: CanvasRenderingContext2D, img: DecodedImageObject): void {
  const { width, height } = img;
  if (img.bitmap) {
    ctx.drawImage(img.bitmap, 0, 0);
    return;
  }
  const src = img.data;
  if (!src) throw new Error('image has no pixel data');
  const imageData = ctx.createImageData(width, height);
  const dest = imageData.data;
  if (img.kind === IMAGE_KIND.RGBA_32BPP) {
    dest.set(src.subarray(0, width * height * 4));
  } else if (img.kind === IMAGE_KIND.RGB_24BPP) {
    for (let s = 0, d = 0, n = width * height; d < n * 4; s += 3, d += 4) {
      dest[d] = src[s];
      dest[d + 1] = src[s + 1];
      dest[d + 2] = src[s + 2];
      dest[d + 3] = 255;
    }
  } else if (img.kind === IMAGE_KIND.GRAYSCALE_1BPP) {
    // Packed rows, MSB first; a set bit is white (same convention as pdf.js's canvas painter).
    const stride = (width + 7) >> 3;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const bit = src[y * stride + (x >> 3)] & (0x80 >> (x & 7));
        const v = bit ? 255 : 0;
        const d = (y * width + x) * 4;
        dest[d] = v;
        dest[d + 1] = v;
        dest[d + 2] = v;
        dest[d + 3] = 255;
      }
    }
  } else {
    throw new Error(`unsupported image kind ${img.kind}`);
  }
  ctx.putImageData(imageData, 0, 0);
}

function encodeCanvas(img: DecodedImageObject, format: 'PNG' | 'JPEG', quality: number): string | null {
  const { width, height } = img;
  if (!width || !height) return null;
  if (width > MAX_CANVAS_SIDE || height > MAX_CANVAS_SIDE || width * height > MAX_CANVAS_AREA) return null;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  // JPEG has no alpha: without a white backdrop a transparent SMask region turns black.
  if (format === 'JPEG') {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
  }
  drawDecodedImage(ctx, img);
  const dataUrl = format === 'JPEG' ? canvas.toDataURL('image/jpeg', quality) : canvas.toDataURL('image/png');
  canvas.width = 0;
  canvas.height = 0;
  return dataUrl && dataUrl !== 'data:,' ? dataUrl : null;
}

function bytesToDataUrl(bytes: Uint8Array, mime: string): string {
  let binary = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + CHUNK)));
  }
  return `data:${mime};base64,${btoa(binary)}`;
}

// ---------------------------------------------------------------------------------------------
// Original JPEG streams (lossless path). pdf.js only exposes decoded pixels, so the DCTDecode
// bytes are read with pdf-lib from the same file and matched to pdf.js's images by drawing order
// (pdf.js numbers the images of a page in the order their `Do` operators are met, Form XObjects
// inlined) and verified by size.
// ---------------------------------------------------------------------------------------------

export interface JpegCandidate {
  width: number;
  height: number;
  bytes: Uint8Array;
}

/** Every image XObject `Do` of the page in drawing order (forms expanded); null = not a plain baseline/progressive RGB/Gray JPEG. */
export type DrawOrder = Array<JpegCandidate | null>;

function filterNames(dict: PDFDict): string[] {
  const filter = dict.lookup(PDFName.of('Filter'));
  if (filter instanceof PDFName) return [filter.decodeText()];
  if (filter instanceof PDFArray) {
    return filter.asArray().map((f) => (f instanceof PDFName ? f.decodeText() : '?'));
  }
  return [];
}

function colorSpaceIsRgbOrGray(doc: PDFDocument, dict: PDFDict): boolean {
  const cs = dict.lookup(PDFName.of('ColorSpace'));
  if (cs instanceof PDFName) {
    const n = cs.decodeText();
    return n === 'DeviceRGB' || n === 'DeviceGray' || n === 'CalRGB' || n === 'CalGray';
  }
  if (cs instanceof PDFArray && cs.size() >= 2) {
    const family = cs.lookup(0);
    if (family instanceof PDFName && family.decodeText() === 'ICCBased') {
      const icc = cs.lookup(1);
      const n = icc instanceof PDFStream ? icc.dict.lookup(PDFName.of('N')) : undefined;
      return n instanceof PDFNumber && (n.asNumber() === 3 || n.asNumber() === 1);
    }
  }
  return false;
}

function jpegSofIsBrowserDecodable(bytes: Uint8Array): boolean {
  // Baseline (C0), extended (C1) and progressive (C2) Huffman JPEGs decode everywhere; lossless
  // and arithmetic-coded variants do not.
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return false;
  let pos = 2;
  while (pos + 4 <= bytes.length) {
    if (bytes[pos] !== 0xff) return false;
    const marker = bytes[pos + 1];
    if (marker === 0xff) { pos += 1; continue; }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { pos += 2; continue; }
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) return true;
    if ((marker >= 0xc3 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) || marker === 0xda) return false;
    const length = (bytes[pos + 2] << 8) | bytes[pos + 3];
    if (length < 2) return false;
    pos += 2 + length;
  }
  return false;
}

function asJpegCandidate(doc: PDFDocument, stream: PDFStream): JpegCandidate | null {
  if (!(stream instanceof PDFRawStream)) return null;
  const dict = stream.dict;
  const filters = filterNames(dict);
  if (filters.length !== 1 || filters[0] !== 'DCTDecode') return null;
  if (dict.has(PDFName.of('SMask')) || dict.has(PDFName.of('Mask')) || dict.has(PDFName.of('Decode'))) return null;
  const bpc = dict.lookup(PDFName.of('BitsPerComponent'));
  if (bpc instanceof PDFNumber && bpc.asNumber() !== 8) return null;
  if (!colorSpaceIsRgbOrGray(doc, dict)) return null;
  const w = dict.lookup(PDFName.of('Width'));
  const h = dict.lookup(PDFName.of('Height'));
  if (!(w instanceof PDFNumber) || !(h instanceof PDFNumber)) return null;
  const bytes = stream.contents;
  if (!jpegSofIsBrowserDecodable(bytes)) return null;
  return { width: w.asNumber(), height: h.asNumber(), bytes };
}

function streamText(doc: PDFDocument, stream: PDFStream): string {
  const raw = stream instanceof PDFRawStream ? decodePDFRawStream(stream).decode() : stream.getContents();
  let text = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < raw.length; i += CHUNK) {
    text += String.fromCharCode.apply(null, Array.from(raw.subarray(i, i + CHUNK)));
  }
  return text;
}

const DO_OPERATOR = /\/([^\s/\[\]<>(){}%]+)\s+Do\b/g;

function walkContent(
  doc: PDFDocument,
  contentText: string,
  resources: PDFDict | undefined,
  out: DrawOrder,
  seen: Set<string>,
  visitedForms: Set<string>,
  depth: number,
): void {
  const xobjects = resources?.lookupMaybe(PDFName.of('XObject'), PDFDict);
  if (!xobjects) return;
  const re = new RegExp(DO_OPERATOR.source, 'g');
  let match: RegExpExecArray | null;
  while ((match = re.exec(contentText)) !== null) {
    const ref = xobjects.get(PDFName.of(match[1]));
    const key = ref instanceof PDFRef ? ref.toString() : `inline:${match[1]}:${depth}`;
    const stream = xobjects.lookupMaybe(PDFName.of(match[1]), PDFStream);
    if (!stream) continue;
    const subtype = stream.dict.lookup(PDFName.of('Subtype'));
    const subtypeName = subtype instanceof PDFName ? subtype.decodeText() : '';
    if (subtypeName === 'Form') {
      // pdf.js inlines the form's operators at this position; a form is parsed once per page.
      if (depth > 8 || visitedForms.has(key)) continue;
      visitedForms.add(key);
      try {
        walkContent(doc, streamText(doc, stream), stream.dict.lookupMaybe(PDFName.of('Resources'), PDFDict), out, seen, visitedForms, depth + 1);
      } catch {
        // unreadable form content: the remaining matches of this page are still in order
      }
      continue;
    }
    if (subtypeName !== 'Image') continue;
    if (seen.has(key)) continue; // pdf.js reuses the first object id for repeated draws
    seen.add(key);
    const isMask = stream.dict.lookup(PDFName.of('ImageMask'));
    if (isMask instanceof PDFBool && isMask.asBoolean()) {
      out.push(null); // stencil masks are `Do` ops as well and occupy a slot in pdf.js's order
      continue;
    }
    out.push(asJpegCandidate(doc, stream));
  }
}

/** Image XObjects of a page in pdf.js drawing order; a JPEG candidate when its original bytes can be reused, else null. Exported for tests. */
export function pageImageDrawOrder(doc: PDFDocument, pageIndex: number): DrawOrder {
  const out: DrawOrder = [];
  try {
    const page = doc.getPage(pageIndex);
    const contents = page.node.Contents();
    const streams: PDFStream[] = [];
    if (contents instanceof PDFArray) {
      for (let i = 0; i < contents.size(); i++) {
        const s = contents.lookup(i);
        if (s instanceof PDFStream) streams.push(s);
      }
    } else if (contents instanceof PDFStream) {
      streams.push(contents);
    }
    const text = streams.map((s) => streamText(doc, s)).join('\n');
    walkContent(doc, text, page.node.Resources(), out, new Set(), new Set(), 0);
  } catch {
    return [];
  }
  return out;
}

async function loadWithPdfLib(bytes: Uint8Array): Promise<PDFDocument | null> {
  try {
    const { PDFDocument: PdfLibDocument } = await import('pdf-lib');
    // ignoreEncryption: pdf.js already opened the file (owner-restricted PDFs have no user password);
    // if the streams are really encrypted the JPEG check below rejects them and the canvas path is used.
    return await PdfLibDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false, throwOnInvalidObject: false });
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------

/**
 * Extract embedded images from PDF
 * This function extracts actual embedded images from PDF pages, not page renders
 */
export async function extractImages(
  file: File | Blob,
  options: ExtractImagesOptions = {}
): Promise<ExtractedImageFile[]> {
  const { pageRange, format = 'PNG', quality = 0.92 } = options;
  if (typeof document === 'undefined') {
    throw new Error('Image extraction needs a browser (canvas) environment');
  }

  const fileBytes = new Uint8Array(await file.arrayBuffer());
  const pdfDoc: PDFDocumentProxy = await loadPdfDocument(fileBytes);
  const { OPS } = await getPdfjs();
  try {
    const totalPages = pdfDoc.numPages;
    const pagesToExtract = isAllPages(pageRange)
      ? Array.from({ length: totalPages }, (_, i) => i + 1)
      : parsePageRanges(pageRange, totalPages).map((i) => i + 1).sort((a, b) => a - b);

    // Only worth opening the file a second time when the original JPEG bytes can be used verbatim.
    const libDoc = format === 'JPEG' ? await loadWithPdfLib(fileBytes) : null;

    const extracted: ExtractedImageFile[] = [];
    const seenNames = new Set<string>();
    const seenContent = new Set<string>();

    const push = (dataUrl: string, pageNumber: number, width: number, height: number, source: ExtractedImageFile['source'], perPage: { n: number }) => {
      if (seenContent.has(dataUrl)) return;
      seenContent.add(dataUrl);
      extracted.push({
        dataUrl,
        pageNumber,
        index: ++perPage.n,
        format,
        mimeType: format === 'JPEG' ? 'image/jpeg' : 'image/png',
        width,
        height,
        source,
      });
    };

    for (const pageNumber of pagesToExtract) {
      let page: PDFPageProxy | null = null;
      try {
        page = await pdfDoc.getPage(pageNumber);
        const operatorList = await page.getOperatorList();
        const drawOrder = libDoc ? pageImageDrawOrder(libDoc, pageNumber - 1) : [];
        let drawSlot = 0;
        const perPage = { n: 0 };
        const pageNames = new Set<string>();
        // pdf.js hands repeated draws of one stencil mask the same args object, so identity tells
        // a new mask (one slot in content order) from a repeat.
        const masksSeen = new Set<unknown>();
        const countMaskSlot = (mask: unknown) => {
          if (mask === null || mask === undefined || masksSeen.has(mask)) return;
          masksSeen.add(mask);
          drawSlot++;
        };

        for (let i = 0; i < operatorList.fnArray.length; i++) {
          const fn = operatorList.fnArray[i];
          const args = operatorList.argsArray[i];

          if (fn === OPS.paintImageXObject || fn === OPS.paintImageXObjectRepeat) {
            const name = args?.[0];
            if (typeof name !== 'string') continue;
            const isNewOnPage = !pageNames.has(name);
            pageNames.add(name);
            // Each distinct image XObject of the page occupies one slot in content order.
            const candidate = isNewOnPage ? drawOrder[drawSlot++] ?? null : null;
            if (seenNames.has(name)) continue;
            seenNames.add(name);

            const img = await getImageObject(page, name);
            if (!img) continue;
            if (candidate && candidate.width === img.width && candidate.height === img.height) {
              push(bytesToDataUrl(candidate.bytes, 'image/jpeg'), pageNumber, img.width, img.height, 'original', perPage);
              continue;
            }
            const dataUrl = encodeCanvas(img, format, quality);
            if (dataUrl) push(dataUrl, pageNumber, img.width, img.height, 'canvas', perPage);
          } else if (fn === OPS.paintImageMaskXObject || fn === OPS.paintImageMaskXObjectRepeat) {
            // Stencil masks (scanned text, Type3-like art) are not pictures; keep the slot aligned.
            countMaskSlot(args?.[0]);
          } else if (fn === OPS.paintImageMaskXObjectGroup) {
            const group = Array.isArray(args?.[0]) ? args[0] : [];
            for (const mask of group) countMaskSlot(mask?.data ?? mask);
          } else if (fn === OPS.paintInlineImageXObject) {
            const img = args?.[0];
            if (!isDecodedImage(img)) continue;
            const dataUrl = encodeCanvas(img, format, quality);
            if (dataUrl) push(dataUrl, pageNumber, img.width, img.height, 'canvas', perPage);
          } else if (fn === OPS.paintInlineImageXObjectGroup) {
            const group = Array.isArray(args?.[0]) ? args[0] : [];
            for (const img of group) {
              if (!isDecodedImage(img)) continue;
              const dataUrl = encodeCanvas(img, format, quality);
              if (dataUrl) push(dataUrl, pageNumber, img.width, img.height, 'canvas', perPage);
            }
          }
        }
      } catch (err) {
        // A broken page must not hide the images of the others.
        console.warn(`extractImages: page ${pageNumber} skipped:`, err);
      } finally {
        // Bitmaps are closed by cleanup(); every draw above is synchronous, so this is safe here.
        page?.cleanup();
      }
    }

    return extracted;
  } finally {
    await pdfDoc.destroy().catch(() => undefined);
  }
}

/** File name of one extracted image inside the ZIP. */
export function extractedImageFileName(baseName: string, image: ExtractedImageFile): string {
  const ext = image.format === 'JPEG' ? 'jpg' : 'png';
  return `${baseName}_page_${image.pageNumber}_img_${image.index}.${ext}`;
}

/**
 * Download extracted images as ZIP
 */
export async function downloadExtractedImages(
  images: ExtractedImageFile[],
  baseName: string
): Promise<void> {
  if (images.length === 0) {
    throw new Error('No images to download');
  }

  const jszipModule = await import('jszip');
  const JSZip = jszipModule.default || jszipModule;
  const zip = new JSZip();

  for (const image of images) {
    const base64 = image.dataUrl.split(',')[1];
    if (!base64) continue;
    zip.file(extractedImageFileName(baseName, image), base64, { base64: true });
  }

  // PNG/JPEG are already compressed: STORE keeps the download instant.
  const zipBlob = await zip.generateAsync({ type: 'blob', compression: 'STORE' });
  const url = URL.createObjectURL(zipBlob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${baseName}_images.zip`;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
