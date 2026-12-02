import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFObject,
  PDFRawStream,
  PDFRef,
  PDFStream,
  PDFString,
  decodePDFRawStream,
} from 'pdf-lib';
import { loadPdfLib } from './pdfErrors';
import { pruneUnreachableObjects } from './pageOps';

export interface SanitizeOptions {
  removeMetadata?: boolean;
  removeJavaScript?: boolean;
  removeEmbeddedFiles?: boolean;
  removeAnnotations?: boolean;
  removeFormData?: boolean;
  removeHiddenLayers?: boolean;
  removeLinks?: boolean;
}

/** What the detection pass found, one count per category of the settings card. */
export interface HiddenDataReport {
  /** Info-dictionary entries with a value, XMP packets (document, page, image) and /PieceInfo blocks. */
  metadata: number;
  /** JavaScript / launch / submit actions and additional-action (/AA) hooks. */
  javascript: number;
  /** Embedded file streams (name tree + paper-clip annotations). */
  embeddedFiles: number;
  /** Comments, highlights, stamps and other non-link, non-widget annotations. */
  annotations: number;
  /** Interactive form fields. */
  formFields: number;
  /** Optional-content groups that are switched OFF (invisible) in the default configuration. */
  hiddenLayers: number;
  /** Link annotations. */
  links: number;
}

const N = (name: string) => PDFName.of(name);

// Actions that only navigate inside the document or open a URL. Everything else (JavaScript, Launch,
// SubmitForm, ImportData, GoToR/GoToE, Rendition, Sound, Movie, ...) can run code or leak data.
const SAFE_ACTIONS = new Set(['GoTo', 'URI', 'Named', 'Hide', 'Trans', 'SetOCGState']);
// Annotation subtypes that carry a file or media payload.
const MEDIA_ANNOTS = new Set(['FileAttachment', 'Sound', 'Movie', 'Screen', 'RichMedia', '3D']);
// Dictionary keys that hold private application data / XMP / history wherever they appear.
const PRIVATE_KEYS = ['Metadata', 'PieceInfo', 'LastModified', 'OPI'];
// Page-only keys: thumbnail image and article beads.
const PRIVATE_PAGE_KEYS = ['Thumb', 'B'];

// ---------------------------------------------------------------------------------------------
// Generic helpers
// ---------------------------------------------------------------------------------------------

function nameOf(obj: PDFObject | undefined): string | null {
  return obj instanceof PDFName ? obj.decodeText() : null;
}

function dictOf(doc: PDFDocument, obj: PDFObject | undefined): PDFDict | null {
  const v = obj instanceof PDFRef ? doc.context.lookup(obj) : obj;
  if (v instanceof PDFStream) return v.dict;
  return v instanceof PDFDict ? v : null;
}

function arrayOf(doc: PDFDocument, obj: PDFObject | undefined): PDFArray | null {
  const v = obj instanceof PDFRef ? doc.context.lookup(obj) : obj;
  return v instanceof PDFArray ? v : null;
}

/** Visits every dictionary of the document once (indirect objects, stream dicts and nested direct dicts). */
function forEachDict(doc: PDFDocument, visit: (dict: PDFDict) => void): void {
  const seen = new Set<PDFObject>();
  const walk = (obj: PDFObject | undefined): void => {
    if (!obj || obj instanceof PDFRef || seen.has(obj)) return;
    seen.add(obj);
    if (obj instanceof PDFStream) {
      walk(obj.dict);
    } else if (obj instanceof PDFDict) {
      visit(obj);
      for (const [, value] of obj.entries()) walk(value);
    } else if (obj instanceof PDFArray) {
      for (const value of obj.asArray()) walk(value);
    }
  };
  for (const [, obj] of doc.context.enumerateIndirectObjects()) walk(obj);
}

function isUnsafeAction(doc: PDFDocument, action: PDFObject | undefined): boolean {
  const dict = dictOf(doc, action);
  if (!dict) return false;
  const s = nameOf(dict.get(N('S')));
  if (dict.has(N('JS'))) return true;
  if (s !== null && !SAFE_ACTIONS.has(s)) return true;
  // Chained actions: one safe hop followed by a script is still a script.
  const next = dict.get(N('Next'));
  if (next instanceof PDFArray) return next.asArray().some((a) => isUnsafeAction(doc, a));
  if (next) return isUnsafeAction(doc, next);
  return false;
}

function pageAnnots(doc: PDFDocument, page: PDFDict): Array<{ ref: PDFObject; dict: PDFDict }> {
  const arr = arrayOf(doc, page.get(N('Annots')));
  if (!arr) return [];
  const out: Array<{ ref: PDFObject; dict: PDFDict }> = [];
  for (const ref of arr.asArray()) {
    const dict = dictOf(doc, ref);
    if (dict) out.push({ ref, dict });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Optional content (layers)
// ---------------------------------------------------------------------------------------------

interface OcState {
  /** OCGs that are OFF in the default configuration (plus usage-based view OFF). */
  off: Set<PDFRef>;
  /** Every OCG the document declares. */
  all: Set<PDFRef>;
}

function readOcState(doc: PDFDocument): OcState | null {
  const props = dictOf(doc, doc.catalog.get(N('OCProperties')));
  if (!props) return null;
  const all = new Set<PDFRef>();
  for (const ref of arrayOf(doc, props.get(N('OCGs')))?.asArray() ?? []) if (ref instanceof PDFRef) all.add(ref);
  const d = dictOf(doc, props.get(N('D')));
  const off = new Set<PDFRef>();
  if (d) {
    if (nameOf(d.get(N('BaseState'))) === 'OFF') {
      const on = new Set(arrayOf(doc, d.get(N('ON')))?.asArray() ?? []);
      all.forEach((ref) => { if (!on.has(ref)) off.add(ref); });
    }
    for (const ref of arrayOf(doc, d.get(N('OFF')))?.asArray() ?? []) if (ref instanceof PDFRef) off.add(ref);
    // Usage application dictionaries: a layer whose /View usage is OFF is invisible on screen.
    for (const asRef of arrayOf(doc, d.get(N('AS')))?.asArray() ?? []) {
      const as = dictOf(doc, asRef);
      if (!as || nameOf(as.get(N('Event'))) !== 'View') continue;
      for (const ref of arrayOf(doc, as.get(N('OCGs')))?.asArray() ?? []) {
        if (!(ref instanceof PDFRef)) continue;
        const view = dictOf(doc, dictOf(doc, dictOf(doc, ref)?.get(N('Usage')))?.get(N('View')));
        const state = nameOf(view?.get(N('ViewState')));
        if (state === 'OFF') off.add(ref);
        else if (state === 'ON') off.delete(ref);
      }
    }
  }
  return { off, all };
}

function evalVisibilityExpression(doc: PDFDocument, oc: OcState, expr: PDFObject | undefined, depth = 0): boolean {
  if (depth > 32) return true;
  if (expr instanceof PDFRef) {
    const arr = doc.context.lookup(expr);
    if (arr instanceof PDFArray) return evalVisibilityExpression(doc, oc, arr, depth + 1);
    return !oc.off.has(expr);
  }
  if (!(expr instanceof PDFArray)) return true;
  const items = expr.asArray();
  const op = nameOf(items[0]);
  const operands = items.slice(1).map((e) => evalVisibilityExpression(doc, oc, e, depth + 1));
  if (op === 'Not') return !(operands[0] ?? false);
  if (op === 'And') return operands.every(Boolean);
  if (op === 'Or') return operands.some(Boolean);
  return true;
}

/** True when an /OC value (OCG ref, OCMD dict or ref to one) is invisible in the default view. */
function isOcHidden(doc: PDFDocument, oc: OcState, value: PDFObject | undefined): boolean {
  if (!value) return false;
  const dict = dictOf(doc, value);
  if (!dict) return false;
  if (nameOf(dict.get(N('Type'))) === 'OCMD') {
    if (dict.has(N('VE'))) return !evalVisibilityExpression(doc, oc, dict.get(N('VE')));
    const ocgsRaw = dict.get(N('OCGs'));
    const ocgs = (ocgsRaw instanceof PDFRef ? [ocgsRaw] : arrayOf(doc, ocgsRaw)?.asArray() ?? []).filter(
      (r): r is PDFRef => r instanceof PDFRef,
    );
    if (ocgs.length === 0) return false;
    const states = ocgs.map((r) => !oc.off.has(r));
    switch (nameOf(dict.get(N('P'))) ?? 'AnyOn') {
      case 'AllOn': return !states.every(Boolean);
      case 'AnyOff': return !states.some((s) => !s);
      case 'AllOff': return !states.every((s) => !s);
      default: return !states.some(Boolean);
    }
  }
  return value instanceof PDFRef && oc.off.has(value);
}

// --- content stream tokenizer -----------------------------------------------------------------

type TokKind = 'op' | 'name' | 'num' | 'str' | 'dictOpen' | 'dictClose' | 'arrOpen' | 'arrClose' | 'inline' | 'other';
interface Tok { kind: TokKind; text: string; start: number; end: number }

const WS = new Set([' ', '\t', '\n', '\r', '\f', '\0']);
const DELIM = new Set(['(', ')', '<', '>', '[', ']', '{', '}', '/', '%']);
const isWs = (c: string) => WS.has(c);
const isDelim = (c: string) => DELIM.has(c);

/** Tokenizes a (latin1) content stream. Throws when an inline image cannot be delimited safely. */
function tokenize(s: string): Tok[] {
  const toks: Tok[] = [];
  let pos = 0;
  const len = s.length;
  const readRegular = (from: number): number => {
    let p = from;
    while (p < len && !isWs(s[p]) && !isDelim(s[p])) p++;
    return p;
  };
  while (pos < len) {
    const c = s[pos];
    if (isWs(c)) { pos++; continue; }
    if (c === '%') { while (pos < len && s[pos] !== '\n' && s[pos] !== '\r') pos++; continue; }
    const start = pos;
    if (c === '(') {
      let depth = 0;
      do {
        const ch = s[pos];
        if (ch === '\\') { pos += 2; continue; }
        if (ch === '(') depth++;
        else if (ch === ')') depth--;
        pos++;
      } while (pos < len && depth > 0);
      toks.push({ kind: 'str', text: s.slice(start, pos), start, end: pos });
      continue;
    }
    if (c === '<') {
      if (s[pos + 1] === '<') { pos += 2; toks.push({ kind: 'dictOpen', text: '<<', start, end: pos }); continue; }
      while (pos < len && s[pos] !== '>') pos++;
      pos++;
      toks.push({ kind: 'str', text: s.slice(start, pos), start, end: pos });
      continue;
    }
    if (c === '>') {
      pos += s[pos + 1] === '>' ? 2 : 1;
      toks.push({ kind: s[start + 1] === '>' ? 'dictClose' : 'other', text: s.slice(start, pos), start, end: pos });
      continue;
    }
    if (c === '[' || c === ']' || c === '{' || c === '}' || c === ')') {
      pos++;
      toks.push({ kind: c === '[' ? 'arrOpen' : c === ']' ? 'arrClose' : 'other', text: c, start, end: pos });
      continue;
    }
    if (c === '/') {
      pos = readRegular(pos + 1);
      toks.push({ kind: 'name', text: s.slice(start, pos), start, end: pos });
      continue;
    }
    pos = readRegular(pos);
    if (pos === start) { pos++; continue; }
    const text = s.slice(start, pos);
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(text)) { toks.push({ kind: 'num', text, start, end: pos }); continue; }
    if (text === 'BI') {
      pos = skipInlineImage(s, pos);
      toks.push({ kind: 'inline', text: '', start, end: pos });
      continue;
    }
    toks.push({ kind: 'op', text, start, end: pos });
  }
  return toks;
}

/** Returns the offset just past the `EI` that closes the inline image whose `BI` ended at `from`. */
function skipInlineImage(s: string, from: number): number {
  const sub = tokenize_untilId(s, from);
  if (!sub) throw new Error('inline image without ID');
  const { idEnd, params } = sub;
  let dataStart = idEnd + 1; // single whitespace after ID
  if (dataStart > s.length) throw new Error('truncated inline image');
  const filters = params.get('F') ?? params.get('Filter');
  if (!filters) {
    const w = Number(params.get('W') ?? params.get('Width'));
    const h = Number(params.get('H') ?? params.get('Height'));
    const bpc = Number(params.get('BPC') ?? params.get('BitsPerComponent') ?? 8);
    const cs = params.get('CS') ?? params.get('ColorSpace') ?? 'DeviceGray';
    const mask = params.get('IM') ?? params.get('ImageMask');
    const comps = mask === 'true' ? 1 : /RGB|CalRGB|Lab/.test(cs) ? 3 : /CMYK/.test(cs) ? 4 : 1;
    if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
      const bytes = Math.ceil((w * bpc * (mask === 'true' ? 1 : comps)) / 8) * h;
      const after = dataStart + bytes;
      const m = /^\s*EI(?=[\s\0]|$)/.exec(s.slice(after, after + 16));
      if (m) return after + m[0].length;
    }
  }
  // Filtered (or odd) data: the first whitespace-delimited EI ends it.
  const re = /[\s\0]EI(?=[\s\0]|$)/g;
  re.lastIndex = Math.max(0, dataStart - 1);
  const m = re.exec(s);
  if (!m) throw new Error('inline image without EI');
  return m.index + m[0].length;
}

/** Reads the `BI ... ID` parameter block (a flat key/value list) starting at `from`. */
function tokenize_untilId(s: string, from: number): { idEnd: number; params: Map<string, string> } | null {
  const params = new Map<string, string>();
  let pos = from;
  let key: string | null = null;
  while (pos < s.length) {
    while (pos < s.length && isWs(s[pos])) pos++;
    if (pos >= s.length) return null;
    const start = pos;
    const c = s[pos];
    let text: string;
    if (c === '/') { pos++; while (pos < s.length && !isWs(s[pos]) && !isDelim(s[pos])) pos++; text = s.slice(start + 1, pos); if (key === null) { key = text; continue; } }
    else if (c === '[') { let d = 0; do { if (s[pos] === '[') d++; else if (s[pos] === ']') d--; pos++; } while (pos < s.length && d > 0); text = s.slice(start, pos); }
    else if (c === '<' && s[pos + 1] === '<') { let d = 0; do { if (s.startsWith('<<', pos)) { d++; pos += 2; } else if (s.startsWith('>>', pos)) { d--; pos += 2; } else pos++; } while (pos < s.length && d > 0); text = s.slice(start, pos); }
    else if (c === '(') { let d = 0; do { if (s[pos] === '\\') { pos += 2; continue; } if (s[pos] === '(') d++; else if (s[pos] === ')') d--; pos++; } while (pos < s.length && d > 0); text = s.slice(start, pos); }
    else { while (pos < s.length && !isWs(s[pos]) && !isDelim(s[pos])) pos++; text = s.slice(start, pos); if (pos === start) { pos++; continue; } if (text === 'ID' && key === null) return { idEnd: pos, params }; }
    if (key !== null) { params.set(key, text); key = null; }
  }
  return null;
}

interface StripResult { text: string; changed: boolean }

/**
 * Removes every `/OC /name BDC ... EMC` span whose optional content is hidden (and `/name Do`
 * invocations of hidden XObjects) from a content stream; visible /OC markers are unwrapped.
 * Returns null when the stream cannot be rewritten safely (unbalanced q/Q or BT/ET inside a
 * hidden span, undelimitable inline image).
 */
function stripHiddenContent(
  s: string,
  isHiddenProperty: (name: string) => boolean,
  isHiddenXObject: (name: string) => boolean,
): StripResult | null {
  let toks: Tok[];
  try { toks = tokenize(s); } catch { return null; }
  interface Entry { oc: boolean; hidden: boolean; start: number; markerEnd: number }
  const stack: Entry[] = [];
  const drops: Array<[number, number]> = [];
  let hiddenDepth = 0;
  let hiddenStart = -1;
  let hiddenFirstTok = -1;
  const balanced = (from: number, to: number): boolean => {
    let q = 0, bt = 0;
    for (let i = from; i < to; i++) {
      const t = toks[i];
      if (t.kind !== 'op') continue;
      if (t.text === 'q') q++; else if (t.text === 'Q') q--;
      else if (t.text === 'BT') bt++; else if (t.text === 'ET') bt--;
      if (q < 0 || bt < 0) return false;
    }
    return q === 0 && bt === 0;
  };
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.kind !== 'op') continue;
    if (t.text === 'BDC' || t.text === 'BMC') {
      const tag = t.text === 'BDC' ? toks[i - 2] : toks[i - 1];
      const props = t.text === 'BDC' ? toks[i - 1] : undefined;
      let entry: Entry = { oc: false, hidden: false, start: t.start, markerEnd: t.end };
      if (t.text === 'BDC' && tag?.kind === 'name' && tag.text === '/OC' && props) {
        const hidden = props.kind === 'name' ? isHiddenProperty(props.text.slice(1)) : false;
        entry = { oc: true, hidden, start: tag.start, markerEnd: t.end };
        if (hidden) {
          if (hiddenDepth === 0) { hiddenStart = tag.start; hiddenFirstTok = i - 2; }
          hiddenDepth++;
        } else if (hiddenDepth === 0) {
          drops.push([tag.start, t.end]);
        }
      }
      stack.push(entry);
      continue;
    }
    if (t.text === 'EMC') {
      const entry = stack.pop();
      if (!entry) continue;
      if (entry.hidden) {
        hiddenDepth--;
        if (hiddenDepth === 0) {
          if (!balanced(hiddenFirstTok, i + 1)) return null;
          drops.push([hiddenStart, t.end]);
        }
      } else if (entry.oc && hiddenDepth === 0) {
        drops.push([t.start, t.end]);
      }
      continue;
    }
    if (t.text === 'Do' && hiddenDepth === 0) {
      const operand = toks[i - 1];
      if (operand?.kind === 'name' && isHiddenXObject(operand.text.slice(1))) drops.push([operand.start, t.end]);
    }
  }
  if (hiddenDepth > 0) {
    if (!balanced(hiddenFirstTok, toks.length)) return null;
    drops.push([hiddenStart, s.length]);
  }
  if (drops.length === 0) return { text: s, changed: false };
  drops.sort((a, b) => a[0] - b[0]);
  let out = '';
  let cursor = 0;
  for (const [from, to] of drops) {
    if (from < cursor) { cursor = Math.max(cursor, to); continue; }
    out += s.slice(cursor, from);
    cursor = to;
  }
  out += s.slice(cursor);
  return { text: out, changed: true };
}

function decodeStream(stream: PDFStream): Uint8Array {
  if (stream instanceof PDFRawStream) return decodePDFRawStream(stream).decode();
  return (stream as unknown as { getContents(): Uint8Array }).getContents();
}

function latin1(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    out += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + 0x8000)));
  }
  return out;
}

function latin1Bytes(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
  return out;
}

/** Rewrites a form XObject's content in place, keeping its dictionary (minus the old filter). */
function replaceStreamContents(doc: PDFDocument, ref: PDFRef, old: PDFStream, text: string): void {
  const ctx = doc.context;
  const stream = ctx.flateStream(latin1Bytes(text));
  for (const [k, v] of old.dict.entries()) {
    const key = k.decodeText();
    if (key === 'Filter' || key === 'DecodeParms' || key === 'Length') continue;
    stream.dict.set(k, v);
  }
  ctx.assign(ref, stream);
}

interface LayerWork {
  oc: OcState;
  /** Form XObjects already rewritten (or found clean). */
  visited: Set<PDFRef>;
  /** Set when any stream could not be rewritten safely; OCProperties then stay so hidden content stays hidden. */
  failed: boolean;
}

/** Strips hidden optional content from one content container (page or form XObject). */
function stripLayersFromContainer(doc: PDFDocument, work: LayerWork, resources: PDFDict | null, getText: () => string | null, setText: (t: string) => void): void {
  const ctx = doc.context;
  const properties = resources ? dictOf(doc, resources.get(N('Properties'))) : null;
  const xobjects = resources ? dictOf(doc, resources.get(N('XObject'))) : null;

  const hiddenXObjects = new Set<string>();
  if (xobjects) {
    for (const key of xobjects.keys()) {
      const ref = xobjects.get(key);
      const stream = ref instanceof PDFRef ? ctx.lookup(ref) : ref;
      if (!(stream instanceof PDFStream)) continue;
      if (isOcHidden(doc, work.oc, stream.dict.get(N('OC')))) { hiddenXObjects.add(key.decodeText()); continue; }
      if (nameOf(stream.dict.get(N('Subtype'))) !== 'Form' || !(ref instanceof PDFRef) || work.visited.has(ref)) continue;
      work.visited.add(ref);
      stripLayersFromContainer(
        doc, work, dictOf(doc, stream.dict.get(N('Resources'))),
        () => { try { return latin1(decodeStream(stream)); } catch { return null; } },
        (t) => replaceStreamContents(doc, ref, stream, t),
      );
    }
  }

  const isHiddenProperty = (name: string) => !!properties && isOcHidden(doc, work.oc, properties.get(N(name)));
  const hasOcProperties = !!properties && properties.keys().some((k) => !!dictOf(doc, properties.get(k)));
  if (!hasOcProperties && hiddenXObjects.size === 0) return;

  const text = getText();
  if (text === null) { work.failed = true; return; }
  const result = stripHiddenContent(text, isHiddenProperty, (name) => hiddenXObjects.has(name));
  if (!result) { work.failed = true; return; }
  if (result.changed) setText(result.text);
  hiddenXObjects.forEach((name) => xobjects?.delete(N(name)));
}

function removeHiddenLayers(doc: PDFDocument): void {
  const oc = readOcState(doc);
  if (!oc) return;
  const ctx = doc.context;
  const work: LayerWork = { oc, visited: new Set(), failed: false };

  for (const page of doc.getPages()) {
    const node = page.node;
    const resources = node.Resources() ?? null;
    stripLayersFromContainer(
      doc, work, resources,
      () => {
        const contents = node.Contents();
        const refs = contents instanceof PDFArray ? contents.asArray() : contents ? [contents] : [];
        const parts: string[] = [];
        for (const ref of refs) {
          const stream = ref instanceof PDFRef ? ctx.lookup(ref) : ref;
          if (!(stream instanceof PDFStream)) return null;
          try { parts.push(latin1(decodeStream(stream))); } catch { return null; }
        }
        return parts.join('\n');
      },
      (t) => node.set(N('Contents'), ctx.register(ctx.flateStream(latin1Bytes(t)))),
    );
    // Annotations attached to a hidden layer.
    const annots = arrayOf(doc, node.get(N('Annots')));
    if (annots) {
      const kept = annots.asArray().filter((ref) => !isOcHidden(doc, oc, dictOf(doc, ref)?.get(N('OC'))));
      if (kept.length !== annots.size()) node.set(N('Annots'), ctx.obj(kept));
    }
  }

  if (work.failed) return; // hidden content stays hidden through the untouched /OCProperties
  doc.catalog.delete(N('OCProperties'));
  forEachDict(doc, (dict) => {
    dict.delete(N('OC'));
    if (dict.has(N('Properties'))) {
      const props = dictOf(doc, dict.get(N('Properties')));
      if (props) for (const key of props.keys()) {
        const type = nameOf(dictOf(doc, props.get(key))?.get(N('Type')));
        if (type === 'OCG' || type === 'OCMD') props.delete(key);
      }
    }
  });
}

// ---------------------------------------------------------------------------------------------
// JPEG metadata (EXIF / XMP / IPTC / comments inside DCTDecode image streams)
// ---------------------------------------------------------------------------------------------

/** Copies a JPEG without its APP1/APP3-APP13/APP15/COM segments; null when the structure is not understood. */
export function stripJpegMetadata(bytes: Uint8Array): Uint8Array | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  const keep: Array<[number, number]> = [[0, 2]];
  let pos = 2;
  let changed = false;
  while (pos + 1 < bytes.length) {
    if (bytes[pos] !== 0xff) return null;
    const marker = bytes[pos + 1];
    if (marker === 0xff) { pos++; continue; }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { keep.push([pos, pos + 2]); pos += 2; continue; }
    if (marker === 0xda || marker === 0xd9) { keep.push([pos, bytes.length]); break; }
    if (pos + 3 >= bytes.length) return null;
    const segLen = (bytes[pos + 2] << 8) | bytes[pos + 3];
    const end = pos + 2 + segLen;
    if (segLen < 2 || end > bytes.length) return null;
    const isApp = marker >= 0xe0 && marker <= 0xef;
    const drop = marker === 0xfe || (isApp && marker !== 0xe0 && marker !== 0xe2 && marker !== 0xee);
    if (drop) changed = true;
    else keep.push([pos, end]);
    pos = end;
  }
  if (!changed) return bytes;
  const total = keep.reduce((n, [a, b]) => n + (b - a), 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const [a, b] of keep) { out.set(bytes.subarray(a, b), o); o += b - a; }
  return out;
}

function isDctStream(stream: PDFStream): boolean {
  if (nameOf(stream.dict.get(N('Subtype'))) !== 'Image') return false;
  const filter = stream.dict.get(N('Filter'));
  if (filter instanceof PDFName) return filter.decodeText() === 'DCTDecode';
  if (filter instanceof PDFArray) return filter.size() === 1 && nameOf(filter.get(0)) === 'DCTDecode';
  return false;
}

function stripImageMetadata(doc: PDFDocument): void {
  const ctx = doc.context;
  for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream) || !isDctStream(obj)) continue;
    const stripped = stripJpegMetadata(obj.contents);
    if (stripped && stripped !== obj.contents) ctx.assign(ref, PDFRawStream.of(obj.dict, stripped));
  }
}

// ---------------------------------------------------------------------------------------------
// Forms
// ---------------------------------------------------------------------------------------------

function removeWidgets(doc: PDFDocument): void {
  for (const page of doc.getPages()) {
    const node = page.node;
    const annots = arrayOf(doc, node.get(N('Annots')));
    if (!annots) continue;
    const kept = annots.asArray().filter((ref) => nameOf(dictOf(doc, ref)?.get(N('Subtype'))) !== 'Widget');
    if (kept.length !== annots.size()) node.set(N('Annots'), doc.context.obj(kept));
  }
}

/**
 * Burns the filled-in values into the page content and removes the interactive fields. When pdf-lib
 * cannot flatten (missing appearance streams with non-WinAnsi values, widgets without a page, XFA)
 * the fields are removed without flattening - the form structure never survives.
 */
function flattenOrRemoveForm(doc: PDFDocument): void {
  if (!doc.catalog.has(N('AcroForm'))) return;
  try {
    doc.getForm().flatten();
  } catch {
    /* fall through: strip what is left */
  }
  removeWidgets(doc);
  doc.catalog.delete(N('AcroForm'));
}

// ---------------------------------------------------------------------------------------------
// Detection pass
// ---------------------------------------------------------------------------------------------

function countEmbeddedFileLeaves(doc: PDFDocument, node: PDFDict | null, depth = 0): number {
  if (!node || depth > 64) return 0;
  let n = 0;
  const names = arrayOf(doc, node.get(N('Names')));
  if (names) n += Math.floor(names.size() / 2);
  for (const kid of arrayOf(doc, node.get(N('Kids')))?.asArray() ?? []) n += countEmbeddedFileLeaves(doc, dictOf(doc, kid), depth + 1);
  return n;
}

function inspectDocument(doc: PDFDocument): HiddenDataReport {
  const report: HiddenDataReport = { metadata: 0, javascript: 0, embeddedFiles: 0, annotations: 0, formFields: 0, hiddenLayers: 0, links: 0 };
  const info = dictOf(doc, doc.context.trailerInfo.Info);
  if (info) {
    for (const [, value] of info.entries()) {
      const text = value instanceof PDFString || value instanceof PDFHexString ? value.decodeText() : value ? value.toString() : '';
      if (text.trim()) report.metadata++;
    }
  }
  const names = dictOf(doc, doc.catalog.get(N('Names')));
  if (names?.has(N('JavaScript'))) report.javascript++;
  report.embeddedFiles += countEmbeddedFileLeaves(doc, dictOf(doc, names?.get(N('EmbeddedFiles'))));
  if (isUnsafeAction(doc, doc.catalog.get(N('OpenAction')))) report.javascript++;

  forEachDict(doc, (dict) => {
    if (dict.has(N('Metadata')) || dict.has(N('PieceInfo'))) report.metadata++;
    if (dict.has(N('AA'))) report.javascript++;
    if (dict.has(N('JS')) || (nameOf(dict.get(N('Type'))) === 'Action' && isUnsafeAction(doc, dict))) report.javascript++;
    if (nameOf(dict.get(N('Subtype'))) === 'FileAttachment') report.embeddedFiles++;
  });

  for (const page of doc.getPages()) {
    for (const { dict } of pageAnnots(doc, page.node)) {
      const subtype = nameOf(dict.get(N('Subtype')));
      if (subtype === 'Link') report.links++;
      else if (subtype === 'Widget' || subtype === 'Popup') continue;
      else report.annotations++;
    }
  }
  if (doc.catalog.has(N('AcroForm'))) {
    try { report.formFields = doc.getForm().getFields().length; } catch { report.formFields = 0; }
  }
  const oc = readOcState(doc);
  if (oc) report.hiddenLayers = oc.off.size;
  return report;
}

/**
 * Detection pass for the "Review hidden data found" step: counts per category without changing the
 * file. Throws PdfToolError for encrypted / corrupt input.
 */
export async function inspectPdf(file: File | Blob | ArrayBuffer | Uint8Array): Promise<HiddenDataReport> {
  const doc = await loadPdfLib(file, { updateMetadata: false });
  return inspectDocument(doc);
}

// ---------------------------------------------------------------------------------------------
// Sanitize
// ---------------------------------------------------------------------------------------------

/**
 * Sanitize a PDF in place: metadata (Info, XMP at every level, PieceInfo, JPEG EXIF), JavaScript and
 * other actions, embedded files, comments/annotations, links, form fields (flattened) and hidden
 * optional-content layers are removed from the loaded document, then every object that became
 * unreachable is dropped before saving. Pages, text, images, bookmarks and named destinations stay.
 * Throws PdfToolError (PDF_ENCRYPTED, PDF_CORRUPT, NOT_A_PDF, PDF_EMPTY).
 */
export async function sanitizePdf(
  file: File | Blob | ArrayBuffer | Uint8Array,
  options: SanitizeOptions = {}
): Promise<Uint8Array> {
  const {
    removeMetadata = true,
    removeJavaScript = true,
    removeEmbeddedFiles = true,
    removeAnnotations = true,
    removeFormData = true,
    removeHiddenLayers: removeLayers = true,
    removeLinks = true,
  } = options;

  // updateMetadata: false keeps pdf-lib from stamping Producer/ModDate back into the Info dictionary.
  const doc = await loadPdfLib(file, { updateMetadata: false });
  const ctx = doc.context;
  const catalog = doc.catalog;

  // Layers first: their content streams are rewritten and annotations on hidden layers are dropped
  // before the annotation pass decides what else to keep.
  if (removeLayers) removeHiddenLayers(doc);

  if (removeFormData) flattenOrRemoveForm(doc);

  if (removeAnnotations || removeLinks || removeEmbeddedFiles) {
    for (const page of doc.getPages()) {
      const node = page.node;
      const annots = arrayOf(doc, node.get(N('Annots')));
      if (!annots) continue;
      const kept = annots.asArray().filter((ref) => {
        const dict = dictOf(doc, ref);
        if (!dict) return false;
        const subtype = nameOf(dict.get(N('Subtype'))) ?? '';
        if (subtype === 'Widget') return true;
        if (subtype === 'Link') return !removeLinks;
        if (MEDIA_ANNOTS.has(subtype)) return !(removeEmbeddedFiles || removeAnnotations);
        return !removeAnnotations;
      });
      if (kept.length === 0) node.delete(N('Annots'));
      else if (kept.length !== annots.size()) node.set(N('Annots'), ctx.obj(kept));
    }
  }

  const names = dictOf(doc, catalog.get(N('Names')));
  if (names) {
    if (removeJavaScript) names.delete(N('JavaScript'));
    if (removeEmbeddedFiles) names.delete(N('EmbeddedFiles'));
    if (names.keys().length === 0) catalog.delete(N('Names'));
  }
  if (removeEmbeddedFiles) catalog.delete(N('Collection'));

  if (removeJavaScript) {
    if (isUnsafeAction(doc, catalog.get(N('OpenAction')))) catalog.delete(N('OpenAction'));
    dictOf(doc, catalog.get(N('AcroForm')))?.delete(N('XFA'));
  }

  if (removeMetadata) {
    delete ctx.trailerInfo.Info;
    delete ctx.trailerInfo.ID;
    catalog.delete(N('Metadata'));
    catalog.delete(N('Threads'));
    stripImageMetadata(doc);
  }

  forEachDict(doc, (dict) => {
    if (removeMetadata) {
      for (const key of PRIVATE_KEYS) dict.delete(N(key));
      if (nameOf(dict.get(N('Type'))) === 'Page') for (const key of PRIVATE_PAGE_KEYS) dict.delete(N(key));
    }
    if (removeJavaScript) {
      dict.delete(N('AA'));
      if (isUnsafeAction(doc, dict.get(N('A')))) dict.delete(N('A'));
      if (dict.has(N('JS'))) dict.delete(N('JS'));
    }
    if (removeEmbeddedFiles && dict.has(N('EF'))) dict.delete(N('EF'));
  });

  // Everything detached above (annotation dicts, scripts, embedded streams, old content streams,
  // field dictionaries, OCGs) must not be serialised as orphans.
  pruneUnreachableObjects(doc);

  return doc.save({ useObjectStreams: false, addDefaultPage: false, updateFieldAppearances: false });
}

/**
 * Download sanitized PDF
 */
export function downloadSanitizedPdf(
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
