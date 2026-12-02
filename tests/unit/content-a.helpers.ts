/**
 * Helpers shared by the content-a audit tests (add-qr-code, add-barcode).
 * Not a test file (no .test. in the name) - only imported by the content-a / add-qr-code / add-barcode tests.
 */
import path from 'node:path';
import { PDFHexString } from 'pdf-lib';
import type { Browser, Page } from 'playwright-core';
import { makePdfDoc } from '../helpers/fixtures';
import { ToolSession } from '../helpers/browser';

export const MM = 72 / 25.4;

export interface VisualImage {
  name: string;
  /** Pixel size of the embedded image XObject. */
  pxWidth: number;
  pxHeight: number;
  /** Bounding box in *viewport* coordinates (what the user sees: origin top-left, CropBox + /Rotate applied), in pt. */
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
  cx: number;
  cy: number;
  /** Centre normalised to the visible page (0..1, y from the top) - the same convention the UI uses. */
  nx: number;
  ny: number;
  /** True when the image x axis points right and its y axis points up on screen (not rotated / mirrored). */
  upright: boolean;
}

export interface VisualPage {
  width: number;
  height: number;
  rotation: number;
  images: VisualImage[];
}

type M = [number, number, number, number, number, number];
const mul = (m: number[], n: number[]): M => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];
const apply = (m: number[], x: number, y: number): [number, number] => [
  m[0] * x + m[2] * y + m[4],
  m[1] * x + m[3] * y + m[5],
];

/**
 * Where every image XObject ends up ON SCREEN (pdfjs viewport space) for each page.
 * Uses the pdfjs operator list, so it is independent of how the image was drawn.
 */
export async function visualImages(bytes: Uint8Array): Promise<VisualPage[]> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.js');
  const lib = pdfjs.getDocument ? pdfjs : pdfjs.default;
  const doc = await lib.getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
  const OPS = lib.OPS;
  const pages: VisualPage[] = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const vp = page.getViewport({ scale: 1 });
    const ops = await page.getOperatorList();
    let ctm: M = [1, 0, 0, 1, 0, 0];
    const stack: M[] = [];
    const images: VisualImage[] = [];
    ops.fnArray.forEach((fn: number, i: number) => {
      if (fn === OPS.save) stack.push(ctm.slice() as M);
      else if (fn === OPS.restore) ctm = stack.pop() ?? ctm;
      else if (fn === OPS.transform) ctm = mul(ctm, ops.argsArray[i]);
      else if (fn === OPS.paintImageXObject || fn === OPS.paintJpegXObject || fn === OPS.paintImageXObjectRepeat) {
        const full = mul(vp.transform, ctm);
        const p00 = apply(full, 0, 0);
        const p10 = apply(full, 1, 0);
        const p01 = apply(full, 0, 1);
        const p11 = apply(full, 1, 1);
        const xs = [p00[0], p10[0], p01[0], p11[0]];
        const ys = [p00[1], p10[1], p01[1], p11[1]];
        const left = Math.min(...xs);
        const right = Math.max(...xs);
        const top = Math.min(...ys);
        const bottom = Math.max(...ys);
        const ax = [p10[0] - p00[0], p10[1] - p00[1]];
        const ay = [p01[0] - p00[0], p01[1] - p00[1]];
        const upright = ax[0] > 0 && Math.abs(ax[1]) < 1e-3 * Math.abs(ax[0]) + 1e-6 && ay[1] < 0 && Math.abs(ay[0]) < 1e-3 * Math.abs(ay[1]) + 1e-6;
        const [name, pxWidth, pxHeight] = ops.argsArray[i];
        images.push({
          name: String(name),
          pxWidth,
          pxHeight,
          left,
          top,
          right,
          bottom,
          width: right - left,
          height: bottom - top,
          cx: (left + right) / 2,
          cy: (top + bottom) / 2,
          nx: (left + right) / 2 / vp.width,
          ny: (top + bottom) / 2 / vp.height,
          upright,
        });
      }
    });
    pages.push({ width: vp.width, height: vp.height, rotation: page.rotate, images });
  }
  await doc.destroy();
  return pages;
}

/** A PDF whose trailer carries an /Encrypt dictionary (pdf-lib and every viewer treat it as password protected). */
export async function makeEncryptedPdf(): Promise<Uint8Array> {
  const doc = await makePdfDoc({ pages: 1 });
  const enc = doc.context.obj({
    Filter: 'Standard',
    V: 1,
    R: 2,
    P: -44,
    O: PDFHexString.of('00'.repeat(32)),
    U: PDFHexString.of('00'.repeat(32)),
  });
  doc.context.trailerInfo.Encrypt = doc.context.register(enc);
  return doc.save({ useObjectStreams: false });
}

const PDFJS_BUILD = path.resolve(__dirname, '../../node_modules/pdfjs-dist/build');

/**
 * Renders page `pageNumber` of `pdfBytes` with pdfjs inside headless Chrome (exactly what a viewer shows,
 * including clipping at the page edge) and scans it with Chrome's native BarcodeDetector.
 * Returns the decoded raw values (empty when nothing on the page is scannable).
 */
export async function scanRenderedPage(
  page: Page,
  pdfBytes: Uint8Array,
  pageNumber = 1,
  scale = 3,
): Promise<Array<{ format: string; rawValue: string }>> {
  const ctx = page.context();
  const scanner = await ctx.newPage();
  try {
    // BarcodeDetector only exists in a secure context -> serve an empty document from the (localhost) app origin.
    const origin = new URL(page.url()).origin;
    await scanner.route('**/__content_a_scanner__', (route) =>
      route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><html><body></body></html>' }),
    );
    await scanner.goto(`${origin}/__content_a_scanner__`);
    await scanner.addScriptTag({ path: path.join(PDFJS_BUILD, 'pdf.min.js') });
    // Loading the worker script on the main thread registers globalThis.pdfjsWorker => no network / no real worker needed.
    await scanner.addScriptTag({ path: path.join(PDFJS_BUILD, 'pdf.worker.min.js') });
    const b64 = Buffer.from(pdfBytes).toString('base64');
    return await scanner.evaluate(
      async ({ b64, pageNumber, scale }) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const w = window as any;
        const lib = w.pdfjsLib ?? w['pdfjs-dist/build/pdf'];
        const data = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        const doc = await lib.getDocument({ data }).promise;
        const pg = await doc.getPage(pageNumber);
        const vp = pg.getViewport({ scale });
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(vp.width);
        canvas.height = Math.ceil(vp.height);
        const c2d = canvas.getContext('2d')!;
        c2d.fillStyle = '#fff';
        c2d.fillRect(0, 0, canvas.width, canvas.height);
        await pg.render({ canvasContext: c2d, viewport: vp }).promise;
        const detector = new w.BarcodeDetector();
        const found = await detector.detect(canvas);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        return found.map((f: any) => ({ format: f.format as string, rawValue: f.rawValue as string }));
      },
      { b64, pageNumber, scale },
    );
  } finally {
    await scanner.close();
  }
}

/**
 * ToolSession.open waits for 'networkidle'; the page also loads AdSense / Analytics, which now and then keeps the
 * network busy for > 30 s on a loaded machine. Retry instead of failing the test on that.
 */
export async function openTool(browser: Browser, toolId: string, locale = 'en'): Promise<ToolSession> {
  let last: unknown;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      return await ToolSession.open(browser, toolId, locale);
    } catch (e) {
      last = e;
      if (!/Timeout|net::ERR/i.test(String(e))) throw e;
    }
  }
  throw last;
}

/**
 * Uncaught page errors that belong to the app. 'Uncaught (in promise) undefined' is thrown by the third-party ad
 * scripts while the page is still loading (before any file is uploaded; reproduced on an idle tool page), so it is
 * not attributable to the tool under test.
 */
export function appErrors(session: ToolSession): string[] {
  return session.pageErrors.filter((e) => !/^(Error: )?Uncaught \(in promise\) undefined$/.test(e.trim()));
}
