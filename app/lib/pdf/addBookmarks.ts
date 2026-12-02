import {
  PDFDocument,
  PDFArray,
  PDFDict,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFRef,
  PDFString,
} from 'pdf-lib';
import { loadPdfLib } from './pdfErrors';
import { pruneUnreachableObjects } from './pageOps';

export interface Bookmark {
  title: string;
  pageNumber: number; // 1-based
  level?: number;
  children?: Bookmark[];
}

export interface BookmarkOptions {
  bookmarks: Bookmark[];
  /** If true (default), replace existing document outline; otherwise append after it. */
  replaceExisting?: boolean;
}

/** A flat editor row: `level` 0 = top level, 1 = child of the previous level-0 row, ... */
export interface BookmarkRow {
  title: string;
  pageNumber: number; // 1-based
  level: number;
}

const MAX_TITLE_LENGTH = 500;

function sanitizeTitle(title: string): string {
  const t = title
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '')
    .trim();
  if (t.length === 0) return 'Untitled';
  // Cut by code points so a surrogate pair (emoji) is never split in half.
  return Array.from(t).slice(0, MAX_TITLE_LENGTH).join('');
}

function validateBookmarks(items: Bookmark[], totalPages: number): void {
  for (const bm of items) {
    if (!Number.isInteger(bm.pageNumber) || bm.pageNumber < 1 || bm.pageNumber > totalPages) {
      throw new Error(
        `Invalid page number ${bm.pageNumber} for bookmark "${bm.title}"`,
      );
    }
    if (bm.children?.length) {
      validateBookmarks(bm.children, totalPages);
    }
  }
}

/**
 * Build outline tree: returns First/Last refs and total outline items in this subtree.
 */
function outlineSubtree(
  items: Bookmark[],
  parentRef: PDFRef,
  pdfDoc: PDFDocument,
): { first: PDFRef | null; last: PDFRef | null; totalItems: number } {
  const context = pdfDoc.context;
  let prevRef: PDFRef | null = null;
  let firstRef: PDFRef | null = null;
  let lastRef: PDFRef | null = null;
  let sumTotal = 0;

  for (const bm of items) {
    const page = pdfDoc.getPage(bm.pageNumber - 1);
    const dest = context.obj([page.ref, 'XYZ', null, null, null]);
    const dict = PDFDict.withContext(context);
    // UTF-16BE hex string: survives any Unicode title and needs no escaping of ( ) \.
    dict.set(PDFName.of('Title'), PDFHexString.fromText(sanitizeTitle(bm.title)));
    dict.set(PDFName.of('Parent'), parentRef);
    dict.set(PDFName.of('Dest'), dest);

    if (prevRef) {
      dict.set(PDFName.of('Prev'), prevRef);
    }
    const itemRef = context.register(dict);
    if (prevRef) {
      context.lookup(prevRef, PDFDict).set(PDFName.of('Next'), itemRef);
    }
    if (!firstRef) firstRef = itemRef;
    lastRef = itemRef;
    prevRef = itemRef;

    let childSubtreeTotal = 0;
    if (bm.children?.length) {
      const sub = outlineSubtree(bm.children, itemRef, pdfDoc);
      dict.set(PDFName.of('First'), sub.first!);
      dict.set(PDFName.of('Last'), sub.last!);
      dict.set(PDFName.of('Count'), PDFNumber.of(sub.totalItems));
      childSubtreeTotal = sub.totalItems;
    }
    sumTotal += 1 + childSubtreeTotal;
  }

  return { first: firstRef, last: lastRef, totalItems: sumTotal };
}

/** The existing /Outlines root when it is a usable, non-empty dictionary. */
function existingOutlineRoot(pdfDoc: PDFDocument): { ref: PDFRef; dict: PDFDict } | null {
  const raw = pdfDoc.catalog.get(PDFName.of('Outlines'));
  if (!(raw instanceof PDFRef)) return null;
  const dict = pdfDoc.context.lookupMaybe(raw, PDFDict);
  if (!dict) return null;
  const first = dict.get(PDFName.of('First'));
  const last = dict.get(PDFName.of('Last'));
  if (!(first instanceof PDFRef) || !(last instanceof PDFRef)) return null;
  if (!pdfDoc.context.lookupMaybe(last, PDFDict)) return null;
  return { ref: raw, dict };
}

/**
 * Add or replace PDF bookmarks (document outline).
 */
export async function addBookmarks(
  file: File,
  options: BookmarkOptions,
): Promise<Uint8Array> {
  const { bookmarks, replaceExisting = true } = options;

  if (!bookmarks || bookmarks.length === 0) {
    throw new Error('At least one bookmark is required');
  }

  const pdfDoc = await loadPdfLib(file);
  const totalPages = pdfDoc.getPageCount();

  validateBookmarks(bookmarks, totalPages);

  const context = pdfDoc.context;
  const existing = replaceExisting ? null : existingOutlineRoot(pdfDoc);

  if (existing) {
    // Append after the last top-level item of the outline that is already there.
    const result = outlineSubtree(bookmarks, existing.ref, pdfDoc);
    if (!result.first || !result.last) {
      throw new Error('Failed to create outline');
    }
    const oldLastRef = existing.dict.get(PDFName.of('Last')) as PDFRef;
    const oldLast = context.lookup(oldLastRef, PDFDict);
    oldLast.set(PDFName.of('Next'), result.first);
    context.lookup(result.first, PDFDict).set(PDFName.of('Prev'), oldLastRef);
    existing.dict.set(PDFName.of('Last'), result.last);
    const oldCount = existing.dict.lookupMaybe(PDFName.of('Count'), PDFNumber)?.asNumber();
    const visibleBefore = Number.isFinite(oldCount) ? Math.abs(oldCount as number) : countOutlineItems(pdfDoc, existing.dict);
    existing.dict.set(PDFName.of('Count'), PDFNumber.of(visibleBefore + result.totalItems));
    return pdfDoc.save();
  }

  pdfDoc.catalog.delete(PDFName.of('Outlines'));

  const rootDict = PDFDict.withContext(context);
  rootDict.set(PDFName.of('Type'), PDFName.of('Outlines'));
  const rootRef = context.register(rootDict);

  const result = outlineSubtree(bookmarks, rootRef, pdfDoc);
  if (!result.first || !result.last) {
    throw new Error('Failed to create outline');
  }

  rootDict.set(PDFName.of('First'), result.first);
  rootDict.set(PDFName.of('Last'), result.last);
  rootDict.set(PDFName.of('Count'), PDFNumber.of(result.totalItems));

  pdfDoc.catalog.set(PDFName.of('Outlines'), rootRef);

  // The replaced outline items are unreachable now; drop them so old titles do not linger in the file.
  pruneUnreachableObjects(pdfDoc);

  return pdfDoc.save();
}

/* ------------------------------------------------------------------------------------------ */
/* Reading the existing outline (so the editor can start from it)                             */
/* ------------------------------------------------------------------------------------------ */

const MAX_OUTLINE_ITEMS = 5000;

function countOutlineItems(pdfDoc: PDFDocument, parent: PDFDict): number {
  let n = 0;
  const seen = new Set<string>();
  const walk = (node: PDFDict) => {
    let cur = node.get(PDFName.of('First'));
    while (cur instanceof PDFRef && !seen.has(cur.toString()) && n < MAX_OUTLINE_ITEMS) {
      seen.add(cur.toString());
      const item = pdfDoc.context.lookupMaybe(cur, PDFDict);
      if (!item) break;
      n += 1;
      walk(item);
      cur = item.get(PDFName.of('Next'));
    }
  };
  walk(parent);
  return n;
}

function decodeTitle(obj: unknown): string {
  if (obj instanceof PDFHexString || obj instanceof PDFString) {
    try {
      return obj.decodeText();
    } catch {
      return '';
    }
  }
  return '';
}

/** Index of the page a destination array points to, or null when it cannot be resolved. */
function pageIndexOfDest(pdfDoc: PDFDocument, dest: unknown, pageIndexByRef: Map<string, number>): number | null {
  const arr = dest instanceof PDFRef ? pdfDoc.context.lookupMaybe(dest, PDFArray) : dest;
  if (!(arr instanceof PDFArray) || arr.size() === 0) return null;
  const target = arr.get(0);
  if (target instanceof PDFRef) {
    const idx = pageIndexByRef.get(target.toString());
    return idx === undefined ? null : idx;
  }
  // A bare integer is a page index (allowed for remote destinations; some producers emit it anyway).
  if (target instanceof PDFNumber) {
    const n = target.asNumber();
    return Number.isInteger(n) && n >= 0 && n < pdfDoc.getPageCount() ? n : null;
  }
  return null;
}

/** Looks a named destination up in /Dests and /Names /Dests (name tree with /Kids). */
function lookupNamedDest(pdfDoc: PDFDocument, name: string): unknown {
  const dests = pdfDoc.catalog.lookupMaybe(PDFName.of('Dests'), PDFDict);
  if (dests) {
    const direct = dests.get(PDFName.of(name));
    if (direct) return direct;
  }
  const names = pdfDoc.catalog.lookupMaybe(PDFName.of('Names'), PDFDict);
  const tree = names?.lookupMaybe(PDFName.of('Dests'), PDFDict);
  if (!tree) return undefined;
  let found: unknown;
  const seen = new Set<PDFDict>();
  const visit = (node: PDFDict) => {
    if (found !== undefined || seen.has(node)) return;
    seen.add(node);
    const list = node.lookupMaybe(PDFName.of('Names'), PDFArray);
    if (list) {
      for (let i = 0; i + 1 < list.size(); i += 2) {
        if (decodeTitle(list.lookup(i)) === name) {
          found = list.get(i + 1);
          return;
        }
      }
    }
    const kids = node.lookupMaybe(PDFName.of('Kids'), PDFArray);
    if (kids) {
      for (let i = 0; i < kids.size(); i++) {
        const kid = kids.lookupMaybe(i, PDFDict);
        if (kid) visit(kid);
      }
    }
  };
  visit(tree);
  return found;
}

function resolveDestination(pdfDoc: PDFDocument, item: PDFDict, pageIndexByRef: Map<string, number>): number | null {
  const ctx = pdfDoc.context;
  let dest: unknown = item.get(PDFName.of('Dest'));
  if (dest === undefined) {
    const action = item.lookupMaybe(PDFName.of('A'), PDFDict);
    if (action && action.get(PDFName.of('S')) === PDFName.of('GoTo')) {
      dest = action.get(PDFName.of('D'));
    }
  }
  if (dest instanceof PDFRef) dest = ctx.lookup(dest);
  if (dest instanceof PDFString || dest instanceof PDFHexString) {
    dest = lookupNamedDest(pdfDoc, decodeTitle(dest));
  } else if (dest instanceof PDFName) {
    dest = lookupNamedDest(pdfDoc, dest.decodeText());
  }
  if (dest instanceof PDFRef) dest = ctx.lookup(dest);
  if (dest instanceof PDFDict) dest = dest.get(PDFName.of('D'));
  return pageIndexOfDest(pdfDoc, dest, pageIndexByRef);
}

/**
 * The document's outline as a tree of bookmarks (1-based page numbers). Items whose
 * destination cannot be resolved point at page 1. Returns [] when there is no outline.
 */
export function readBookmarksFromDocument(pdfDoc: PDFDocument): Bookmark[] {
  const ctx = pdfDoc.context;
  const root = pdfDoc.catalog.lookupMaybe(PDFName.of('Outlines'), PDFDict);
  if (!root) return [];
  const pageIndexByRef = new Map<string, number>();
  pdfDoc.getPages().forEach((p, i) => pageIndexByRef.set(p.ref.toString(), i));
  const seen = new Set<string>();
  let total = 0;

  const walk = (parent: PDFDict, level: number): Bookmark[] => {
    const out: Bookmark[] = [];
    let cur = parent.get(PDFName.of('First'));
    while (cur instanceof PDFRef && total < MAX_OUTLINE_ITEMS) {
      const key = cur.toString();
      if (seen.has(key)) break;
      seen.add(key);
      const item = ctx.lookupMaybe(cur, PDFDict);
      if (!item) break;
      total += 1;
      const pageIndex = resolveDestination(pdfDoc, item, pageIndexByRef);
      const bm: Bookmark = {
        title: decodeTitle(item.get(PDFName.of('Title'))),
        pageNumber: (pageIndex ?? 0) + 1,
        level,
      };
      const children = walk(item, level + 1);
      if (children.length) bm.children = children;
      out.push(bm);
      cur = item.get(PDFName.of('Next'));
    }
    return out;
  };

  return walk(root, 0);
}

/** Convenience wrapper around `readBookmarksFromDocument` for a File. */
export async function readBookmarks(file: File): Promise<Bookmark[]> {
  const pdfDoc = await loadPdfLib(file);
  return readBookmarksFromDocument(pdfDoc);
}

/** Tree -> flat editor rows (document order, with nesting level). */
export function flattenBookmarks(items: Bookmark[], level = 0): BookmarkRow[] {
  const out: BookmarkRow[] = [];
  for (const bm of items) {
    out.push({ title: bm.title, pageNumber: bm.pageNumber, level });
    if (bm.children?.length) out.push(...flattenBookmarks(bm.children, level + 1));
  }
  return out;
}

/**
 * Flat editor rows -> tree. A row can be nested at most one level deeper than the row
 * before it; deeper values are clamped so the tree is always well-formed.
 */
export function buildBookmarkTree(rows: BookmarkRow[]): Bookmark[] {
  const root: Bookmark[] = [];
  const stack: Array<{ node: Bookmark; level: number }> = [];
  for (const row of rows) {
    const maxLevel = stack.length ? stack[stack.length - 1].level + 1 : 0;
    const level = Math.max(0, Math.min(Math.floor(row.level) || 0, maxLevel));
    const node: Bookmark = { title: row.title, pageNumber: row.pageNumber, level };
    while (stack.length && stack[stack.length - 1].level >= level) stack.pop();
    if (stack.length) {
      const parent = stack[stack.length - 1].node;
      (parent.children ??= []).push(node);
    } else {
      root.push(node);
    }
    stack.push({ node, level });
  }
  return root;
}

export function downloadBookmarkedPdf(pdfBytes: Uint8Array, filename: string): void {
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
