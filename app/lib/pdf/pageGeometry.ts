/**
 * Page geometry: the one place that knows how a pdf-lib page is DISPLAYED by pdf.js.
 *
 * Every preview on the site renders a page with pdf.js (`page.getViewport({ scale, rotation })`)
 * and hands the libs positions in "view" coordinates: origin at the top-left of the page as the
 * user sees it, y growing downwards, measured either in PDF points of the displayed page or as
 * 0..1 fractions of the displayed width/height. pdf-lib, however, draws in raw user space:
 * origin bottom-left, y up, no /Rotate applied and no guarantee that the visible area starts at
 * (0, 0). The helpers below convert between the two, mirroring exactly how pdf.js builds its
 * viewport:
 *
 *   - visible box = CropBox intersected with MediaBox, falling back to the MediaBox when the
 *     intersection is empty (pdf.js `PDFPageProxy.view`); boxes with reversed corners are
 *     normalised, a missing/invalid MediaBox falls back to US Letter;
 *   - rotation = /Rotate normalised to 0/90/180/270; values that are not a multiple of 90 are
 *     treated as 0 (pdf.js does the same). Inherited values are resolved by pdf-lib already.
 *
 * Mapping (box = {x, y, width, height} in user space, (vx, vy) a view point, W/H = box size):
 *
 *   rotation   user x            user y            displayed size
 *   0          box.x + vx        box.y + H - vy    W x H
 *   90         box.x + vy        box.y + vx        H x W
 *   180        box.x + W - vx    box.y + vy        W x H
 *   270        box.x + W - vy    box.y + H - vx    H x W
 *
 * Orientation: an object that must look UPRIGHT on screen has to be drawn with
 * `rotate: degrees(rotation)` (pdf-lib angles are counter-clockwise in user space). An extra
 * on-screen rotation of `r` degrees clockwise (the CSS `rotate(r deg)` convention used by the
 * previews) becomes `degrees(rotation - r)`.
 *
 * pdf-lib pivots `drawImage` / `drawRectangle` / `drawText` on the (x, y) you pass, i.e. the
 * bottom-left corner of the (unrotated) object, or the left end of the first baseline for text.
 * The `place*` helpers compute that origin so the object ends up centred where the preview
 * showed it, for all four page rotations and any extra rotation about the object's centre.
 */
import { PDFPage, Rotation, RotationTypes, degrees, toDegrees } from 'pdf-lib';

export type PageRotation = 0 | 90 | 180 | 270;

/** Axis-aligned rectangle in PDF user space (bottom-left origin, y up). */
export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Rectangle in view space: `x`/`y` is the TOP-LEFT corner, y grows downwards. */
export interface ViewRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

/** `[x1, y1, x2, y2]` as used by annotation /Rect and the page boxes. */
export type PdfRect = [number, number, number, number];

/** `[a, b, c, d, e, f]`: x' = a*x + c*y + e, y' = b*x + d*y + f (PDF `cm` convention). */
export type Matrix = [number, number, number, number, number, number];

export interface PageView {
  /** Visible box in user space (CropBox ∩ MediaBox, else MediaBox). */
  box: Box;
  rotation: PageRotation;
  /** Size of the page AS DISPLAYED (box size, swapped for 90/270). */
  viewWidth: number;
  viewHeight: number;
}

const LETTER: Box = { x: 0, y: 0, width: 612, height: 792 };

/* ------------------------------------------------------------------------------------------ */
/* Page inspection                                                                             */
/* ------------------------------------------------------------------------------------------ */

/** /Rotate -> 0 | 90 | 180 | 270 exactly like pdf.js (non-multiples of 90 count as 0). */
export function normalizeRotation(angle: number): PageRotation {
  if (!Number.isFinite(angle) || angle % 90 !== 0) return 0;
  return ((((angle % 360) + 360) % 360) as PageRotation);
}

/** Normalises reversed corners; returns null when the rectangle has no area. */
export function normalizeBox(rect: Box | PdfRect | undefined | null): Box | null {
  if (!rect) return null;
  const [x1, y1, x2, y2] = Array.isArray(rect)
    ? rect
    : [rect.x, rect.y, rect.x + rect.width, rect.y + rect.height];
  if (![x1, y1, x2, y2].every(Number.isFinite)) return null;
  const x = Math.min(x1, x2);
  const y = Math.min(y1, y2);
  const width = Math.abs(x2 - x1);
  const height = Math.abs(y2 - y1);
  if (width <= 0 || height <= 0) return null;
  return { x, y, width, height };
}

export function boxToPdfRect(box: Box): PdfRect {
  return [box.x, box.y, box.x + box.width, box.y + box.height];
}

function intersectBoxes(a: Box, b: Box): Box | null {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.width, b.x + b.width);
  const y2 = Math.min(a.y + a.height, b.y + b.height);
  if (x2 - x1 <= 0 || y2 - y1 <= 0) return null;
  return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
}

/** The pdf.js "view": CropBox ∩ MediaBox, falling back to the MediaBox (then to Letter). */
export function getVisibleBox(page: PDFPage): Box {
  let media: Box | null = null;
  try {
    media = normalizeBox(page.getMediaBox());
  } catch {
    media = null;
  }
  if (!media) media = LETTER;
  let crop: Box | null = null;
  try {
    crop = normalizeBox(page.getCropBox());
  } catch {
    crop = null;
  }
  if (!crop) return media;
  return intersectBoxes(crop, media) ?? media;
}

export function getPageRotation(page: PDFPage): PageRotation {
  let rotation: Rotation;
  try {
    rotation = page.getRotation();
  } catch {
    return 0;
  }
  const angle = rotation.type === RotationTypes.Radians ? toDegrees(rotation) : rotation.angle;
  return normalizeRotation(angle);
}

/** Build a view from an explicit box and rotation (e.g. pdf.js `page.view` + `page.rotate`). */
export function makePageView(box: Box | PdfRect, rotation: number): PageView {
  const b = normalizeBox(box) ?? LETTER;
  const rot = normalizeRotation(rotation);
  const swap = rot === 90 || rot === 270;
  return {
    box: b,
    rotation: rot,
    viewWidth: swap ? b.height : b.width,
    viewHeight: swap ? b.width : b.height,
  };
}

/** How pdf.js displays this pdf-lib page: visible box, rotation and displayed size. */
export function getPageView(page: PDFPage): PageView {
  return makePageView(getVisibleBox(page), getPageRotation(page));
}

/* ------------------------------------------------------------------------------------------ */
/* Points                                                                                      */
/* ------------------------------------------------------------------------------------------ */

/** View point (top-left origin, y down, displayed points) -> user space. */
export function viewToPdfPoint(view: PageView, x: number, y: number): Point {
  const { box } = view;
  switch (view.rotation) {
    case 90:
      return { x: box.x + y, y: box.y + x };
    case 180:
      return { x: box.x + box.width - x, y: box.y + y };
    case 270:
      return { x: box.x + box.width - y, y: box.y + box.height - x };
    default:
      return { x: box.x + x, y: box.y + box.height - y };
  }
}

/** User-space point -> view point (top-left origin, y down, displayed points). */
export function pdfToViewPoint(view: PageView, x: number, y: number): Point {
  const { box } = view;
  switch (view.rotation) {
    case 90:
      return { x: y - box.y, y: x - box.x };
    case 180:
      return { x: box.x + box.width - x, y: y - box.y };
    case 270:
      return { x: box.y + box.height - y, y: box.x + box.width - x };
    default:
      return { x: x - box.x, y: box.y + box.height - y };
  }
}

/** 0..1 fractions of the displayed width/height (from the top-left) -> view points. */
export function normalizedToView(view: PageView, nx: number, ny: number): Point {
  return { x: nx * view.viewWidth, y: ny * view.viewHeight };
}

export function viewToNormalized(view: PageView, x: number, y: number): Point {
  return { x: x / view.viewWidth, y: y / view.viewHeight };
}

export function normalizedToPdfPoint(view: PageView, nx: number, ny: number): Point {
  const p = normalizedToView(view, nx, ny);
  return viewToPdfPoint(view, p.x, p.y);
}

export function pdfToNormalizedPoint(view: PageView, x: number, y: number): Point {
  const p = pdfToViewPoint(view, x, y);
  return viewToNormalized(view, p.x, p.y);
}

/** Rect given as fractions of the displayed page (top-left corner + size) -> view rect. */
export function normalizedRectToView(view: PageView, rect: ViewRect): ViewRect {
  return {
    x: rect.x * view.viewWidth,
    y: rect.y * view.viewHeight,
    width: rect.width * view.viewWidth,
    height: rect.height * view.viewHeight,
  };
}

export function viewRectToNormalized(view: PageView, rect: ViewRect): ViewRect {
  return {
    x: rect.x / view.viewWidth,
    y: rect.y / view.viewHeight,
    width: rect.width / view.viewWidth,
    height: rect.height / view.viewHeight,
  };
}

/* ------------------------------------------------------------------------------------------ */
/* Axis-aligned rectangles (annotation /Rect, CropBox, hit-testing)                            */
/* ------------------------------------------------------------------------------------------ */

/**
 * Turns a rect with a negative width/height (a selection dragged up or to the left) into the
 * equivalent top-left + positive size. Every helper that takes a ViewRect applies this, so a
 * drag rectangle can be passed as recorded; pdf-lib would otherwise mirror the object.
 */
export function normalizeViewRect(rect: ViewRect): ViewRect {
  const width = Math.abs(rect.width);
  const height = Math.abs(rect.height);
  return {
    x: rect.width < 0 ? rect.x + rect.width : rect.x,
    y: rect.height < 0 ? rect.y + rect.height : rect.y,
    width,
    height,
  };
}

/** Extra on-screen rotations come from text inputs; NaN would make pdf-lib's `degrees()` throw. */
function finiteDeg(rotateDeg: number | undefined): number {
  return rotateDeg !== undefined && Number.isFinite(rotateDeg) ? rotateDeg : 0;
}

/** View rect -> axis-aligned user-space `[x1, y1, x2, y2]` (for /Rect, setCropBox, ...). */
export function viewRectToPdfRect(view: PageView, rect: ViewRect): PdfRect {
  const a = viewToPdfPoint(view, rect.x, rect.y);
  const b = viewToPdfPoint(view, rect.x + rect.width, rect.y + rect.height);
  return [Math.min(a.x, b.x), Math.min(a.y, b.y), Math.max(a.x, b.x), Math.max(a.y, b.y)];
}

/** User-space rectangle (`[x1,y1,x2,y2]` or a Box) -> view rect (top-left corner + size). */
export function pdfRectToViewRect(view: PageView, rect: PdfRect | Box): ViewRect {
  const [x1, y1, x2, y2] = Array.isArray(rect) ? rect : boxToPdfRect(rect);
  const a = pdfToViewPoint(view, x1, y1);
  const b = pdfToViewPoint(view, x2, y2);
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, width: Math.abs(b.x - a.x), height: Math.abs(b.y - a.y) };
}

/**
 * Keeps a view rect fully on the displayed page (optionally with a margin); a rect larger than
 * the page is centred. Use the same call in the preview so preview == output.
 */
export function clampRectToView(view: PageView, rawRect: ViewRect, margin = 0): ViewRect {
  const rect = normalizeViewRect(rawRect);
  const clampAxis = (pos: number, size: number, total: number): number => {
    if (size + 2 * margin > total) return (total - size) / 2;
    return Math.min(Math.max(pos, margin), total - margin - size);
  };
  return {
    x: clampAxis(rect.x, rect.width, view.viewWidth),
    y: clampAxis(rect.y, rect.height, view.viewHeight),
    width: rect.width,
    height: rect.height,
  };
}

/** Bounding-box size of a `width x height` rect rotated by `rotateDeg` (any direction). */
export function rotatedExtent(width: number, height: number, rotateDeg: number): { width: number; height: number } {
  const t = (finiteDeg(rotateDeg) * Math.PI) / 180;
  const c = Math.abs(Math.cos(t));
  const s = Math.abs(Math.sin(t));
  return { width: width * c + height * s, height: width * s + height * c };
}

/* ------------------------------------------------------------------------------------------ */
/* Placement for page.drawImage / drawRectangle / drawText                                     */
/* ------------------------------------------------------------------------------------------ */

export interface RectPlacement {
  /** Bottom-left origin of the (unrotated) object in user space - pass straight to pdf-lib. */
  x: number;
  y: number;
  /** Size as displayed (NOT swapped for 90/270: pdf-lib rotates the w x h object for you). */
  width: number;
  height: number;
  /** pdf-lib `rotate` option. */
  rotate: Rotation;
  /** The same angle as a number (degrees, counter-clockwise in user space). */
  angle: number;
  /** Centre of the object in user space. */
  center: Point;
}

function unitVectors(angleDeg: number): { right: Point; up: Point } {
  const t = (angleDeg * Math.PI) / 180;
  const c = Math.cos(t);
  const s = Math.sin(t);
  return { right: { x: c, y: s }, up: { x: -s, y: c } };
}

/** Rotates a view point clockwise (as CSS does on screen) about a pivot, in view space. */
function rotateViewPoint(p: Point, pivot: Point, rotateDeg: number): Point {
  if (!rotateDeg) return p;
  const t = (rotateDeg * Math.PI) / 180;
  const c = Math.cos(t);
  const s = Math.sin(t);
  const dx = p.x - pivot.x;
  const dy = p.y - pivot.y;
  // y grows downwards in view space, so this matrix turns clockwise on screen
  return { x: pivot.x + c * dx - s * dy, y: pivot.y + s * dx + c * dy };
}

/**
 * Where to `drawImage` / `drawRectangle` so the object fills `rect` (view space) and appears
 * upright on screen. `rotateDeg` adds an on-screen clockwise rotation about the rect's CENTRE
 * (the CSS `transform: rotate(r deg)` of the previews).
 *
 * ```ts
 * const p = placeRectInView(view, { x, y, width, height }, cssRotation);
 * page.drawImage(img, { x: p.x, y: p.y, width: p.width, height: p.height, rotate: p.rotate });
 * ```
 * pdf-lib rotates about the bottom-left corner it is given, so `x`/`y` here is that corner
 * already moved to keep the centre fixed - do not add your own offsets.
 */
export function placeRectInView(view: PageView, rawRect: ViewRect, rotateDeg = 0): RectPlacement {
  const rect = normalizeViewRect(rawRect);
  const angle = view.rotation - finiteDeg(rotateDeg);
  const center = viewToPdfPoint(view, rect.x + rect.width / 2, rect.y + rect.height / 2);
  const { right, up } = unitVectors(angle);
  const hw = rect.width / 2;
  const hh = rect.height / 2;
  return {
    x: center.x - right.x * hw - up.x * hh,
    y: center.y - right.y * hw - up.y * hh,
    width: rect.width,
    height: rect.height,
    rotate: degrees(angle),
    angle,
    center,
  };
}

/** Same as placeRectInView for a rect given as fractions of the displayed page. */
export function placeNormalizedRectInView(view: PageView, rect: ViewRect, rotateDeg = 0): RectPlacement {
  return placeRectInView(view, normalizedRectToView(view, rect), rotateDeg);
}

export interface TextPlacement {
  /** Left end of the first baseline in user space - pass straight to `drawText`. */
  x: number;
  y: number;
  rotate: Rotation;
  angle: number;
}

export interface TextInViewOptions {
  /** View x of the left end of the baseline. */
  x: number;
  /** View y (from the top) of the baseline. */
  baseline: number;
  /** On-screen clockwise rotation in degrees (CSS convention). */
  rotateDeg?: number;
  /** View point the rotation turns about; defaults to the baseline origin itself. */
  pivot?: Point;
}

/**
 * Where to `drawText` so the text runs left-to-right, upright on screen, with its first
 * baseline starting at view point (`x`, `baseline`). With `rotateDeg` the text is turned
 * clockwise on screen about `pivot` (default: its own origin). Multi-line `drawText`
 * (`maxWidth` / `lineHeight`) keeps working: pdf-lib advances lines along the rotated axis.
 *
 * Top-anchored text: the baseline sits roughly `0.75 * size` below the top of the glyph box for
 * Helvetica-like fonts (`baseline = top + font.heightAtSize(size, { descender: false })` when a
 * font is at hand).
 */
export function placeTextInView(view: PageView, opts: TextInViewOptions): TextPlacement {
  const rotateDeg = finiteDeg(opts.rotateDeg);
  const origin = rotateViewPoint({ x: opts.x, y: opts.baseline }, opts.pivot ?? { x: opts.x, y: opts.baseline }, rotateDeg);
  const p = viewToPdfPoint(view, origin.x, origin.y);
  const angle = view.rotation - rotateDeg;
  return { x: p.x, y: p.y, rotate: degrees(angle), angle };
}

export interface CenteredTextOptions {
  /** View point the text's visual box is centred on. */
  cx: number;
  cy: number;
  /** Width of the string at `size` (font.widthOfTextAtSize). */
  textWidth: number;
  size: number;
  /** On-screen clockwise rotation about the centre (CSS convention). */
  rotateDeg?: number;
  /**
   * Distance (view points) from the visual centre down to the baseline. The middle of Latin
   * text sits ~0.35em above the baseline, which is what the previews' line-height:1 boxes show.
   */
  baselineOffset?: number;
}

/**
 * Where to `drawText` a single line so its visual box is centred on (`cx`, `cy`) in view space
 * and rotated about that centre - watermark, stamp, page numbers, Bates.
 */
export function placeCenteredTextInView(view: PageView, opts: CenteredTextOptions): TextPlacement {
  const baselineOffset = opts.baselineOffset ?? 0.35 * opts.size;
  return placeTextInView(view, {
    x: opts.cx - opts.textWidth / 2,
    baseline: opts.cy + baselineOffset,
    rotateDeg: opts.rotateDeg,
    pivot: { x: opts.cx, y: opts.cy },
  });
}

/* ------------------------------------------------------------------------------------------ */
/* Transformation matrices (for consumers that push a `cm` operator)                           */
/* ------------------------------------------------------------------------------------------ */

/** `m1` then `m2` (row-vector convention: the result of `cm m1` followed by `cm m2`). */
export function multiplyMatrices(m1: Matrix, m2: Matrix): Matrix {
  const [a1, b1, c1, d1, e1, f1] = m1;
  const [a2, b2, c2, d2, e2, f2] = m2;
  return [
    a1 * a2 + b1 * c2,
    a1 * b2 + b1 * d2,
    c1 * a2 + d1 * c2,
    c1 * b2 + d1 * d2,
    e1 * a2 + f1 * c2 + e2,
    e1 * b2 + f1 * d2 + f2,
  ];
}

export function applyMatrix(m: Matrix, p: Point): Point {
  return { x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] };
}

/**
 * Matrix taking view coordinates (top-left origin, y down) to user space - the inverse of the
 * pdf.js `viewport.transform` at scale 1. Note it contains a flip (determinant -1): paths and
 * axis-aligned rectangles drawn after `cm` with it land where the preview shows them, but
 * glyphs and images would be mirrored - for those use `viewRectLocalMatrix` on top (see there).
 */
export function viewToPdfMatrix(view: PageView): Matrix {
  const { box } = view;
  const x2 = box.x + box.width;
  const y2 = box.y + box.height;
  switch (view.rotation) {
    case 90:
      return [0, 1, 1, 0, box.x, box.y];
    case 180:
      return [-1, 0, 0, 1, x2, box.y];
    case 270:
      return [0, -1, -1, 0, x2, y2];
    default:
      return [1, 0, 0, -1, box.x, y2];
  }
}

/** User space -> view: identical to pdf.js `page.getViewport({ scale: 1 }).transform`. */
export function pdfToViewMatrix(view: PageView): Matrix {
  const { box } = view;
  const x2 = box.x + box.width;
  const y2 = box.y + box.height;
  switch (view.rotation) {
    case 90:
      return [0, 1, 1, 0, -box.y, -box.x];
    case 180:
      return [-1, 0, 0, 1, x2, -box.y];
    case 270:
      return [0, -1, -1, 0, y2, x2];
    default:
      return [1, 0, 0, -1, -box.x, y2];
  }
}

/**
 * Matrix from an object's LOCAL frame (origin at its bottom-left, y UP, `width x height`)
 * into VIEW space, so that after `cm viewToPdfMatrix(view)` + `cm viewRectLocalMatrix(rect, r)`
 * drawing at (0, 0, width, height) shows the object upright inside `rect`, turned `r` degrees
 * clockwise about the rect centre. Lets a consumer push the view matrix once per page and then
 * place any number of images/texts without touching the page rotation again.
 */
export function viewRectLocalMatrix(rawRect: ViewRect, rotateDeg = 0): Matrix {
  const rect = normalizeViewRect(rawRect);
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;
  // local (y up, bottom-left origin) -> view-space offsets from the centre (y down)
  const unflip: Matrix = [1, 0, 0, -1, -rect.width / 2, rect.height / 2];
  const t = (finiteDeg(rotateDeg) * Math.PI) / 180;
  const c = Math.cos(t);
  const s = Math.sin(t);
  // clockwise on screen (view y grows downwards), then move to the centre
  const rotateAndMove: Matrix = [c, s, -s, c, cx, cy];
  return multiplyMatrices(unflip, rotateAndMove);
}

/**
 * The single `cm` that maps an object's local frame (bottom-left origin, y up) straight to
 * user space so it fills `rect` upright on screen (optionally rotated clockwise about its
 * centre). Recipe:
 * ```ts
 * page.pushOperators(pushGraphicsState(), concatTransformationMatrix(...viewObjectMatrix(view, rect, r)));
 * page.drawImage(img, { x: 0, y: 0, width: rect.width, height: rect.height });
 * page.drawText('hi', { x: 0, y: 4, size: 12, font });   // baseline 4pt above the rect bottom
 * page.pushOperators(popGraphicsState());
 * ```
 * Line widths and font sizes stay in points (the matrix has no scale).
 */
export function viewObjectMatrix(view: PageView, rect: ViewRect, rotateDeg = 0): Matrix {
  return multiplyMatrices(viewRectLocalMatrix(rect, rotateDeg), viewToPdfMatrix(view));
}
