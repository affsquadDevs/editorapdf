/**
 * Browser-side image recompression engine shared by Compress PDF and Optimize Images.
 *
 * Every image XObject reachable from the pages (page resources, inherited resources, Form XObjects,
 * tiling patterns, soft-mask groups and - optionally - annotation appearance streams) is decoded to
 * pixels in the browser, downscaled to a maximum longest side, re-encoded (JPEG for photographic
 * content, Flate for lossless sources with few colours) and written back OVER THE SAME object
 * reference, so every existing `/Name Do` keeps working and nothing is orphaned.
 *
 * Decoding happens without pdf-lib's lazy embedders: DCT streams go through createImageBitmap()
 * (after the EXIF segment is stripped - viewers ignore EXIF inside a PDF, browsers do not), lossless
 * streams are decoded with pdf-lib's filters plus a PNG-predictor pass and turned into ImageData.
 * Anything the engine cannot decode faithfully (JPX, JBIG2, CCITT, CMYK JPEG, Indexed / Separation
 * colour spaces, stencil masks, colour-key masks, non-default /Decode arrays, 16-bit SMasks with
 * /Matte ...) is left untouched: a skipped image is always better than a corrupted one.
 */
import {
  PDFArray,
  PDFBool,
  PDFContext,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFObject,
  PDFRawStream,
  PDFRef,
  PDFStream,
  decodePDFRawStream,
} from 'pdf-lib';

export interface ImageRecodeOptions {
  /** JPEG quality in 0..1 for photographic images. */
  quality: number;
  /** Longest side (px) after downscaling; smaller images are only re-encoded. Infinity = never downscale. */
  maxLongestSide: number;
  /**
   * A re-encoded image replaces the original only when its stream is at most this fraction of the
   * original stream size (default 0.95): a lossy round-trip that saves nothing is pure quality loss.
   */
  maxSizeRatio?: number;
  /** Also recode images painted by annotation appearance streams (default true). */
  includeAnnotations?: boolean;
  /** Images above this many pixels are skipped to keep memory bounded (default 40 MP). */
  maxSourcePixels?: number;
}

export interface ImageRecodeReport {
  /** Distinct image XObjects found. */
  found: number;
  /** Images whose stream was replaced. */
  recoded: number;
  /** Images left untouched (undecodable, or the re-encode was not smaller). */
  skipped: number;
  /** Sum of the stream sizes of the found images before / after. */
  bytesBefore: number;
  bytesAfter: number;
}

/* ------------------------------------------------------------------------------------------------ */
/* Resource walking                                                                                  */
/* ------------------------------------------------------------------------------------------------ */

export type ResourceHolderKind = 'page' | 'form' | 'pattern' | 'appearance' | 'softmask';

/** A page or a content stream (form, pattern, appearance) together with its own resources. */
export interface ResourceHolder {
  kind: ResourceHolderKind;
  /** The page leaf for pages, the stream for everything else. */
  node: PDFDict | PDFRawStream;
  /** Indirect reference of `node` when it has one. */
  ref: PDFRef | null;
  /** Resolved own /Resources (pages: inherited lookup), or null when there are none. */
  resources: PDFDict | null;
  /** The holder whose content paints this one (null for pages). */
  parent: ResourceHolder | null;
}

const N = PDFName.of;

function num(dict: PDFDict, key: string): number | null {
  const v = dict.lookup(N(key));
  return v instanceof PDFNumber ? v.asNumber() : null;
}

function resolveDict(ctx: PDFContext, obj: PDFObject | undefined): PDFDict | null {
  const resolved = obj instanceof PDFRef ? ctx.lookup(obj) : obj;
  return resolved instanceof PDFDict ? resolved : null;
}

function resolveStream(ctx: PDFContext, obj: PDFObject | undefined): PDFRawStream | null {
  const resolved = obj instanceof PDFRef ? ctx.lookup(obj) : obj;
  return resolved instanceof PDFRawStream ? resolved : null;
}

function subtypeOf(stream: PDFStream): PDFName | null {
  const s = stream.dict.lookup(N('Subtype'));
  return s instanceof PDFName ? s : null;
}

/**
 * Depth-first visit of every page and every content-bearing stream reachable from it. Each stream
 * is visited once (by ref, or by identity for direct objects), pages before their forms, so a
 * visitor can rely on `parent` being visited already.
 */
export function walkResourceHolders(
  doc: PDFDocument,
  opts: { includeAnnotations?: boolean } = {},
  visit: (holder: ResourceHolder) => void,
): void {
  const ctx = doc.context;
  const includeAnnotations = opts.includeAnnotations ?? true;
  const seenRefs = new Set<string>();
  const seenObjs = new Set<PDFRawStream>();

  const visitStream = (
    kind: ResourceHolderKind,
    refOrStream: PDFObject | undefined,
    parent: ResourceHolder | null,
  ): void => {
    const ref = refOrStream instanceof PDFRef ? refOrStream : null;
    const stream = resolveStream(ctx, refOrStream);
    if (!stream) return;
    if (ref) {
      const id = ref.toString();
      if (seenRefs.has(id)) return;
      seenRefs.add(id);
    } else {
      if (seenObjs.has(stream)) return;
      seenObjs.add(stream);
    }
    const holder: ResourceHolder = {
      kind,
      node: stream,
      ref,
      resources: resolveDict(ctx, stream.dict.get(N('Resources'))),
      parent,
    };
    visit(holder);
    visitResources(holder);
  };

  const visitResources = (holder: ResourceHolder): void => {
    const res = holder.resources;
    if (!res) return;
    const xobjects = resolveDict(ctx, res.get(N('XObject')));
    if (xobjects) {
      for (const [, value] of xobjects.entries()) {
        const stream = resolveStream(ctx, value);
        if (stream && subtypeOf(stream) === N('Form')) visitStream('form', value, holder);
      }
    }
    const patterns = resolveDict(ctx, res.get(N('Pattern')));
    if (patterns) {
      for (const [, value] of patterns.entries()) {
        const stream = resolveStream(ctx, value);
        // Only tiling patterns are content streams; shading patterns are plain dictionaries.
        if (stream) visitStream('pattern', value, holder);
      }
    }
    const extGStates = resolveDict(ctx, res.get(N('ExtGState')));
    if (extGStates) {
      for (const [, value] of extGStates.entries()) {
        const gs = resolveDict(ctx, value);
        const smask = gs ? resolveDict(ctx, gs.get(N('SMask'))) : null;
        if (smask) visitStream('softmask', smask.get(N('G')), holder);
      }
    }
  };

  const visitAppearances = (page: ResourceHolder, leaf: PDFDict): void => {
    const annots = leaf.lookup(N('Annots'));
    const arr = annots instanceof PDFRef ? ctx.lookup(annots) : annots;
    if (!(arr instanceof PDFArray)) return;
    for (let i = 0; i < arr.size(); i++) {
      const annot = resolveDict(ctx, arr.get(i));
      const ap = annot ? resolveDict(ctx, annot.get(N('AP'))) : null;
      if (!ap) continue;
      for (const key of ['N', 'R', 'D']) {
        const entry = ap.get(N(key));
        const resolved = entry instanceof PDFRef ? ctx.lookup(entry) : entry;
        if (resolved instanceof PDFRawStream) {
          visitStream('appearance', entry, page);
        } else if (resolved instanceof PDFDict) {
          // Appearance sub-dictionary: one stream per appearance state.
          for (const [, state] of resolved.entries()) visitStream('appearance', state, page);
        }
      }
    }
  };

  for (const page of doc.getPages()) {
    const leaf = page.node;
    const holder: ResourceHolder = {
      kind: 'page',
      node: leaf,
      ref: page.ref,
      resources: resolveDict(ctx, leaf.getInheritableAttribute(N('Resources'))),
      parent: null,
    };
    visit(holder);
    visitResources(holder);
    if (includeAnnotations) visitAppearances(holder, leaf);
  }
}

/** Every distinct image XObject reference reachable from the pages (see walkResourceHolders). */
export function collectImageXObjects(doc: PDFDocument, opts: { includeAnnotations?: boolean } = {}): PDFRef[] {
  const ctx = doc.context;
  const refs: PDFRef[] = [];
  const seen = new Set<string>();
  walkResourceHolders(doc, opts, (holder) => {
    const xobjects = holder.resources ? resolveDict(ctx, holder.resources.get(N('XObject'))) : null;
    if (!xobjects) return;
    for (const [, value] of xobjects.entries()) {
      if (!(value instanceof PDFRef)) continue; // a direct image stream cannot be re-assigned in place
      const stream = resolveStream(ctx, value);
      if (!stream || subtypeOf(stream) !== N('Image')) continue;
      const id = value.toString();
      if (seen.has(id)) continue;
      seen.add(id);
      refs.push(value);
    }
  });
  return refs;
}

/* ------------------------------------------------------------------------------------------------ */
/* Browser capability + canvas helpers                                                               */
/* ------------------------------------------------------------------------------------------------ */

type AnyCanvas = HTMLCanvasElement | OffscreenCanvas;
type AnyContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** True when the current runtime can decode and re-encode raster images (browser main thread / worker). */
export function isImageRecodeSupported(): boolean {
  const g = globalThis as unknown as Record<string, unknown>;
  if (typeof g.createImageBitmap !== 'function') return false;
  const doc = g.document as { createElement?: unknown } | undefined;
  return typeof doc?.createElement === 'function' || typeof g.OffscreenCanvas === 'function';
}

function makeCanvas(width: number, height: number): AnyCanvas {
  const g = globalThis as unknown as { document?: { createElement(tag: string): unknown }; OffscreenCanvas?: unknown };
  if (typeof g.document?.createElement === 'function') {
    const canvas = g.document.createElement('canvas') as HTMLCanvasElement;
    canvas.width = width;
    canvas.height = height;
    return canvas;
  }
  return new OffscreenCanvas(width, height);
}

function context2d(canvas: AnyCanvas): AnyContext {
  const ctx = (canvas as HTMLCanvasElement).getContext('2d') as AnyContext | null;
  if (!ctx) throw new Error('2D canvas context unavailable');
  return ctx;
}

async function encodeCanvas(canvas: AnyCanvas, type: 'image/jpeg' | 'image/png', quality?: number): Promise<Uint8Array> {
  const asBlob = async (): Promise<Blob> => {
    const c = canvas as HTMLCanvasElement & { convertToBlob?: (o: { type: string; quality?: number }) => Promise<Blob> };
    if (typeof c.toBlob === 'function') {
      return new Promise<Blob>((resolve, reject) => {
        c.toBlob((b) => (b ? resolve(b) : reject(new Error('canvas encoding failed'))), type, quality);
      });
    }
    if (typeof c.convertToBlob === 'function') return c.convertToBlob({ type, quality });
    throw new Error('canvas encoding unavailable');
  };
  return new Uint8Array(await (await asBlob()).arrayBuffer());
}

/* ------------------------------------------------------------------------------------------------ */
/* JPEG (DCT) helpers                                                                                */
/* ------------------------------------------------------------------------------------------------ */

interface JpegInfo {
  components: number;
  width: number;
  height: number;
  /** The file with every EXIF (APP1) segment removed. */
  withoutExif: Uint8Array;
}

/** Parses the marker segments up to SOS; returns null when the bytes are not a baseline/progressive JPEG. */
export function inspectJpeg(bytes: Uint8Array): JpegInfo | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  const keep: Array<[number, number]> = [[0, 2]];
  let pos = 2;
  let components = 0;
  let width = 0;
  let height = 0;
  let sawSof = false;
  while (pos + 4 <= bytes.length) {
    if (bytes[pos] !== 0xff) return null;
    const marker = bytes[pos + 1];
    if (marker === 0xff) { pos++; continue; } // fill byte
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      keep.push([pos, pos + 2]);
      pos += 2;
      continue;
    }
    const length = (bytes[pos + 2] << 8) | bytes[pos + 3];
    if (length < 2 || pos + 2 + length > bytes.length) return null;
    const segmentEnd = pos + 2 + length;
    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf);
    if (isSof && !sawSof) {
      sawSof = true;
      height = (bytes[pos + 5] << 8) | bytes[pos + 6];
      width = (bytes[pos + 7] << 8) | bytes[pos + 8];
      components = bytes[pos + 9];
    }
    const isExif =
      marker === 0xe1 && length >= 8 &&
      bytes[pos + 4] === 0x45 && bytes[pos + 5] === 0x78 && bytes[pos + 6] === 0x69 && bytes[pos + 7] === 0x66;
    if (!isExif) keep.push([pos, segmentEnd]);
    pos = segmentEnd;
    if (marker === 0xda) {
      // Start of scan: entropy-coded data follows, copy the rest verbatim.
      keep.push([pos, bytes.length]);
      break;
    }
  }
  if (!sawSof || width < 1 || height < 1) return null;
  const total = keep.reduce((n, [a, b]) => n + (b - a), 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const [a, b] of keep) { out.set(bytes.subarray(a, b), o); o += b - a; }
  return { components, width, height, withoutExif: out };
}

/* ------------------------------------------------------------------------------------------------ */
/* Lossless (Flate & co.) helpers                                                                    */
/* ------------------------------------------------------------------------------------------------ */

const LOSSLESS_FILTERS = new Set(['FlateDecode', 'Fl', 'LZWDecode', 'LZW', 'RunLengthDecode', 'RL', 'ASCII85Decode', 'A85', 'ASCIIHexDecode', 'AHx']);

function filterNames(dict: PDFDict, ctx: PDFContext): string[] | null {
  const raw = dict.get(N('Filter'));
  const f = raw instanceof PDFRef ? ctx.lookup(raw) : raw;
  if (!f) return [];
  if (f instanceof PDFName) return [f.decodeText()];
  if (f instanceof PDFArray) {
    const names: string[] = [];
    for (let i = 0; i < f.size(); i++) {
      const item = f.lookup(i);
      if (!(item instanceof PDFName)) return null;
      names.push(item.decodeText());
    }
    return names;
  }
  return null;
}

function decodeParms(dict: PDFDict, ctx: PDFContext): PDFDict | null {
  const raw = dict.get(N('DecodeParms')) ?? dict.get(N('DP'));
  const p = raw instanceof PDFRef ? ctx.lookup(raw) : raw;
  if (p instanceof PDFDict) return p;
  if (p instanceof PDFArray) {
    // One entry per filter; the predictor belongs to the last (Flate/LZW) one.
    for (let i = p.size() - 1; i >= 0; i--) {
      const d = p.lookup(i);
      if (d instanceof PDFDict) return d;
    }
  }
  return null;
}

/** Undo PNG predictors (Predictor >= 10). Returns null for TIFF predictor 2 or malformed data. */
export function undoPngPredictor(data: Uint8Array, colors: number, bpc: number, columns: number): Uint8Array | null {
  const bpp = Math.max(1, Math.ceil((colors * bpc) / 8));
  const rowLen = Math.ceil((colors * bpc * columns) / 8);
  const rows = Math.floor(data.length / (rowLen + 1));
  if (rows < 1) return null;
  const out = new Uint8Array(rows * rowLen);
  let prev = new Uint8Array(rowLen);
  for (let r = 0; r < rows; r++) {
    const type = data[r * (rowLen + 1)];
    const src = data.subarray(r * (rowLen + 1) + 1, (r + 1) * (rowLen + 1));
    const row = out.subarray(r * rowLen, (r + 1) * rowLen);
    switch (type) {
      case 0:
        row.set(src);
        break;
      case 1:
        for (let i = 0; i < rowLen; i++) row[i] = (src[i] + (i >= bpp ? row[i - bpp] : 0)) & 0xff;
        break;
      case 2:
        for (let i = 0; i < rowLen; i++) row[i] = (src[i] + prev[i]) & 0xff;
        break;
      case 3:
        for (let i = 0; i < rowLen; i++) row[i] = (src[i] + (((i >= bpp ? row[i - bpp] : 0) + prev[i]) >> 1)) & 0xff;
        break;
      case 4:
        for (let i = 0; i < rowLen; i++) {
          const a = i >= bpp ? row[i - bpp] : 0;
          const b = prev[i];
          const c = i >= bpp ? prev[i - bpp] : 0;
          const p = a + b - c;
          const pa = Math.abs(p - a);
          const pb = Math.abs(p - b);
          const pc = Math.abs(p - c);
          const pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
          row[i] = (src[i] + pred) & 0xff;
        }
        break;
      default:
        return null;
    }
    prev = row;
  }
  return out;
}

type ColorModel = 'gray' | 'rgb' | 'cmyk';

/** Maps a /ColorSpace entry to a simple device model, or null for anything that needs a lookup table. */
function colorModelOf(cs: PDFObject | undefined, ctx: PDFContext): ColorModel | null {
  const resolved = cs instanceof PDFRef ? ctx.lookup(cs) : cs;
  if (resolved instanceof PDFName) {
    switch (resolved.decodeText()) {
      case 'DeviceGray': case 'G': case 'CalGray': return 'gray';
      case 'DeviceRGB': case 'RGB': case 'CalRGB': return 'rgb';
      case 'DeviceCMYK': case 'CMYK': return 'cmyk';
      default: return null;
    }
  }
  if (resolved instanceof PDFArray && resolved.size() >= 1) {
    const family = resolved.lookup(0);
    if (!(family instanceof PDFName)) return null;
    switch (family.decodeText()) {
      case 'ICCBased': {
        const profile = resolved.size() > 1 ? resolveStream(ctx, resolved.get(1)) : null;
        const n = profile ? num(profile.dict, 'N') : null;
        // The ICC profile is dropped on re-encode; sRGB-like profiles are what documents carry in
        // practice, CMYK profiles are not something a canvas can honour, so only 1 and 3 qualify.
        return n === 1 ? 'gray' : n === 3 ? 'rgb' : null;
      }
      case 'CalGray': return 'gray';
      case 'CalRGB': return 'rgb';
      case 'DeviceGray': case 'G': return 'gray';
      case 'DeviceRGB': case 'RGB': return 'rgb';
      case 'DeviceCMYK': case 'CMYK': return 'cmyk';
      default: return null; // Indexed, Separation, DeviceN, Lab, Pattern
    }
  }
  return null;
}

const COMPONENTS: Record<ColorModel, number> = { gray: 1, rgb: 3, cmyk: 4 };

function decodeArray(dict: PDFDict, ctx: PDFContext): number[] | null {
  const raw = dict.get(N('Decode')) ?? dict.get(N('D'));
  const d = raw instanceof PDFRef ? ctx.lookup(raw) : raw;
  if (!d) return null;
  if (!(d instanceof PDFArray)) return [];
  const out: number[] = [];
  for (let i = 0; i < d.size(); i++) {
    const v = d.lookup(i);
    if (!(v instanceof PDFNumber)) return [];
    out.push(v.asNumber());
  }
  return out;
}

function isDefaultDecode(decode: number[] | null, components: number): boolean {
  if (!decode) return true;
  if (decode.length !== components * 2) return false;
  for (let i = 0; i < components; i++) if (decode[2 * i] !== 0 || decode[2 * i + 1] !== 1) return false;
  return true;
}

/** Reads packed samples (1/2/4/8/16 bpc) into 8-bit RGBA, applying /Decode and CMYK conversion. */
function samplesToRgba(
  samples: Uint8Array,
  width: number,
  height: number,
  bpc: number,
  model: ColorModel,
  decode: number[] | null,
): Uint8ClampedArray | null {
  const nc = COMPONENTS[model];
  const rowBytes = Math.ceil((width * nc * bpc) / 8);
  if (samples.length < rowBytes * height) return null;
  const maxVal = bpc === 16 ? 65535 : (1 << bpc) - 1;
  const dec = decode && decode.length === nc * 2 ? decode : null;
  const rgba = new Uint8ClampedArray(width * height * 4);
  const comp = new Float32Array(nc);
  for (let y = 0; y < height; y++) {
    const rowStart = y * rowBytes;
    let bitPos = rowStart * 8;
    for (let x = 0; x < width; x++) {
      for (let c = 0; c < nc; c++) {
        let v: number;
        if (bpc === 8) {
          v = samples[bitPos >> 3];
          bitPos += 8;
        } else if (bpc === 16) {
          v = (samples[bitPos >> 3] << 8) | samples[(bitPos >> 3) + 1];
          bitPos += 16;
        } else {
          const byte = samples[bitPos >> 3];
          const shift = 8 - bpc - (bitPos & 7);
          v = (byte >> shift) & maxVal;
          bitPos += bpc;
        }
        let f = v / maxVal; // 0..1
        if (dec) f = dec[2 * c] + f * (dec[2 * c + 1] - dec[2 * c]);
        comp[c] = f;
      }
      const o = (y * width + x) * 4;
      if (model === 'gray') {
        const g = comp[0] * 255;
        rgba[o] = g; rgba[o + 1] = g; rgba[o + 2] = g;
      } else if (model === 'rgb') {
        rgba[o] = comp[0] * 255; rgba[o + 1] = comp[1] * 255; rgba[o + 2] = comp[2] * 255;
      } else {
        const k = 1 - comp[3];
        rgba[o] = 255 * (1 - comp[0]) * k;
        rgba[o + 1] = 255 * (1 - comp[1]) * k;
        rgba[o + 2] = 255 * (1 - comp[2]) * k;
      }
      rgba[o + 3] = 255;
    }
  }
  return rgba;
}

/* ------------------------------------------------------------------------------------------------ */
/* Decoding an image XObject to a canvas                                                             */
/* ------------------------------------------------------------------------------------------------ */

interface DecodedSource {
  width: number;
  height: number;
  /** 'jpeg' sources are lossy already; 'lossless' sources may stay lossless. */
  kind: 'jpeg' | 'lossless';
  /** Number of colour channels of the source (1 = gray). */
  channels: number;
  /** For lossless sources: the raw RGBA, so colour statistics come from the data itself. */
  rgba: Uint8ClampedArray | null;
  /** Renders the source scaled to tw x th on a fresh canvas. */
  draw(tw: number, th: number): AnyCanvas;
  close(): void;
}

interface ImageDesc {
  width: number;
  height: number;
  bpc: number;
  filters: string[];
  model: ColorModel | null;
  decode: number[] | null;
}

function describeImage(stream: PDFRawStream, ctx: PDFContext): ImageDesc | null {
  const dict = stream.dict;
  const width = num(dict, 'Width') ?? num(dict, 'W');
  const height = num(dict, 'Height') ?? num(dict, 'H');
  if (!width || !height || width < 1 || height < 1 || !Number.isInteger(width) || !Number.isInteger(height)) return null;
  const filters = filterNames(dict, ctx);
  if (!filters) return null;
  const bpc = num(dict, 'BitsPerComponent') ?? num(dict, 'BPC') ?? 8;
  return {
    width,
    height,
    bpc,
    filters,
    model: colorModelOf(dict.get(N('ColorSpace')) ?? dict.get(N('CS')), ctx),
    decode: decodeArray(dict, ctx),
  };
}

async function decodeJpegSource(stream: PDFRawStream, desc: ImageDesc): Promise<DecodedSource | null> {
  const info = inspectJpeg(stream.getContents());
  if (!info) return null;
  // CMYK / YCCK JPEGs: browsers apply Adobe's inversion heuristics that do not match PDF semantics.
  if (info.components !== 1 && info.components !== 3) return null;
  if (!isDefaultDecode(desc.decode, info.components)) return null;
  const blob = new Blob([info.withoutExif as BlobPart], { type: 'image/jpeg' });
  const bitmap = await createImageBitmap(blob);
  if (bitmap.width !== info.width || bitmap.height !== info.height) {
    bitmap.close(); // an orientation transform was still applied: pixels no longer match the PDF's
    return null;
  }
  return {
    width: bitmap.width,
    height: bitmap.height,
    kind: 'jpeg',
    channels: info.components,
    rgba: null,
    draw: (tw, th) => {
      // One draw from the bitmap: Skia's high-quality mode resamples with mipmaps, so a single
      // step is as smooth as iterative halving for decoded bitmaps.
      const canvas = makeCanvas(tw, th);
      const c = context2d(canvas);
      c.imageSmoothingEnabled = true;
      c.imageSmoothingQuality = 'high';
      c.drawImage(bitmap, 0, 0, tw, th);
      return canvas;
    },
    close: () => bitmap.close(),
  };
}

function decodeLosslessSamples(stream: PDFRawStream, desc: ImageDesc, ctx: PDFContext): Uint8Array | null {
  for (const f of desc.filters) if (!LOSSLESS_FILTERS.has(f)) return null;
  let samples: Uint8Array;
  if (desc.filters.length === 0) {
    samples = stream.getContents();
  } else {
    const decoded = decodePDFRawStream(stream) as unknown as { decode(): Uint8Array };
    samples = decoded.decode();
  }
  const parms = decodeParms(stream.dict, ctx);
  const predictor = parms ? num(parms, 'Predictor') ?? 1 : 1;
  if (predictor >= 10) {
    const colors = parms ? num(parms, 'Colors') ?? 1 : 1;
    const bpc = parms ? num(parms, 'BitsPerComponent') ?? 8 : 8;
    const columns = parms ? num(parms, 'Columns') ?? 1 : 1;
    const un = undoPngPredictor(samples, colors, bpc, columns);
    if (!un) return null;
    samples = un;
  } else if (predictor !== 1) {
    return null; // TIFF predictor: rare, not worth the risk
  }
  return samples;
}

function decodeLosslessSource(stream: PDFRawStream, desc: ImageDesc, ctx: PDFContext): DecodedSource | null {
  if (!desc.model) return null;
  if (![1, 2, 4, 8, 16].includes(desc.bpc)) return null;
  const samples = decodeLosslessSamples(stream, desc, ctx);
  if (!samples) return null;
  const rgba = samplesToRgba(samples, desc.width, desc.height, desc.bpc, desc.model, desc.decode);
  if (!rgba) return null;
  const canvas = makeCanvas(desc.width, desc.height);
  context2d(canvas).putImageData(new ImageData(rgba as unknown as Uint8ClampedArray<ArrayBuffer>, desc.width, desc.height), 0, 0);
  return {
    width: desc.width,
    height: desc.height,
    kind: 'lossless',
    channels: COMPONENTS[desc.model],
    rgba,
    draw: (tw, th) => scaleCanvas(canvas, desc.width, desc.height, tw, th),
    close: () => undefined,
  };
}

async function decodeImageSource(stream: PDFRawStream, desc: ImageDesc, ctx: PDFContext): Promise<DecodedSource | null> {
  const last = desc.filters[desc.filters.length - 1];
  if (last === 'DCTDecode' || last === 'DCT') {
    if (desc.filters.length !== 1) return null; // chained filters before DCT: rare, skip
    // Unknown colour space on a JPEG (Indexed, Separation ...): the pixels do not mean what the browser decodes.
    if (desc.model === null) return null;
    return decodeJpegSource(stream, desc);
  }
  return decodeLosslessSource(stream, desc, ctx);
}

/* ------------------------------------------------------------------------------------------------ */
/* Scaling + encoding                                                                                */
/* ------------------------------------------------------------------------------------------------ */

function targetSize(width: number, height: number, maxLongestSide: number): { tw: number; th: number } {
  const longest = Math.max(width, height);
  if (!Number.isFinite(maxLongestSide) || maxLongestSide <= 0 || longest <= maxLongestSide) return { tw: width, th: height };
  const scale = maxLongestSide / longest;
  return { tw: Math.max(1, Math.round(width * scale)), th: Math.max(1, Math.round(height * scale)) };
}

/** Draws `source` scaled onto a fresh canvas; halves in steps so strong downscales stay smooth. */
function scaleCanvas(source: AnyCanvas, sw: number, sh: number, tw: number, th: number): AnyCanvas {
  let current = source;
  let cw = sw;
  let ch = sh;
  while (cw / 2 >= tw && ch / 2 >= th && cw > 2 && ch > 2) {
    const nw = Math.max(tw, Math.floor(cw / 2));
    const nh = Math.max(th, Math.floor(ch / 2));
    const step = makeCanvas(nw, nh);
    const c = context2d(step);
    c.imageSmoothingEnabled = true;
    c.imageSmoothingQuality = 'high';
    c.drawImage(current as CanvasImageSource, 0, 0, cw, ch, 0, 0, nw, nh);
    current = step;
    cw = nw;
    ch = nh;
  }
  if (cw === tw && ch === th) return current;
  const out = makeCanvas(tw, th);
  const c = context2d(out);
  c.imageSmoothingEnabled = true;
  c.imageSmoothingQuality = 'high';
  c.drawImage(current as CanvasImageSource, 0, 0, cw, ch, 0, 0, tw, th);
  return out;
}

/** Up to ~4096 evenly spread pixels of an RGBA buffer: distinct colour count and whether all are gray. */
function sampleColours(rgba: Uint8ClampedArray, limit = 4096): { distinct: number; gray: boolean } {
  const pixels = rgba.length / 4;
  const step = Math.max(1, Math.floor(pixels / limit));
  const seen = new Set<number>();
  let gray = true;
  for (let i = 0; i < pixels; i += step) {
    const o = i * 4;
    const r = rgba[o];
    const g = rgba[o + 1];
    const b = rgba[o + 2];
    if (r !== g || g !== b) gray = false;
    seen.add((r << 16) | (g << 8) | b);
    if (seen.size > 512 && !gray) break;
  }
  return { distinct: seen.size, gray };
}

function rgbaToSamples(rgba: Uint8ClampedArray, channels: 1 | 3): Uint8Array {
  const pixels = rgba.length / 4;
  const out = new Uint8Array(pixels * channels);
  for (let i = 0; i < pixels; i++) {
    const o = i * 4;
    if (channels === 1) {
      out[i] = rgba[o];
    } else {
      out[i * 3] = rgba[o];
      out[i * 3 + 1] = rgba[o + 1];
      out[i * 3 + 2] = rgba[o + 2];
    }
  }
  return out;
}

interface EncodedImage {
  stream: PDFRawStream;
  size: number;
}

function imageDict(width: number, height: number, colorSpace: 'DeviceRGB' | 'DeviceGray'): Record<string, string | number> {
  return { Type: 'XObject', Subtype: 'Image', Width: width, Height: height, ColorSpace: colorSpace, BitsPerComponent: 8 };
}

async function encodeTarget(
  ctx: PDFContext,
  source: DecodedSource,
  tw: number,
  th: number,
  quality: number,
): Promise<EncodedImage | null> {
  const scaled = source.draw(tw, th);
  let lossless: EncodedImage | null = null;
  if (source.kind === 'lossless' && source.rgba) {
    const stats = sampleColours(source.rgba);
    // Few-colour artwork (diagrams, screenshots, scanned text) stays lossless: JPEG would ring and
    // the Flate stream is usually smaller anyway.
    if (stats.distinct <= 256) {
      const c = context2d(scaled);
      const data = c.getImageData(0, 0, tw, th).data;
      const channels: 1 | 3 = stats.gray ? 1 : 3;
      const samples = rgbaToSamples(data, channels);
      const stream = ctx.flateStream(samples, imageDict(tw, th, channels === 1 ? 'DeviceGray' : 'DeviceRGB'));
      lossless = { stream, size: stream.getContents().length };
      if (stats.gray || stats.distinct <= 16) return lossless;
    }
  }
  const q = Math.min(1, Math.max(0.05, quality));
  const jpeg = await encodeCanvas(scaled, 'image/jpeg', q);
  const jpegStream = ctx.stream(jpeg, { ...imageDict(tw, th, 'DeviceRGB'), Filter: 'DCTDecode' });
  const candidate: EncodedImage = { stream: jpegStream, size: jpeg.length };
  if (lossless && lossless.size <= candidate.size) return lossless;
  return candidate;
}

/* ------------------------------------------------------------------------------------------------ */
/* Soft masks                                                                                        */
/* ------------------------------------------------------------------------------------------------ */

/**
 * Downscales an /SMask to the base image's new size when it is larger than that and decodable as a
 * plain 8-bit gray image. Anything else is left alone - a mask is mapped onto the unit square, so a
 * mismatch in resolution is legal, only wasteful.
 */
async function downscaleSoftMask(ctx: PDFContext, smaskRef: PDFRef, tw: number, th: number): Promise<void> {
  const smask = resolveStream(ctx, smaskRef);
  if (!smask) return;
  const dict = smask.dict;
  if (dict.has(N('Matte')) || dict.has(N('Decode'))) return;
  const desc = describeImage(smask, ctx);
  if (!desc || desc.model !== 'gray' || desc.bpc !== 8) return;
  if (Math.max(desc.width, desc.height) <= Math.max(tw, th)) return;
  const source = await decodeImageSource(smask, desc, ctx);
  if (!source) return;
  const { tw: mw, th: mh } = targetSize(desc.width, desc.height, Math.max(tw, th));
  const scaled = source.draw(mw, mh);
  source.close();
  const data = context2d(scaled).getImageData(0, 0, mw, mh).data;
  const stream = ctx.flateStream(rgbaToSamples(data, 1), imageDict(mw, mh, 'DeviceGray'));
  if (stream.getContents().length >= smask.getContents().length) return;
  ctx.assign(smaskRef, stream);
}

/* ------------------------------------------------------------------------------------------------ */
/* Main entry point                                                                                  */
/* ------------------------------------------------------------------------------------------------ */

const CARRIED_KEYS = ['SMask', 'Mask', 'Interpolate', 'I', 'Intent', 'OC', 'Metadata', 'StructParent', 'Name'];

async function recodeOne(ctx: PDFContext, ref: PDFRef, opts: Required<ImageRecodeOptions>): Promise<{ before: number; after: number; recoded: boolean }> {
  const stream = resolveStream(ctx, ref);
  if (!stream) return { before: 0, after: 0, recoded: false };
  const before = stream.getContents().length;
  const dict = stream.dict;
  const untouched = { before, after: before, recoded: false };

  const imageMask = dict.lookup(N('ImageMask')) ?? dict.lookup(N('IM'));
  if (imageMask instanceof PDFBool && imageMask.asBoolean()) return untouched; // stencil mask: 1-bit by definition
  const mask = dict.get(N('Mask'));
  const maskResolved = mask instanceof PDFRef ? ctx.lookup(mask) : mask;
  if (maskResolved instanceof PDFArray) return untouched; // colour-key masking refers to exact sample values
  if (dict.has(N('Alternates')) || dict.has(N('OPI'))) return untouched;

  const desc = describeImage(stream, ctx);
  if (!desc) return untouched;
  if (desc.width * desc.height > opts.maxSourcePixels) return untouched;
  const isDct = desc.filters.length === 1 && (desc.filters[0] === 'DCTDecode' || desc.filters[0] === 'DCT');
  if (!isDct) {
    for (const f of desc.filters) if (!LOSSLESS_FILTERS.has(f)) return untouched; // JPX, JBIG2, CCITT, chained DCT
  }

  const source = await decodeImageSource(stream, desc, ctx);
  if (!source) return untouched;

  const { tw, th } = targetSize(source.width, source.height, opts.maxLongestSide);
  let encoded: EncodedImage | null;
  try {
    encoded = await encodeTarget(ctx, source, tw, th, opts.quality);
  } finally {
    source.close();
  }
  if (!encoded) return untouched;
  const downscaled = tw !== source.width || th !== source.height;
  if (encoded.size > before * opts.maxSizeRatio) return untouched;

  for (const key of CARRIED_KEYS) {
    const v = dict.get(N(key));
    if (v !== undefined) encoded.stream.dict.set(N(key), v);
  }
  ctx.assign(ref, encoded.stream);

  const smaskRef = dict.get(N('SMask'));
  if (downscaled && smaskRef instanceof PDFRef) {
    try {
      await downscaleSoftMask(ctx, smaskRef, tw, th);
    } catch {
      /* the original mask stays */
    }
  }
  return { before, after: encoded.size, recoded: true };
}

/**
 * Recompress every reachable image XObject in place. Never throws for a single bad image; when the
 * runtime cannot decode images at all (Node, no canvas) every image is reported as skipped.
 */
export async function recodeImagesInDocument(doc: PDFDocument, options: ImageRecodeOptions): Promise<ImageRecodeReport> {
  const opts: Required<ImageRecodeOptions> = {
    quality: options.quality,
    maxLongestSide: options.maxLongestSide,
    maxSizeRatio: options.maxSizeRatio ?? 0.95,
    includeAnnotations: options.includeAnnotations ?? true,
    maxSourcePixels: options.maxSourcePixels ?? 40_000_000,
  };
  const refs = collectImageXObjects(doc, { includeAnnotations: opts.includeAnnotations });
  const report: ImageRecodeReport = { found: refs.length, recoded: 0, skipped: 0, bytesBefore: 0, bytesAfter: 0 };
  const supported = isImageRecodeSupported();
  for (const ref of refs) {
    let result: { before: number; after: number; recoded: boolean };
    if (!supported) {
      const stream = resolveStream(doc.context, ref);
      const size = stream ? stream.getContents().length : 0;
      result = { before: size, after: size, recoded: false };
    } else {
      try {
        result = await recodeOne(doc.context, ref, opts);
      } catch {
        const stream = resolveStream(doc.context, ref);
        const size = stream ? stream.getContents().length : 0;
        result = { before: size, after: size, recoded: false };
      }
    }
    report.bytesBefore += result.before;
    report.bytesAfter += result.after;
    if (result.recoded) report.recoded++;
    else report.skipped++;
  }
  return report;
}

/* ------------------------------------------------------------------------------------------------ */
/* Stream deflation (shared by Compress)                                                             */
/* ------------------------------------------------------------------------------------------------ */

/**
 * Flate-compresses every unfiltered stream whose dictionary allows it (XMP metadata is kept readable
 * on purpose - PDF/A requires it uncompressed). Returns the number of streams rewritten.
 */
export function deflateUnfilteredStreams(doc: PDFDocument): number {
  const ctx = doc.context;
  let count = 0;
  for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue;
    const dict = obj.dict;
    if (dict.has(N('Filter')) || dict.has(N('F'))) continue;
    const type = dict.lookup(N('Type'));
    if (type === N('Metadata') || type === N('XRef')) continue;
    const contents = obj.getContents();
    if (contents.length < 64) continue;
    const deflated = ctx.flateStream(contents);
    if (deflated.getContents().length >= contents.length) continue;
    for (const [key, value] of dict.entries()) {
      if (key === N('Length') || key === N('DecodeParms') || key === N('DP')) continue;
      deflated.dict.set(key, value);
    }
    ctx.assign(ref, deflated);
    count++;
  }
  return count;
}
