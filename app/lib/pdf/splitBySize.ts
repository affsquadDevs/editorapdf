import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFRawStream,
  PDFRef,
  PDFStream,
  decodePDFRawStream,
} from 'pdf-lib';
import { extractPagesToNewDocument, pruneUnreachableObjects } from './pageOps';
import { loadPdfLib, toPdfBytes } from './pdfErrors';

/**
 * Convert size string (e.g., "10 MB", ".5 MB") to bytes
 */
export function parseSizeToBytes(sizeStr: string): number {
  const sizeStrLower = sizeStr.trim().toUpperCase();
  // A leading-dot decimal is what <input type="number"> yields when the user types ".5".
  const match = sizeStrLower.match(/^(\d+(?:\.\d+)?|\.\d+)\s*(KB|MB|GB)?$/);

  if (!match) {
    throw new Error(`Invalid size format: ${sizeStr}`);
  }

  const value = parseFloat(match[1]);
  const unit = match[2] || 'B';

  let bytes: number;
  switch (unit) {
    case 'GB':
      bytes = Math.floor(value * 1024 * 1024 * 1024);
      break;
    case 'MB':
      bytes = Math.floor(value * 1024 * 1024);
      break;
    case 'KB':
      bytes = Math.floor(value * 1024);
      break;
    case 'B':
    default:
      bytes = Math.floor(value);
  }

  // "0.0001 KB" parses fine but rounds to nothing - a limit no part can satisfy.
  if (!(bytes > 0)) {
    throw new Error(`Invalid size format: ${sizeStr}`);
  }
  return bytes;
}

// ---------------------------------------------------------------------------------------------
// Per-page resource pruning
// ---------------------------------------------------------------------------------------------

const PRUNABLE_RESOURCE_CATEGORIES = ['XObject', 'Font', 'ExtGState', 'ColorSpace', 'Pattern', 'Shading', 'Properties'];

function decodePdfName(raw: string): string {
  // #xx escapes inside a name token (e.g. /Im#201 for "Im 1")
  return raw.replace(/#([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

function streamBytes(stream: PDFStream): Uint8Array {
  return stream instanceof PDFRawStream ? decodePDFRawStream(stream).decode() : stream.getContents();
}

/**
 * Every name token that occurs anywhere in the page's content stream(s). Matching all name tokens
 * (not only the operand of Do/Tf/gs/...) makes false negatives impossible: a resource can only be
 * used through its name. Returns null when any stream cannot be decoded, which means "keep all".
 */
function namesUsedByPage(doc: PDFDocument, pageNode: PDFDict): Set<string> | null {
  const ctx = doc.context;
  const contents = ctx.lookup(pageNode.get(PDFName.of('Contents')));
  if (!contents) return new Set();
  const streams: PDFStream[] = [];
  if (contents instanceof PDFStream) {
    streams.push(contents);
  } else if (contents instanceof PDFArray) {
    for (const item of contents.asArray()) {
      const s = ctx.lookup(item);
      if (!(s instanceof PDFStream)) return null;
      streams.push(s);
    }
  } else {
    return null;
  }

  const used = new Set<string>();
  const nameToken = /\/([^\s()<>[\]{}/%]*)/g;
  for (const stream of streams) {
    let text: string;
    try {
      const bytes = streamBytes(stream);
      let s = '';
      for (let i = 0; i < bytes.length; i += 8192) {
        s += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + 8192)));
      }
      text = s;
    } catch {
      return null;
    }
    let m: RegExpExecArray | null;
    while ((m = nameToken.exec(text)) !== null) {
      // Both spellings, so an escape-case mismatch can only keep more, never prune a used entry.
      used.add(m[1]);
      used.add(decodePdfName(m[1]));
    }
  }
  return used;
}

/** A legacy Form XObject without its own /Resources inherits the page's - pruning would break it. */
function formInheritsPageResources(doc: PDFDocument, value: PDFRef | PDFStream | undefined): boolean {
  const obj = value instanceof PDFRef ? doc.context.lookup(value) : value;
  if (!(obj instanceof PDFStream)) return false;
  const subtype = obj.dict.get(PDFName.of('Subtype'));
  return subtype === PDFName.of('Form') && !obj.dict.has(PDFName.of('Resources'));
}

/**
 * Give every page a /Resources dictionary that lists only what its content stream actually names.
 *
 * FPDF/TCPDF (and any producer whose pages inherit /Resources from the page tree) register the
 * images and fonts of ALL pages in one shared dictionary, so a one-page extract would otherwise
 * drag the whole document's images along. The shared dictionary itself is never mutated: each page
 * gets a fresh dict, and objects that are no longer referenced disappear with the next
 * pruneUnreachableObjects(). On anything unexpected (undecodable stream, legacy form XObject) the
 * page keeps its resources untouched.
 */
export function pruneUnusedPageResources(doc: PDFDocument): void {
  const ctx = doc.context;
  for (const page of doc.getPages()) {
    const resources = page.node.Resources();
    if (!resources) continue;
    const used = namesUsedByPage(doc, page.node);
    if (used === null) continue;

    const pruned = ctx.obj({}) as PDFDict;
    let changed = false;
    let bail = false;
    for (const [key, value] of resources.entries()) {
      const category = key.decodeText();
      const sub = ctx.lookupMaybe(value, PDFDict);
      if (!PRUNABLE_RESOURCE_CATEGORIES.includes(category) || !sub) {
        pruned.set(key, value);
        continue;
      }
      const kept = ctx.obj({}) as PDFDict;
      for (const [name, entry] of sub.entries()) {
        if (!used.has(name.decodeText()) && !used.has(name.asString().slice(1))) {
          changed = true;
          continue;
        }
        if (category === 'XObject' && formInheritsPageResources(doc, entry as PDFRef | PDFStream)) {
          bail = true;
          break;
        }
        kept.set(name, entry);
      }
      if (bail) break;
      pruned.set(key, kept);
    }
    if (bail || !changed) continue;
    page.node.set(PDFName.of('Resources'), pruned);
  }
}

/**
 * The bytes of a new document holding exactly `indices` of `srcBytes` (in that order), with
 * document structure (metadata, forms, links between kept pages, bookmarks of kept pages) preserved
 * and nothing of the removed pages left behind.
 */
export async function buildPagePart(srcBytes: Uint8Array | ArrayBuffer, indices: number[]): Promise<Uint8Array> {
  const doc = await extractPagesToNewDocument(srcBytes, indices);
  pruneUnusedPageResources(doc);
  pruneUnreachableObjects(doc);
  return doc.save();
}

// ---------------------------------------------------------------------------------------------
// Split by size
// ---------------------------------------------------------------------------------------------

export interface SizePart {
  bytes: Uint8Array;
  /** 0-based source page indices contained in this part */
  pageIndices: number[];
  /** true when the part is larger than the limit because its single page alone is */
  oversized: boolean;
}

export interface SplitBySizeResult {
  parts: SizePart[];
  /** indices (into `parts`) of the parts that exceed the limit */
  oversized: number[];
  maxSizeBytes: number;
}

/**
 * Split a PDF into parts of at most `maxSizeBytes` each, greedily in page order. A page that alone
 * exceeds the limit becomes a part of its own and is flagged `oversized` so the UI can say so.
 * A file that already fits is returned unchanged (its bookmarks, form and metadata intact).
 */
export async function splitBySizeDetailed(file: File, maxSizeBytes: number): Promise<SplitBySizeResult> {
  if (!(maxSizeBytes > 0)) {
    throw new Error('Maximum size must be greater than 0');
  }

  const bytes = await toPdfBytes(file);
  // Validation only (empty / not a PDF / encrypted / corrupt -> user-facing PdfToolError).
  const sourcePdf = await loadPdfLib(bytes, { updateMetadata: false });
  const totalPages = sourcePdf.getPageCount();
  const all = Array.from({ length: totalPages }, (_, i) => i);

  if (bytes.length <= maxSizeBytes) {
    return { parts: [{ bytes, pageIndices: all, oversized: false }], oversized: [], maxSizeBytes };
  }

  // A bloated file (orphan objects, shared-resource lists) may fit once re-serialised.
  const whole = await buildPagePart(bytes, all);
  if (whole.length <= maxSizeBytes) {
    return { parts: [{ bytes: whole, pageIndices: all, oversized: false }], oversized: [], maxSizeBytes };
  }

  const bytesPerPage = whole.length / totalPages;
  const parts: SizePart[] = [];
  let start = 0;

  while (start < totalPages) {
    const remaining = totalPages - start;
    const measured = new Map<number, Uint8Array>();
    const measure = async (count: number): Promise<Uint8Array> => {
      let out = measured.get(count);
      if (!out) {
        out = await buildPagePart(bytes, all.slice(start, start + count));
        measured.set(count, out);
      }
      return out;
    };

    // Largest page count that still fits, found by galloping from a byte-based estimate and then
    // bisecting - O(log n) builds per part instead of one build per page.
    let fit = 0; // largest count known to fit (0 = none yet)
    // smallest count known to exceed the limit (the whole document was measured above)
    let fail = start === 0 ? remaining : remaining + 1;
    let probe = Math.min(remaining, Math.max(1, Math.floor(maxSizeBytes / bytesPerPage)));
    while (fail - fit > 1) {
      const size = (await measure(probe)).length;
      if (size <= maxSizeBytes) {
        fit = probe;
        probe = fail <= remaining ? Math.floor((fit + fail) / 2) : Math.min(remaining, probe * 2);
      } else {
        fail = probe;
        probe = fit > 0 ? Math.floor((fit + fail) / 2) : Math.max(1, Math.floor(probe / 2));
      }
    }

    if (fit === 0) {
      // Even a single page exceeds the limit: emit it alone rather than fail completely.
      parts.push({ bytes: await measure(1), pageIndices: [start], oversized: true });
      start += 1;
    } else {
      parts.push({ bytes: await measure(fit), pageIndices: all.slice(start, start + fit), oversized: false });
      start += fit;
    }
  }

  const oversized = parts.map((p, i) => (p.oversized ? i : -1)).filter((i) => i >= 0);
  return { parts, oversized, maxSizeBytes };
}

/**
 * Split a PDF into multiple PDFs based on file size limit
 * @param file PDF file to split
 * @param maxSizeBytes Maximum size in bytes for each split PDF
 * @returns Array of PDF bytes (Uint8Array) for each split
 */
export async function splitBySize(file: File, maxSizeBytes: number): Promise<Uint8Array[]> {
  const result = await splitBySizeDetailed(file, maxSizeBytes);
  return result.parts.map((p) => p.bytes);
}

/**
 * Split PDF by size using size string (e.g., "10 MB")
 */
export async function splitBySizeString(
  file: File,
  sizeString: string
): Promise<Uint8Array[]> {
  const maxSizeBytes = parseSizeToBytes(sizeString);
  return splitBySize(file, maxSizeBytes);
}

/**
 * Download multiple PDF files one by one
 * @param pdfFiles Array of objects with bytes and filename
 * @param delayMs Delay between downloads in milliseconds (default: 1500ms)
 */
export async function downloadSplitPdfs(
  pdfFiles: Array<{ bytes: Uint8Array; filename: string }>,
  delayMs: number = 1500
): Promise<void> {
  // Download files sequentially with delay
  for (let i = 0; i < pdfFiles.length; i++) {
    const file = pdfFiles[i];

    try {
      // @ts-ignore - Uint8Array is compatible with Blob constructor
      const blob = new Blob([file.bytes], { type: 'application/pdf' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = file.filename;
      link.style.display = 'none';
      document.body.appendChild(link);

      // Trigger download
      link.click();

      // Clean up immediately after click
      setTimeout(() => {
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
      }, 100);

      // Wait before next download (except for last file)
      if (i < pdfFiles.length - 1) {
        await new Promise(resolve => setTimeout(resolve, delayMs));
      }
    } catch (error) {
      console.error(`Error downloading ${file.filename}:`, error);
      // Continue with next file even if one fails
    }
  }
}

/**
 * Format bytes to human-readable string
 */
export function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${(bytes / Math.pow(k, i)).toFixed(2)} ${sizes[i]}`;
}
