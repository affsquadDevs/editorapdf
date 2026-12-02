import type { PDFDocumentProxy } from 'pdfjs-dist';
import { openPdfjsDocument } from './pdfjsLoader';
import { classifyPdfError, isPdfToolError, loadPdfLib, toPdfBytes, type PdfToolErrorCode } from './pdfErrors';
import { buildPagePart } from './splitBySize';

// pdfjs-dist is loaded lazily (see ./pdfjsLoader) so it stays out of the tool-page
// first-load bundle; the worker is configured inside the loader on first use.

interface Bookmark {
  title: string;
  /** 0-based; null when the bookmark does not lead to a page (web link, remote file, dangling name) */
  pageIndex: number | null;
  level: number; // 1-based (1 = top level, 2 = nested, etc.)
  children?: Bookmark[];
}

/** Why bookmark information could not be read (as opposed to "the PDF has no outline"). */
export type BookmarkInfoError = 'encrypted' | 'unreadable' | 'engine' | 'no-destinations';

export interface BookmarkInfo {
  hasBookmarks: boolean;
  levels: number[];
  count: number;
  bookmarks: Bookmark[];
  /** bookmarks that exist but do not point at a page (ignored by the split) */
  skipped: number;
  error?: BookmarkInfoError;
}

export const FRONT_MATTER_TITLE = 'Front matter';

export interface BookmarkPart {
  bytes: Uint8Array;
  title: string;
  /** 0-based source page indices */
  pageIndices: number[];
  /** pages before the first bookmark of the chosen level (named after the document, not a bookmark) */
  isFrontMatter: boolean;
}

export interface SplitByBookmarksResult {
  pdfs: Uint8Array[];
  titles: string[];
  parts: BookmarkPart[];
  /** bookmarks at the chosen level that were ignored because they do not lead to a page */
  skipped: number;
}

type OutlineItem = Awaited<ReturnType<PDFDocumentProxy['getOutline']>>[number];

async function resolvePageIndex(pdf: PDFDocumentProxy, dest: OutlineItem['dest']): Promise<number | null> {
  try {
    const explicit = typeof dest === 'string' ? await pdf.getDestination(dest) : dest;
    if (!Array.isArray(explicit) || explicit.length === 0) return null;
    const target = explicit[0];
    // Some generators write the page NUMBER instead of a page reference.
    if (Number.isInteger(target)) {
      return target >= 0 && target < pdf.numPages ? (target as number) : null;
    }
    if (target && typeof target === 'object' && 'num' in target) {
      return await pdf.getPageIndex(target);
    }
    return null;
  } catch {
    return null;
  }
}

function firstResolvedPage(items: Bookmark[]): number | null {
  for (const item of items) {
    if (item.pageIndex !== null) return item.pageIndex;
    const nested = item.children ? firstResolvedPage(item.children) : null;
    if (nested !== null) return nested;
  }
  return null;
}

async function extractOutline(pdf: PDFDocumentProxy, items: OutlineItem[], level: number): Promise<Bookmark[]> {
  const result: Bookmark[] = [];
  for (const item of items) {
    if (!item) continue;
    const bookmark: Bookmark = {
      title: item.title || 'Untitled',
      pageIndex: await resolvePageIndex(pdf, item.dest),
      level,
    };
    if (Array.isArray(item.items) && item.items.length > 0) {
      bookmark.children = await extractOutline(pdf, item.items, level + 1);
      // "Folder" entries (Part I / Part II) often carry no destination of their own: they start
      // where their first child starts.
      if (bookmark.pageIndex === null) bookmark.pageIndex = firstResolvedPage(bookmark.children);
    }
    result.push(bookmark);
  }
  return result;
}

/**
 * Read the outline with pdf.js. Returns [] only when the document genuinely has no outline;
 * load failures (empty / corrupt / encrypted / engine unavailable) propagate as PdfToolError.
 */
async function extractBookmarksFromPdfjs(bytes: Uint8Array): Promise<Bookmark[]> {
  const pdf = await openPdfjsDocument(bytes, { verbosity: 0 });
  try {
    const outline = await pdf.getOutline();
    if (!outline || outline.length === 0) return [];
    return await extractOutline(pdf, outline, 1);
  } finally {
    await pdf.destroy().catch(() => undefined);
  }
}

/**
 * Flatten bookmarks to a single array with all levels
 */
function flattenBookmarks(bookmarks: Bookmark[]): Bookmark[] {
  const result: Bookmark[] = [];

  for (const bookmark of bookmarks) {
    result.push(bookmark);
    if (bookmark.children && bookmark.children.length > 0) {
      result.push(...flattenBookmarks(bookmark.children));
    }
  }

  return result;
}

const NO_BOOKMARKS_MESSAGE = 'No bookmarks found in PDF. Please ensure your PDF has bookmarks/outline structure.';
const NO_DESTINATIONS_MESSAGE =
  'No bookmarks found that lead to a page in this PDF. Its bookmarks are web links or point outside the document, so there is nothing to split at.';

/**
 * Split PDF by bookmarks at a specific level
 * @param file PDF file to split
 * @param bookmarkLevel Level of bookmarks to split at (1 = top level, 2 = second level, etc.)
 * @returns Object with PDF bytes array and bookmark titles
 */
export async function splitByBookmarks(
  file: File,
  bookmarkLevel: number = 1
): Promise<SplitByBookmarksResult> {
  if (bookmarkLevel < 1 || bookmarkLevel > 10) {
    throw new Error('Bookmark level must be between 1 and 10');
  }

  const bytes = await toPdfBytes(file);
  // Validation only (user-facing errors for empty / corrupt / encrypted input) + page count.
  const sourcePdf = await loadPdfLib(bytes, { updateMetadata: false });
  const totalPages = sourcePdf.getPageCount();

  const allBookmarks = await extractBookmarksFromPdfjs(bytes);
  if (allBookmarks.length === 0) {
    throw new Error(NO_BOOKMARKS_MESSAGE);
  }

  const flat = flattenBookmarks(allBookmarks);
  const resolvable = flat.filter((b) => b.pageIndex !== null);
  if (resolvable.length === 0) {
    throw new Error(NO_DESTINATIONS_MESSAGE);
  }

  const atLevel = flat.filter((b) => b.level === bookmarkLevel);
  const bookmarksAtLevel = atLevel.filter((b) => b.pageIndex !== null);
  const skipped = atLevel.length - bookmarksAtLevel.length;

  if (bookmarksAtLevel.length === 0) {
    const allLevels = resolvable.map(b => b.level);
    const maxLevel = Math.max(...allLevels);
    const minLevel = Math.min(...allLevels);

    if (bookmarkLevel > maxLevel) {
      throw new Error(`No bookmarks found at level ${bookmarkLevel}. Maximum level in this PDF is ${maxLevel}.`);
    }

    if (bookmarkLevel < minLevel) {
      throw new Error(`No bookmarks found at level ${bookmarkLevel}. Minimum level in this PDF is ${minLevel}.`);
    }

    throw new Error(`No bookmarks found at level ${bookmarkLevel}. Available levels: ${Array.from(new Set(allLevels)).sort().join(', ')}`);
  }

  // Sort by page (stable, so bookmarks on the same page keep their outline order)
  bookmarksAtLevel.sort((a, b) => (a.pageIndex as number) - (b.pageIndex as number));

  const ranges: Array<{ pages: number[]; title: string; isFrontMatter: boolean }> = [];

  // Cover / table of contents before the first bookmark must not be lost.
  const firstPage = Math.min(bookmarksAtLevel[0].pageIndex as number, totalPages - 1);
  if (firstPage > 0) {
    ranges.push({
      pages: Array.from({ length: firstPage }, (_, i) => i),
      title: FRONT_MATTER_TITLE,
      isFrontMatter: true,
    });
  }

  for (let i = 0; i < bookmarksAtLevel.length; i++) {
    const bookmark = bookmarksAtLevel[i];
    let startPage = Math.max(0, Math.min(bookmark.pageIndex as number, totalPages - 1));

    // End page is either the start of the next bookmark, or the end of the document
    let endPage: number;
    if (i < bookmarksAtLevel.length - 1) {
      endPage = Math.max(startPage, Math.min((bookmarksAtLevel[i + 1].pageIndex as number) - 1, totalPages - 1));
    } else {
      endPage = totalPages - 1;
    }

    if (startPage > endPage) {
      startPage = endPage;
    }

    const pages: number[] = [];
    for (let page = startPage; page <= endPage && page < totalPages; page++) {
      pages.push(page);
    }

    if (pages.length > 0) {
      ranges.push({ pages, title: bookmark.title, isFrontMatter: false });
    }
  }

  if (ranges.length === 0) {
    throw new Error('Could not create page ranges from bookmarks.');
  }

  const parts: BookmarkPart[] = [];
  for (const range of ranges) {
    parts.push({
      bytes: await buildPagePart(bytes, range.pages),
      title: range.title,
      pageIndices: range.pages,
      isFrontMatter: range.isFrontMatter,
    });
  }

  return {
    pdfs: parts.map((p) => p.bytes),
    titles: parts.map((p) => p.title),
    parts,
    skipped,
  };
}

/**
 * Split PDF by bookmarks using bookmark level (simplified interface)
 */
export async function splitByBookmarksSimple(
  file: File,
  bookmarkLevel: number = 1
): Promise<Uint8Array[]> {
  const result = await splitByBookmarks(file, bookmarkLevel);
  return result.pdfs;
}

function bookmarkErrorFor(err: unknown): BookmarkInfoError {
  const code: PdfToolErrorCode | null = isPdfToolError(err) ? err.code : classifyPdfError(err);
  if (code === 'PDF_ENCRYPTED') return 'encrypted';
  if (code === 'PDF_ENGINE_UNAVAILABLE') return 'engine';
  return 'unreadable';
}

/**
 * Get bookmark information from PDF (for preview). Never throws: a document that cannot be read
 * comes back with hasBookmarks:false and an `error` code so the UI can tell "no outline" apart
 * from "could not load".
 */
export async function getBookmarkInfo(file: File): Promise<BookmarkInfo> {
  const none: BookmarkInfo = { hasBookmarks: false, levels: [], count: 0, bookmarks: [], skipped: 0 };
  try {
    const bytes = await toPdfBytes(file);
    const bookmarks = await extractBookmarksFromPdfjs(bytes);
    // pdf.js opens owner-password-only files, pdf-lib (which does the split) does not: find out now
    // so the button can stay disabled instead of failing at run time.
    await loadPdfLib(bytes, { updateMetadata: false });

    if (bookmarks.length === 0) return none;

    const allBookmarks = flattenBookmarks(bookmarks);
    const resolvable = allBookmarks.filter((b) => b.pageIndex !== null);
    const skipped = allBookmarks.length - resolvable.length;
    if (resolvable.length === 0) {
      return { ...none, bookmarks: allBookmarks, skipped, error: 'no-destinations' };
    }
    const levels = Array.from(new Set(resolvable.map(b => b.level))).sort((a, b) => a - b);

    return {
      hasBookmarks: true,
      levels,
      count: resolvable.length,
      bookmarks: allBookmarks,
      skipped,
    };
  } catch (e) {
    console.error('Error getting bookmark info:', e);
    return { ...none, error: bookmarkErrorFor(e) };
  }
}

export type { Bookmark };

// ---------------------------------------------------------------------------------------------
// File names
// ---------------------------------------------------------------------------------------------

/**
 * A bookmark title as a file-name component: only characters that are illegal in file names are
 * removed (so Cyrillic, CJK and accented titles survive), bidi/zero-width controls are stripped
 * (RTL-override spoofing), whitespace is collapsed, Windows-hostile trailing dots/spaces trimmed,
 * length limited by code points. Empty results fall back to `fallback`.
 */
export function sanitizeFileNamePart(title: string, fallback: string): string {
  const cleaned = title
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '')
    .replace(/[​-‏‪-‮⁦-⁩﻿]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const limited = Array.from(cleaned).slice(0, 80).join('').replace(/[. ]+$/, '').trim();
  return limited || fallback;
}

/**
 * `${baseName}_${title}.pdf` for every title, de-duplicated (" (2)", " (3)", ...) so two bookmarks
 * called "Summary" never produce the same download name.
 */
export function buildPartFileNames(baseName: string, titles: string[]): string[] {
  const taken = new Set<string>();
  return titles.map((title, i) => {
    const part = sanitizeFileNamePart(title, `bookmark_${i + 1}`);
    let name = `${baseName}_${part}.pdf`;
    for (let n = 2; taken.has(name.toLowerCase()); n++) {
      name = `${baseName}_${part} (${n}).pdf`;
    }
    taken.add(name.toLowerCase());
    return name;
  });
}

/**
 * Download multiple PDF files one by one
 */
export async function downloadSplitPdfs(
  pdfFiles: Array<{ bytes: Uint8Array; filename: string }>,
  delayMs: number = 1500
): Promise<void> {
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

      link.click();

      setTimeout(() => {
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
      }, 100);

      if (i < pdfFiles.length - 1) {
        await new Promise(resolve => setTimeout(resolve, delayMs));
      }
    } catch (error) {
      console.error(`Error downloading ${file.filename}:`, error);
    }
  }
}
