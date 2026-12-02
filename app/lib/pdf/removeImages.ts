import {
  PDFArray,
  PDFContext,
  PDFDict,
  PDFName,
  PDFObject,
  PDFRawStream,
  PDFRef,
  decodePDFRawStream,
} from 'pdf-lib';
import { loadPdfLib } from './pdfErrors';
import { pruneUnreachableObjects } from './pageOps';
import { walkResourceHolders, type ResourceHolder } from './imageRecode';

export interface RemoveImagesOptions {
  /** Also strip images painted by annotation appearance streams (stamps, pasted signatures). Default true. */
  includeAnnotations?: boolean;
}

export interface RemoveImagesResult {
  bytes: Uint8Array;
  originalSize: number;
  resultSize: number;
  /** Distinct image XObjects removed from the file. */
  imagesRemoved: number;
  /** Inline (BI … ID … EI) images removed from content streams. */
  inlineImagesRemoved: number;
}

/* ------------------------------------------------------------------------------------------------ */
/* Content-stream tokenizer                                                                          */
/* ------------------------------------------------------------------------------------------------ */

const WS = new Set([0x00, 0x09, 0x0a, 0x0c, 0x0d, 0x20]);
const DELIM = new Set([0x28, 0x29, 0x3c, 0x3e, 0x5b, 0x5d, 0x7b, 0x7d, 0x2f, 0x25]); // ( ) < > [ ] { } / %

const isWs = (b: number) => WS.has(b);
const isRegular = (b: number) => !WS.has(b) && !DELIM.has(b);

/** End offset (exclusive) of a literal string starting at `pos` (which holds '('). */
function skipLiteralString(bytes: Uint8Array, pos: number): number {
  let depth = 0;
  let i = pos;
  while (i < bytes.length) {
    const b = bytes[i];
    if (b === 0x5c) { i += 2; continue; } // backslash escape
    if (b === 0x28) depth++;
    else if (b === 0x29) {
      depth--;
      if (depth === 0) return i + 1;
    }
    i++;
  }
  return bytes.length;
}

function skipHexString(bytes: Uint8Array, pos: number): number {
  let i = pos + 1;
  while (i < bytes.length && bytes[i] !== 0x3e) i++;
  return Math.min(bytes.length, i + 1);
}

function skipComment(bytes: Uint8Array, pos: number): number {
  let i = pos;
  while (i < bytes.length && bytes[i] !== 0x0a && bytes[i] !== 0x0d) i++;
  return i;
}

function regularRunEnd(bytes: Uint8Array, pos: number): number {
  let i = pos;
  while (i < bytes.length && isRegular(bytes[i])) i++;
  return i;
}

function latin1(bytes: Uint8Array, start: number, end: number): string {
  let s = '';
  for (let i = start; i < end; i++) s += String.fromCharCode(bytes[i]);
  return s;
}

/** Decodes a name token (without the leading '/'), resolving #xx escapes. */
function decodeName(raw: string): string {
  return raw.replace(/#([0-9a-fA-F]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
}

interface Token {
  kind: 'name' | 'number' | 'operator' | 'other';
  start: number;
  end: number;
  text: string;
}

/** Reads one token at `pos` (which must not be whitespace); returns null at end of input. */
function readToken(bytes: Uint8Array, pos: number): Token | null {
  if (pos >= bytes.length) return null;
  const b = bytes[pos];
  if (b === 0x25) return { kind: 'other', start: pos, end: skipComment(bytes, pos), text: '' };
  if (b === 0x28) return { kind: 'other', start: pos, end: skipLiteralString(bytes, pos), text: '' };
  if (b === 0x3c) {
    if (bytes[pos + 1] === 0x3c) return { kind: 'other', start: pos, end: pos + 2, text: '<<' };
    return { kind: 'other', start: pos, end: skipHexString(bytes, pos), text: '' };
  }
  if (b === 0x3e) {
    const end = bytes[pos + 1] === 0x3e ? pos + 2 : pos + 1;
    return { kind: 'other', start: pos, end, text: '>>' };
  }
  if (b === 0x2f) {
    const end = regularRunEnd(bytes, pos + 1);
    return { kind: 'name', start: pos, end, text: decodeName(latin1(bytes, pos + 1, end)) };
  }
  if (DELIM.has(b)) return { kind: 'other', start: pos, end: pos + 1, text: String.fromCharCode(b) };
  const end = regularRunEnd(bytes, pos);
  const text = latin1(bytes, pos, end);
  const kind = /^[+-.\d]/.test(text) ? 'number' : 'operator';
  return { kind, start: pos, end, text };
}

/* ------------------------------------------------------------------------------------------------ */
/* Inline images                                                                                     */
/* ------------------------------------------------------------------------------------------------ */

function inlineComponents(cs: string | null): number | null {
  switch (cs) {
    case null: return null;
    case 'G': case 'DeviceGray': case 'CalGray': case 'I': case 'Indexed': return 1;
    case 'RGB': case 'DeviceRGB': case 'CalRGB': return 3;
    case 'CMYK': case 'DeviceCMYK': return 4;
    default: return null; // a named colour-space resource: unknown component count
  }
}

/** True when the bytes after an EI look like content again (pdf.js' heuristic). */
function looksLikeContentAfter(bytes: Uint8Array, pos: number): boolean {
  const end = Math.min(bytes.length, pos + 24);
  for (let i = pos; i < end; i++) {
    const b = bytes[i];
    if (!(isWs(b) || (b >= 0x20 && b <= 0x7e))) return false;
  }
  return true;
}

/** Finds `EI` as a standalone token at or after `from`; returns the offset after it, or -1. */
function searchEI(bytes: Uint8Array, from: number): number {
  for (let i = Math.max(from, 1); i + 1 < bytes.length; i++) {
    if (bytes[i] !== 0x45 || bytes[i + 1] !== 0x49) continue; // 'E' 'I'
    if (!isWs(bytes[i - 1])) continue;
    const after = i + 2;
    if (after < bytes.length && !isWs(bytes[after]) && !DELIM.has(bytes[after])) continue;
    if (!looksLikeContentAfter(bytes, after)) continue;
    return after;
  }
  return -1;
}

/**
 * Parses an inline image whose `BI` token ends at `afterBI`. Returns the offset just past the
 * closing `EI`, or -1 when the data cannot be delimited (the caller then leaves the bytes alone).
 */
function inlineImageEnd(bytes: Uint8Array, afterBI: number): number {
  const dict: Record<string, string> = {};
  let pos = afterBI;
  let key: string | null = null;
  let idEnd = -1;
  // Dictionary entries up to the ID operator. Values may be arrays/dicts; only scalar values matter.
  while (pos < bytes.length) {
    while (pos < bytes.length && isWs(bytes[pos])) pos++;
    const tok = readToken(bytes, pos);
    if (!tok) return -1;
    pos = tok.end;
    if (tok.kind === 'operator' && tok.text === 'ID') { idEnd = tok.end; break; }
    if (tok.kind === 'operator' && (tok.text === 'EI' || tok.text === 'BI')) return -1;
    if (key === null) {
      if (tok.kind !== 'name') continue; // malformed: skip until a key
      key = tok.text;
    } else {
      if (tok.text === '[' || tok.text === '<<') {
        // Skip the whole array / dictionary value; only scalar entries matter for the data length.
        const open = tok.text;
        const close = open === '[' ? ']' : '>>';
        let depth = 1;
        while (depth > 0) {
          while (pos < bytes.length && isWs(bytes[pos])) pos++;
          const t = readToken(bytes, pos);
          if (!t) return -1;
          pos = t.end;
          if (t.text === open) depth++;
          else if (t.text === close) depth--;
        }
        dict[key] = '[]';
      } else {
        dict[key] = tok.text;
      }
      key = null;
    }
  }
  if (idEnd < 0) return -1;
  // A single whitespace byte separates ID from the binary data.
  const dataStart = idEnd + 1;

  const explicitLength = dict.L ?? dict.Length;
  const filter = dict.F ?? dict.Filter;
  const hasFilter = filter !== undefined && filter !== '[]';
  let dataEnd = -1;
  if (explicitLength !== undefined && /^\d+$/.test(explicitLength)) {
    dataEnd = dataStart + parseInt(explicitLength, 10);
  } else if (!hasFilter) {
    const w = parseInt(dict.W ?? dict.Width ?? '', 10);
    const h = parseInt(dict.H ?? dict.Height ?? '', 10);
    const imageMask = (dict.IM ?? dict.ImageMask) === 'true';
    const bpc = imageMask ? 1 : parseInt(dict.BPC ?? dict.BitsPerComponent ?? '8', 10);
    const comps = imageMask ? 1 : inlineComponents(dict.CS ?? dict.ColorSpace ?? null);
    if (w > 0 && h > 0 && bpc > 0 && comps) dataEnd = dataStart + Math.ceil((w * comps * bpc) / 8) * h;
  }
  if (dataEnd >= 0 && dataEnd <= bytes.length) {
    let p = dataEnd;
    while (p < bytes.length && isWs(bytes[p])) p++;
    if (bytes[p] === 0x45 && bytes[p + 1] === 0x49 && (p + 2 >= bytes.length || isWs(bytes[p + 2]) || DELIM.has(bytes[p + 2]))) {
      return p + 2;
    }
  }
  return searchEI(bytes, dataStart);
}

/* ------------------------------------------------------------------------------------------------ */
/* Stripping                                                                                         */
/* ------------------------------------------------------------------------------------------------ */

interface StripResult {
  bytes: Uint8Array;
  changed: boolean;
  removedDo: number;
  removedInline: number;
}

/**
 * Removes every `/Name Do` whose name is in `imageNames` and every inline image from a decoded
 * content stream. Strings, hex strings, comments, dictionaries and arrays are skipped as whole
 * tokens, so text such as "(Power BI report)" or "[(BI)]" is never mistaken for an operator.
 */
export function stripImagePainting(bytes: Uint8Array, imageNames: ReadonlySet<string>): StripResult {
  const removals: Array<[number, number]> = [];
  let removedDo = 0;
  let removedInline = 0;
  let lastName: Token | null = null;
  let pos = 0;
  while (pos < bytes.length) {
    if (isWs(bytes[pos])) { pos++; continue; }
    const tok = readToken(bytes, pos);
    if (!tok) break;
    pos = tok.end;
    if (tok.kind === 'name') { lastName = tok; continue; }
    if (tok.kind !== 'operator') { if (tok.kind === 'other') lastName = null; continue; }
    if (tok.text === 'Do') {
      if (lastName && imageNames.has(lastName.text)) {
        removals.push([lastName.start, tok.end]);
        removedDo++;
      }
    } else if (tok.text === 'BI') {
      const end = inlineImageEnd(bytes, tok.end);
      if (end > 0) {
        removals.push([tok.start, end]);
        removedInline++;
        pos = end;
      }
    }
    lastName = null;
  }
  if (removals.length === 0) return { bytes, changed: false, removedDo, removedInline };
  // Each removed span becomes one space so neighbouring tokens never merge.
  const total = bytes.length - removals.reduce((n, [a, b]) => n + (b - a), 0) + removals.length;
  const out = new Uint8Array(total);
  let o = 0;
  let from = 0;
  for (const [a, b] of removals) {
    out.set(bytes.subarray(from, a), o);
    o += a - from;
    out[o++] = 0x20;
    from = b;
  }
  out.set(bytes.subarray(from), o);
  return { bytes: out, changed: true, removedDo, removedInline };
}

/* ------------------------------------------------------------------------------------------------ */
/* Document walk                                                                                     */
/* ------------------------------------------------------------------------------------------------ */

const N = PDFName.of;

function resolveDict(ctx: PDFContext, obj: PDFObject | undefined): PDFDict | null {
  const r = obj instanceof PDFRef ? ctx.lookup(obj) : obj;
  return r instanceof PDFDict ? r : null;
}

function decodeContents(stream: PDFRawStream): Uint8Array {
  if (!stream.dict.has(N('Filter'))) return stream.getContents();
  return (decodePDFRawStream(stream) as unknown as { decode(): Uint8Array }).decode();
}

/** New deflated stream carrying every dictionary entry of `old` except the encoding ones. */
function rewriteStream(ctx: PDFContext, old: PDFRawStream, contents: Uint8Array): PDFRawStream {
  const next = ctx.flateStream(contents);
  for (const [key, value] of old.dict.entries()) {
    if (key === N('Length') || key === N('Filter') || key === N('DecodeParms') || key === N('DP')) continue;
    next.dict.set(key, value);
  }
  return next;
}

/** Names of the image XObjects in a resources dictionary, plus the (dict, key) slots to delete later. */
function imageEntries(ctx: PDFContext, resources: PDFDict | null): { names: Set<string>; slots: Array<[PDFDict, PDFName]>; refs: Set<string> } {
  const names = new Set<string>();
  const slots: Array<[PDFDict, PDFName]> = [];
  const refs = new Set<string>();
  const xobjects = resources ? resolveDict(ctx, resources.get(N('XObject'))) : null;
  if (!xobjects) return { names, slots, refs };
  for (const [key, value] of xobjects.entries()) {
    const obj = value instanceof PDFRef ? ctx.lookup(value) : value;
    if (!(obj instanceof PDFRawStream)) continue;
    if (obj.dict.lookup(N('Subtype')) !== N('Image')) continue;
    names.add(key.decodeText());
    slots.push([xobjects, key]);
    refs.add(value instanceof PDFRef ? value.toString() : `direct:${key.decodeText()}`);
  }
  return { names, slots, refs };
}

/**
 * Remove every raster image from a PDF while keeping text, vector graphics and Form XObjects.
 *
 * Image XObjects are unlinked from page, form, pattern, soft-mask and (optionally) annotation
 * resources - shared and inherited resource dictionaries included - the `/Name Do` operators that
 * paint them and all inline images are cut out of the content streams with a real tokenizer, and
 * the now unreachable image objects (plus their soft masks) are dropped from the file, so the
 * output really shrinks and the pictures cannot be recovered from it.
 */
export async function removeImagesDetailed(
  file: File | Blob | Uint8Array | ArrayBuffer,
  options: RemoveImagesOptions = {},
): Promise<RemoveImagesResult> {
  const includeAnnotations = options.includeAnnotations ?? true;
  const original =
    file instanceof Uint8Array ? file : file instanceof ArrayBuffer ? new Uint8Array(file) : new Uint8Array(await file.arrayBuffer());
  const pdfDoc = await loadPdfLib(original, { updateMetadata: false });
  const ctx = pdfDoc.context;

  const effectiveNames = new Map<ResourceHolder, Set<string>>();
  const slots = new Map<PDFDict, Set<PDFName>>();
  const removedRefs = new Set<string>();
  const strippedContent = new Map<string, Set<string>>(); // content stream ref -> names already cut
  let inlineImagesRemoved = 0;

  const processStream = (refOrStream: PDFObject, names: Set<string>, holderDict?: [PDFArray, number]): void => {
    const ref = refOrStream instanceof PDFRef ? refOrStream : null;
    const stream = ref ? ctx.lookup(ref) : refOrStream;
    if (!(stream instanceof PDFRawStream)) return;
    if (ref) {
      const done = strippedContent.get(ref.toString());
      if (done && Array.from(names).every((n) => done.has(n))) return;
    }
    let decoded: Uint8Array;
    try {
      decoded = decodeContents(stream);
    } catch {
      return; // unreadable content stream: leave as is
    }
    const result = stripImagePainting(decoded, names);
    inlineImagesRemoved += result.removedInline;
    if (ref) {
      const done = strippedContent.get(ref.toString()) ?? new Set<string>();
      names.forEach((n) => done.add(n));
      strippedContent.set(ref.toString(), done);
    }
    if (!result.changed) return;
    const next = rewriteStream(ctx, stream, result.bytes);
    if (ref) ctx.assign(ref, next);
    else if (holderDict) holderDict[0].set(holderDict[1], ctx.register(next));
  };

  walkResourceHolders(pdfDoc, { includeAnnotations }, (holder) => {
    const own = imageEntries(ctx, holder.resources);
    for (const [dict, key] of own.slots) {
      const set = slots.get(dict) ?? new Set<PDFName>();
      set.add(key);
      slots.set(dict, set);
    }
    own.refs.forEach((r) => removedRefs.add(r));
    // A content stream without its own /Resources paints with the resources of what invoked it.
    const names = holder.resources ? own.names : holder.parent ? effectiveNames.get(holder.parent) ?? new Set<string>() : new Set<string>();
    effectiveNames.set(holder, names);

    if (holder.kind === 'page') {
      const leaf = holder.node as PDFDict;
      const contents = leaf.get(N('Contents'));
      const resolved = contents instanceof PDFRef ? ctx.lookup(contents) : contents;
      if (resolved instanceof PDFArray) {
        for (let i = 0; i < resolved.size(); i++) processStream(resolved.get(i), names, [resolved, i]);
      } else if (contents instanceof PDFRef && resolved instanceof PDFRawStream) {
        processStream(contents, names);
      }
    } else if (holder.ref) {
      processStream(holder.ref, names);
    }
  });

  slots.forEach((keys, dict) => keys.forEach((key) => dict.delete(key)));
  pruneUnreachableObjects(pdfDoc);

  const bytes = await pdfDoc.save({ useObjectStreams: true, addDefaultPage: false });
  return {
    bytes,
    originalSize: original.length,
    resultSize: bytes.length,
    imagesRemoved: removedRefs.size,
    inlineImagesRemoved,
  };
}

/** Bytes-only variant of removeImagesDetailed. */
export async function removeImages(
  file: File | Blob | Uint8Array | ArrayBuffer,
  options: RemoveImagesOptions = {},
): Promise<Uint8Array> {
  return (await removeImagesDetailed(file, options)).bytes;
}

export function downloadNoImagesPdf(pdfBytes: Uint8Array, filename: string): void {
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
