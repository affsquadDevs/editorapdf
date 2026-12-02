/**
 * Geometry helpers shared by the enhance-b audit tests (add-watermark, page-numbers).
 *
 * Everything is measured in the *visual* frame of the page, i.e. what a PDF viewer shows:
 * the pdfjs viewport at scale 1 (top-left origin, y down). That frame already accounts for
 * /Rotate and for MediaBox/CropBox that do not start at 0,0 - exactly the frame the
 * WatermarkPreview component draws in.
 */

export interface VisualPlacement {
  text: string;
  /** Centre of the drawn text/image in viewport units (top-left origin). */
  center: { x: number; y: number };
  /** Same, divided by the viewport size: 0..1 from the left / from the TOP. */
  normCenter: { x: number; y: number };
  /**
   * Reading direction on screen in degrees, CSS convention (y down, positive = clockwise).
   * 0 = upright left-to-right text. CSS `rotate(-45deg)` => -45.
   */
  cssAngle: number;
  /** Axis-aligned bounds of the drawn glyph box in viewport units. */
  bounds: { left: number; top: number; right: number; bottom: number };
  /** Viewport size (what the viewer shows). */
  viewport: { width: number; height: number };
  fontSize: number;
}

async function pdfjsLib(): Promise<any> {
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.js');
  return pdfjs.getDocument ? pdfjs : pdfjs.default;
}

function boundsOf(points: Array<[number, number]>) {
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  return { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
}

/** Where every text run matching `match` ended up on the given page (0-based). */
export async function findText(
  bytes: Uint8Array,
  pageIndex: number,
  match: (s: string) => boolean,
): Promise<VisualPlacement[]> {
  const lib = await pdfjsLib();
  const doc = await lib.getDocument({ data: new Uint8Array(bytes), verbosity: 0, useSystemFonts: true }).promise;
  try {
    const page = await doc.getPage(pageIndex + 1);
    const viewport = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    const out: VisualPlacement[] = [];
    for (const item of content.items as any[]) {
      if (typeof item.str !== 'string' || !match(item.str)) continue;
      const [a, b, c, d, e, f] = item.transform as number[];
      const fontSize = Math.hypot(c, d) || Math.hypot(a, b);
      const dirLen = Math.hypot(a, b) || 1;
      const dir: [number, number] = [a / dirLen, b / dirLen];
      const perpLen = Math.hypot(c, d) || 1;
      const perp: [number, number] = [c / perpLen, d / perpLen];
      const w = item.width as number;
      // Helvetica: cap height ~0.72em => optical middle ~0.36em above the baseline.
      const mid = fontSize * 0.36;
      const user = (along: number, up: number): [number, number] => [
        e + dir[0] * along + perp[0] * up,
        f + dir[1] * along + perp[1] * up,
      ];
      const toView = (p: [number, number]): [number, number] => viewport.convertToViewportPoint(p[0], p[1]);
      const centre = toView(user(w / 2, mid));
      const o = toView(user(0, 0));
      const o1 = toView(user(1, 0));
      const corners = [user(0, 0), user(w, 0), user(0, fontSize * 0.72), user(w, fontSize * 0.72)].map(toView);
      out.push({
        text: item.str,
        center: { x: centre[0], y: centre[1] },
        normCenter: { x: centre[0] / viewport.width, y: centre[1] / viewport.height },
        cssAngle: (Math.atan2(o1[1] - o[1], o1[0] - o[0]) * 180) / Math.PI,
        bounds: boundsOf(corners),
        viewport: { width: viewport.width, height: viewport.height },
        fontSize,
      });
    }
    return out;
  } finally {
    await doc.destroy();
  }
}

type Matrix = [number, number, number, number, number, number];
const mul = (m: Matrix, n: Matrix): Matrix => [
  // result = n applied first, then m  (PDF: new CTM = n x CTM, written row-vector style)
  n[0] * m[0] + n[1] * m[2],
  n[0] * m[1] + n[1] * m[3],
  n[2] * m[0] + n[3] * m[2],
  n[2] * m[1] + n[3] * m[3],
  n[4] * m[0] + n[5] * m[2] + m[4],
  n[4] * m[1] + n[5] * m[3] + m[5],
];

/** Where every painted image XObject ended up on the given page (0-based). */
export async function findImages(bytes: Uint8Array, pageIndex: number): Promise<VisualPlacement[]> {
  const lib = await pdfjsLib();
  const doc = await lib.getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
  try {
    const page = await doc.getPage(pageIndex + 1);
    const viewport = page.getViewport({ scale: 1 });
    const ops = await page.getOperatorList();
    const OPS = lib.OPS;
    let ctm: Matrix = [1, 0, 0, 1, 0, 0];
    const stack: Matrix[] = [];
    const out: VisualPlacement[] = [];
    for (let i = 0; i < ops.fnArray.length; i++) {
      const fn = ops.fnArray[i];
      const args = ops.argsArray[i];
      if (fn === OPS.save) stack.push(ctm);
      else if (fn === OPS.restore) ctm = stack.pop() ?? ctm;
      else if (fn === OPS.transform) ctm = mul(ctm, args as Matrix);
      else if (
        fn === OPS.paintImageXObject ||
        fn === OPS.paintJpegXObject ||
        fn === OPS.paintInlineImageXObject ||
        fn === OPS.paintImageXObjectRepeat
      ) {
        const m = ctm;
        const user = (u: number, v: number): [number, number] => [m[0] * u + m[2] * v + m[4], m[1] * u + m[3] * v + m[5]];
        const toView = (p: [number, number]): [number, number] => viewport.convertToViewportPoint(p[0], p[1]);
        const centre = toView(user(0.5, 0.5));
        const o = toView(user(0, 0));
        const o1 = toView(user(1, 0));
        const corners = [user(0, 0), user(1, 0), user(0, 1), user(1, 1)].map(toView);
        out.push({
          text: '<image>',
          center: { x: centre[0], y: centre[1] },
          normCenter: { x: centre[0] / viewport.width, y: centre[1] / viewport.height },
          cssAngle: (Math.atan2(o1[1] - o[1], o1[0] - o[0]) * 180) / Math.PI,
          bounds: boundsOf(corners),
          viewport: { width: viewport.width, height: viewport.height },
          fontSize: 0,
        });
      }
    }
    return out;
  } finally {
    await doc.destroy();
  }
}

/** Fill colour + opacity actually used for a text run, read from the raw content stream. */
export async function lastContentStream(bytes: Uint8Array, pageIndex: number): Promise<string> {
  const { PDFDocument, PDFArray, PDFRawStream, PDFRef, decodePDFRawStream } = await import('pdf-lib');
  const doc = await PDFDocument.load(bytes);
  const page = doc.getPage(pageIndex);
  const contents = page.node.Contents();
  const refs: any[] = [];
  if (contents instanceof PDFArray) {
    for (let i = 0; i < contents.size(); i++) refs.push(contents.get(i));
  } else if (contents) {
    refs.push(contents);
  }
  const last = refs[refs.length - 1];
  const stream = last instanceof PDFRef ? doc.context.lookup(last) : last;
  if (stream instanceof PDFRawStream) {
    return Buffer.from(decodePDFRawStream(stream).decode()).toString('latin1');
  }
  return '';
}

export function isInside(b: VisualPlacement['bounds'], vp: { width: number; height: number }, tol = 0.5): boolean {
  return b.left >= -tol && b.top >= -tol && b.right <= vp.width + tol && b.bottom <= vp.height + tol;
}
