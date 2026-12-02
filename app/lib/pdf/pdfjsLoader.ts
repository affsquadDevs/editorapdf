// Lazily load pdfjs-dist so it is NOT bundled into the tool-page first-load JS.
//
// pdfjs-dist (~300 kB) is only needed once the user actually opens a PDF (preview
// rendering, bookmark splitting, image extraction). Statically importing it in the
// lib/pdf modules pulled it into the tool landing-page bundle. This loader imports it
// on first use and configures the worker exactly once. It returns the same module
// namespace a static `import * as pdfjsLib from 'pdfjs-dist'` would, so every call site
// (pdfjs.getDocument(...), pdfjs.OPS.*, etc.) is behavior-identical.
//
// The worker, the CMaps (CJK text) and the standard-font data are served from this
// origin (public/pdfjs/, copied from node_modules by scripts/copy-static-assets.js):
// the site promises that files never leave the browser, and a third-party CDN that is
// blocked, offline or slow used to kill every pdf.js tool with "Setting up fake worker
// failed". Every call site must open documents through openPdfjsDocument() so the asset
// URLs and the friendly error mapping are applied everywhere.

import type { DocumentInitParameters, PDFDocumentProxy } from 'pdfjs-dist/types/src/display/api'
import { PdfToolError, assertPdfBytes, classifyPdfError } from './pdfErrors'

type Pdfjs = typeof import('pdfjs-dist')

/** Public paths of the self-hosted pdf.js assets (see scripts/copy-static-assets.js). */
export const PDFJS_WORKER_PATH = '/pdfjs/pdf.worker.min.js'
export const PDFJS_CMAP_PATH = '/pdfjs/cmaps/'
export const PDFJS_STANDARD_FONT_PATH = '/pdfjs/standard_fonts/'

// pdf.js decides "Node or browser" by `process`, not by `window`: under Node it ALWAYS uses the
// fake worker and `require()`s workerSrc, so a DOM shim (jsdom tests, SSR polyfills) must not
// make us hand it an http:// worker URL or http:// CMap URLs.
const isNode =
  typeof process === 'object' &&
  process !== null &&
  typeof process.versions?.node === 'string' &&
  !(process as { browser?: boolean }).browser
const isBrowser = !isNode && typeof window !== 'undefined' && typeof document !== 'undefined'

let _pdfjs: Pdfjs | null = null
let _loading: Promise<Pdfjs> | null = null

export function getPdfjs(): Promise<Pdfjs> {
  if (_pdfjs) return Promise.resolve(_pdfjs)
  if (!_loading) {
    _loading = import('pdfjs-dist').then((mod) => {
      // Handle both ESM namespace and CJS interop shapes.
      const pdfjs = (((mod as any).getDocument ? mod : (mod as any).default) ?? mod) as Pdfjs
      if (isBrowser && !pdfjs.GlobalWorkerOptions.workerSrc) {
        pdfjs.GlobalWorkerOptions.workerSrc = new URL(PDFJS_WORKER_PATH, window.location.href).href
      }
      // In Node (unit tests) pdf.js keeps using its built-in fake worker.
      _pdfjs = pdfjs
      return pdfjs
    })
  }
  return _loading
}

/**
 * Where pdf.js finds CMaps and standard-font data: absolute same-origin URLs in the browser
 * (the worker fetches them), the pdfjs-dist package directory in Node (read from disk).
 */
export function pdfjsAssetParams(): Pick<DocumentInitParameters, 'cMapUrl' | 'cMapPacked' | 'standardFontDataUrl'> {
  if (isBrowser) {
    return {
      cMapUrl: new URL(PDFJS_CMAP_PATH, window.location.href).href,
      cMapPacked: true,
      standardFontDataUrl: new URL(PDFJS_STANDARD_FONT_PATH, window.location.href).href,
    }
  }
  const cwd = typeof process !== 'undefined' && typeof process.cwd === 'function' ? process.cwd() : '.'
  const pkg = `${cwd}/node_modules/pdfjs-dist/`
  return { cMapUrl: `${pkg}cmaps/`, cMapPacked: true, standardFontDataUrl: `${pkg}standard_fonts/` }
}

export interface OpenPdfjsOptions extends Omit<DocumentInitParameters, 'data' | 'url' | 'isEvalSupported'> {
  /**
   * pdf.js transfers the data buffer to the worker, which DETACHES it (the caller's bytes become
   * unusable, e.g. for a later pdf-lib load of the same file). By default the bytes are copied;
   * pass true when the buffer is not reused afterwards and the copy would be wasteful.
   */
  transferData?: boolean
}

/**
 * The one way to open a PDF with pdf.js in this app:
 *
 *   const pdf = await openPdfjsDocument(await file.arrayBuffer())
 *   const pdf = await openPdfjsDocument(bytes, { verbosity: 0 })
 *
 * Applies the self-hosted CMap/standard-font URLs and turns pdf.js failures into PdfToolError
 * (PDF_ENCRYPTED for password-protected files, PDF_CORRUPT / NOT_A_PDF / PDF_EMPTY for unreadable
 * input, PDF_ENGINE_UNAVAILABLE when the worker script cannot be loaded).
 */
export async function openPdfjsDocument(
  data: ArrayBuffer | Uint8Array,
  extra: OpenPdfjsOptions = {},
): Promise<PDFDocumentProxy> {
  const { transferData = false, ...params } = extra
  const view = data instanceof Uint8Array ? data : new Uint8Array(data)
  assertPdfBytes(view)
  // pdf.js refuses a Node Buffer outright ("Please provide binary data as `Uint8Array`"), so hand
  // it a plain Uint8Array: a fresh copy by default (`new Uint8Array(view)` copies even a Buffer,
  // unlike Buffer#slice), or a plain view over the same memory when the caller opted in to the
  // transfer.
  const bytes = transferData
    ? view.constructor === Uint8Array
      ? view
      : new Uint8Array(view.buffer, view.byteOffset, view.byteLength)
    : new Uint8Array(view)

  let pdfjs: Pdfjs
  try {
    pdfjs = await getPdfjs()
  } catch (err) {
    // The pdfjs-dist chunk itself could not be fetched (offline, blocked, stale deploy).
    throw new PdfToolError('PDF_ENGINE_UNAVAILABLE', undefined, { cause: err })
  }
  try {
    // Keep PDF.js font rendering off the dynamic evaluation path (CVE-2024-4367).
    const task = pdfjs.getDocument({ ...pdfjsAssetParams(), ...params, data: bytes, isEvalSupported: false })
    return await task.promise
  } catch (err) {
    throw new PdfToolError(classifyPdfError(err) ?? 'PDF_CORRUPT', undefined, { cause: err })
  }
}
