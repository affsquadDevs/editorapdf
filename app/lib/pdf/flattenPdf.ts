import {
  PDFArray,
  PDFDict,
  PDFDropdown,
  PDFName,
  PDFNumber,
  PDFOptionList,
  PDFRef,
  PDFStream,
  PDFTextField,
  concatTransformationMatrix,
  drawObject,
  popGraphicsState,
  pushGraphicsState,
  type PDFDocument,
  type PDFPage,
} from 'pdf-lib';
import { loadPdfLib } from './pdfErrors';
import { pruneUnreachableObjects } from './pageOps';
import { normalizeBox, type Matrix } from './pageGeometry';
import { embedFontForText } from './unicodeText';
import { readPageAnnots, writePageAnnots } from './removeAnnotations';

export interface FlattenOptions {
  /** Paint form-field values into the page and remove the fields (default true). */
  flattenForms?: boolean;
  /** Paint comment / markup appearances into the page and remove the annotations (default true). Links are kept. */
  flattenAnnotations?: boolean;
}

/** Annotation flag bits (PDF 32000 12.5.3). */
const FLAG_HIDDEN = 1 << 1;
const FLAG_NOVIEW = 1 << 5;

function subtypeOf(dict: PDFDict): string {
  const st = dict.get(PDFName.of('Subtype'));
  return st instanceof PDFName ? st.decodeText() : '';
}

function isInvisible(annot: PDFDict): boolean {
  const f = annot.lookup(PDFName.of('F'));
  const flags = f instanceof PDFNumber ? f.asNumber() : 0;
  return (flags & FLAG_HIDDEN) !== 0 || (flags & FLAG_NOVIEW) !== 0;
}

function numbersOf(arr: PDFArray | undefined, count: number): number[] | null {
  if (!arr || arr.size() < count) return null;
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    const n = arr.lookup(i);
    if (!(n instanceof PDFNumber)) return null;
    out.push(n.asNumber());
  }
  return out;
}

interface Appearance {
  ref: PDFRef;
  stream: PDFStream;
}

/**
 * The normal (/N) appearance stream of an annotation, honouring the /AS state for state
 * dictionaries (check boxes, radio buttons). Returns null when there is nothing to paint.
 */
function normalAppearance(doc: PDFDocument, annot: PDFDict): Appearance | null {
  const ctx = doc.context;
  const ap = annot.lookupMaybe(PDFName.of('AP'), PDFDict);
  if (!ap) return null;
  let n = ap.get(PDFName.of('N'));
  let resolved = n instanceof PDFRef ? ctx.lookup(n) : n;
  if (resolved instanceof PDFDict && !(resolved instanceof PDFStream)) {
    // State dictionary: pick the current /AS, else the only state, else /Off.
    const as = annot.get(PDFName.of('AS'));
    const states = resolved;
    let pick: unknown = as instanceof PDFName ? states.get(as) : undefined;
    if (pick === undefined) {
      const entries = states.entries();
      pick = entries.length === 1 ? entries[0][1] : states.get(PDFName.of('Off'));
    }
    n = pick as PDFRef | PDFStream | undefined;
    resolved = n instanceof PDFRef ? ctx.lookup(n) : n;
  }
  if (!(resolved instanceof PDFStream)) return null;
  const ref = n instanceof PDFRef ? n : ctx.register(resolved);
  return { ref, stream: resolved };
}

/**
 * Paints `appearance` where the viewer shows it (PDF 32000 12.5.5 algorithm 8.1): the form
 * XObject's BBox transformed by its Matrix is fitted to the annotation /Rect, and the XObject is
 * drawn under that mapping (the viewer applies the form's own Matrix when executing `Do`).
 */
function paintAppearance(page: PDFPage, annot: PDFDict, appearance: Appearance, fallbackResources?: PDFDict): boolean {
  const rectNums = numbersOf(annot.lookupMaybe(PDFName.of('Rect'), PDFArray), 4);
  const rect = rectNums ? normalizeBox([rectNums[0], rectNums[1], rectNums[2], rectNums[3]]) : null;
  if (!rect) return false;
  const { dict } = appearance.stream;
  const bbox = numbersOf(dict.lookupMaybe(PDFName.of('BBox'), PDFArray), 4);
  if (!bbox) return false;
  const m = (numbersOf(dict.lookupMaybe(PDFName.of('Matrix'), PDFArray), 6) ?? [1, 0, 0, 1, 0, 0]) as Matrix;

  // Bounding box of the four transformed BBox corners.
  const xs: number[] = [];
  const ys: number[] = [];
  for (const [x, y] of [
    [bbox[0], bbox[1]],
    [bbox[2], bbox[1]],
    [bbox[2], bbox[3]],
    [bbox[0], bbox[3]],
  ]) {
    xs.push(m[0] * x + m[2] * y + m[4]);
    ys.push(m[1] * x + m[3] * y + m[5]);
  }
  const tx = Math.min(...xs);
  const ty = Math.min(...ys);
  const tw = Math.max(...xs) - tx;
  const th = Math.max(...ys) - ty;
  const sx = tw > 1e-9 ? rect.width / tw : 1;
  const sy = th > 1e-9 ? rect.height / th : 1;
  const a: Matrix = [sx, 0, 0, sy, rect.x - tx * sx, rect.y - ty * sy];

  if (fallbackResources && !dict.has(PDFName.of('Resources'))) {
    // Legacy forms keep their fonts in /AcroForm /DR only; the stream needs them once the form is gone.
    dict.set(PDFName.of('Resources'), fallbackResources);
  }

  const key = page.node.newXObject('FlatAnnot', appearance.ref);
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(...a), drawObject(key), popGraphicsState());
  return true;
}

/** Every page's annotation dicts, indexed by dict identity (pdf-lib hands out one instance per object). */
function indexWidgets(doc: PDFDocument): Map<PDFDict, PDFPage> {
  const index = new Map<PDFDict, PDFPage>();
  for (const page of doc.getPages()) {
    for (const e of readPageAnnots(doc, page)) index.set(e.dict, page);
  }
  return index;
}

/** Text the appearance generator will have to draw, to pick a font that can encode it. */
function fieldTexts(fields: ReturnType<PDFDocument['getForm']>['getFields'] extends () => infer R ? R : never): string[] {
  const texts: string[] = [];
  for (const field of fields) {
    try {
      if (field instanceof PDFTextField) texts.push(field.getText() ?? '');
      else if (field instanceof PDFDropdown || field instanceof PDFOptionList) texts.push(...field.getSelected(), ...field.getOptions());
    } catch {
      /* unreadable value: the appearance update will fall back to the standard font */
    }
  }
  return texts;
}

async function flattenForm(doc: PDFDocument): Promise<void> {
  // getForm() would create an empty /AcroForm on documents without one.
  const acroFormDict = doc.catalog.lookupMaybe(PDFName.of('AcroForm'), PDFDict);
  if (!acroFormDict) return;

  let form: ReturnType<PDFDocument['getForm']>;
  let fields: ReturnType<ReturnType<PDFDocument['getForm']>['getFields']>;
  try {
    form = doc.getForm();
    fields = form.getFields();
  } catch {
    // A field tree pdf-lib cannot parse: leave the form alone rather than half-destroy it.
    return;
  }

  if (fields.length > 0) {
    // Values typed into fields without an appearance (or with NeedAppearances set) must be
    // painted first. Non-Latin values need a Unicode font; when none can be loaded the standard
    // font is tried, and a field that still cannot be drawn simply has no visible appearance.
    try {
      const { font } = await embedFontForText(doc, fieldTexts(fields));
      form.updateFieldAppearances(font);
    } catch {
      try {
        form.updateFieldAppearances();
      } catch {
        /* see above */
      }
    }
  }

  const widgetPages = indexWidgets(doc);
  const resources = acroFormDict.lookupMaybe(PDFName.of('DR'), PDFDict);
  const flattened = new Set<PDFDict>();

  for (const field of fields) {
    let widgets: Array<{ dict: PDFDict }> = [];
    try {
      widgets = field.acroField.getWidgets();
    } catch {
      widgets = [];
    }
    for (const widget of widgets) {
      const page = widgetPages.get(widget.dict);
      if (!page) continue; // widget on no page: nothing to paint, nothing to remove
      if (!isInvisible(widget.dict)) {
        const appearance = normalAppearance(doc, widget.dict);
        if (appearance) paintAppearance(page, widget.dict, appearance, resources);
      }
      flattened.add(widget.dict);
    }
  }

  // Widgets that are in no field tree (orphans) are still editable in some viewers: remove them too.
  for (const page of doc.getPages()) {
    const entries = readPageAnnots(doc, page);
    const kept = entries.filter((e) => !flattened.has(e.dict) && subtypeOf(e.dict) !== 'Widget');
    if (kept.length !== entries.length) writePageAnnots(doc, page, kept.map((e) => e.raw));
  }

  doc.catalog.delete(PDFName.of('AcroForm'));
}

function flattenAnnotationsOnPages(doc: PDFDocument): void {
  for (const page of doc.getPages()) {
    const entries = readPageAnnots(doc, page);
    if (entries.length === 0) continue;
    const kept: Array<PDFRef | PDFDict> = [];
    for (const e of entries) {
      const st = subtypeOf(e.dict);
      // Links stay clickable; widgets belong to the form option.
      if (st === 'Link' || st === 'Widget') {
        kept.push(e.raw);
        continue;
      }
      // Popups are the note windows of other annotations and hidden annotations are not shown.
      if (st !== 'Popup' && !isInvisible(e.dict)) {
        const appearance = normalAppearance(doc, e.dict);
        if (appearance) paintAppearance(page, e.dict, appearance);
      }
    }
    if (kept.length !== entries.length) writePageAnnots(doc, page, kept);
  }
}

/**
 * Flatten PDF: form-field values and annotation appearances become ordinary page content and the
 * interactive objects are removed. Hyperlinks are kept. Documents without a form or annotations
 * pass through unchanged (apart from being re-saved).
 */
export async function flattenPdf(file: File, options: FlattenOptions = {}): Promise<Uint8Array> {
  const { flattenForms = true, flattenAnnotations = true } = options;

  const pdfDoc = await loadPdfLib(file, { updateMetadata: false });

  if (flattenForms) await flattenForm(pdfDoc);
  if (flattenAnnotations) flattenAnnotationsOnPages(pdfDoc);

  // Drop /Annots entries that no longer resolve (dangling refs from other producers' edits).
  for (const page of pdfDoc.getPages()) {
    const annots = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    if (!annots) continue;
    const entries = readPageAnnots(pdfDoc, page);
    if (entries.length !== annots.size()) writePageAnnots(pdfDoc, page, entries.map((e) => e.raw));
  }

  // Removed fields, widgets and annotations (and their now-unreferenced popups) are deleted
  // from the file; painted appearance streams stay because the pages' XObjects reference them.
  pruneUnreachableObjects(pdfDoc);

  // Appearances were generated above; pdf-lib's save-time refresh would walk the cached form
  // whose /AcroForm no longer exists.
  return pdfDoc.save({ updateFieldAppearances: false });
}

/**
 * Download flattened PDF
 */
export function downloadFlattenedPdf(pdfBytes: Uint8Array, filename: string): void {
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
