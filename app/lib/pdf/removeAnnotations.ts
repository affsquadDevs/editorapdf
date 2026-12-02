import { PDFArray, PDFDict, PDFName, PDFRef, type PDFDocument } from 'pdf-lib';
import { loadPdfLib } from './pdfErrors';
import { pruneUnreachableObjects } from './pageOps';

/**
 * Groups the UI offers. 'all' = every markup / comment annotation (everything except hyperlinks
 * and form-field widgets, which have their own opt-in groups).
 */
export type AnnotationGroup =
  | 'highlights'
  | 'stickyNotes'
  | 'textComments'
  | 'drawings'
  | 'stamps'
  | 'ink'
  | 'links'
  | 'formFields'
  | 'all';

export interface RemoveAnnotationsOptions {
  /** Default ['all']. */
  groups?: AnnotationGroup[];
}

const GROUP_SUBTYPES: Record<Exclude<AnnotationGroup, 'all' | 'links' | 'formFields'>, readonly string[]> = {
  highlights: ['Highlight', 'Underline', 'StrikeOut', 'Squiggly'],
  stickyNotes: ['Text'],
  textComments: ['FreeText', 'Caret'],
  drawings: ['Square', 'Circle', 'Line', 'Polygon', 'PolyLine'],
  stamps: ['Stamp'],
  ink: ['Ink'],
};

function subtypeOf(dict: PDFDict): string {
  const st = dict.get(PDFName.of('Subtype'));
  return st instanceof PDFName ? st.decodeText() : '';
}

interface AnnotEntry {
  raw: PDFRef | PDFDict;
  dict: PDFDict;
}

/** Resolves a page's /Annots (direct array or indirect ref) into (raw entry, dict) pairs. */
export function readPageAnnots(doc: PDFDocument, page: { node: PDFDict }): AnnotEntry[] {
  const annots = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
  if (!annots) return [];
  const out: AnnotEntry[] = [];
  for (let i = 0; i < annots.size(); i++) {
    const raw = annots.get(i);
    const dict = raw instanceof PDFRef ? doc.context.lookup(raw) : raw;
    if (dict instanceof PDFDict) out.push({ raw: raw as PDFRef | PDFDict, dict });
  }
  return out;
}

/** Writes the kept entries back as a direct array, or drops /Annots when nothing is left. */
export function writePageAnnots(doc: PDFDocument, page: { node: PDFDict }, kept: Array<PDFRef | PDFDict>): void {
  if (kept.length === 0) page.node.delete(PDFName.of('Annots'));
  else page.node.set(PDFName.of('Annots'), doc.context.obj(kept));
}

/**
 * Remove annotations from a PDF. Removed annotation objects (and their popups, replies,
 * appearance streams, attached files) are deleted from the file, not just unlinked, so the
 * comment text is really gone. Hyperlinks and form fields are kept unless their group is listed.
 */
export async function removeAnnotations(file: File, options: RemoveAnnotationsOptions = {}): Promise<Uint8Array> {
  const groups = new Set<AnnotationGroup>(options.groups && options.groups.length > 0 ? options.groups : ['all']);
  const removeAllMarkup = groups.has('all');
  const removeLinks = groups.has('links');
  const removeWidgets = groups.has('formFields');
  const subtypes = new Set<string>();
  for (const g of Array.from(groups)) {
    if (g in GROUP_SUBTYPES) for (const st of GROUP_SUBTYPES[g as keyof typeof GROUP_SUBTYPES]) subtypes.add(st);
  }

  const shouldRemove = (st: string): boolean => {
    if (st === 'Link') return removeLinks;
    if (st === 'Widget') return removeWidgets;
    if (removeAllMarkup) return true;
    return subtypes.has(st);
  };

  const pdfDoc = await loadPdfLib(file, { updateMetadata: false });
  const ctx = pdfDoc.context;

  for (const page of pdfDoc.getPages()) {
    const entries = readPageAnnots(pdfDoc, page);
    if (entries.length === 0) continue;

    const removed = new Set<PDFDict>();
    const removedRefs = new Set<PDFRef>();
    const mark = (e: AnnotEntry) => {
      removed.add(e.dict);
      if (e.raw instanceof PDFRef) removedRefs.add(e.raw);
    };
    for (const e of entries) if (shouldRemove(subtypeOf(e.dict))) mark(e);

    // Popups and replies belong to their parent note: drop them together (iterate until stable).
    let changed = true;
    while (changed) {
      changed = false;
      for (const e of entries) {
        if (removed.has(e.dict)) continue;
        const st = subtypeOf(e.dict);
        const parent = st === 'Popup' ? e.dict.get(PDFName.of('Parent')) : e.dict.get(PDFName.of('IRT'));
        const parentDict = parent instanceof PDFRef ? ctx.lookup(parent) : parent;
        if ((parent instanceof PDFRef && removedRefs.has(parent)) || (parentDict instanceof PDFDict && removed.has(parentDict))) {
          mark(e);
          changed = true;
        }
      }
    }
    if (removed.size === 0) continue;

    writePageAnnots(pdfDoc, page, entries.filter((e) => !removed.has(e.dict)).map((e) => e.raw));
    // Delete the dictionaries explicitly: an orphaned reference from elsewhere (structure tree
    // OBJR entries, broken producers) must not keep the comment text alive.
    for (const ref of Array.from(removedRefs)) ctx.delete(ref);
  }

  if (removeWidgets) pdfDoc.catalog.delete(PDFName.of('AcroForm'));

  // Appearance streams, popups, file specs and anything else only the removed annotations
  // referenced disappear here; pdf-lib would otherwise still write them.
  pruneUnreachableObjects(pdfDoc);

  // Nothing here changes field values, and a removed /AcroForm must not be re-walked at save time.
  return pdfDoc.save({ updateFieldAppearances: false });
}

/**
 * Download PDF without annotations
 */
export function downloadNoAnnotationsPdf(pdfBytes: Uint8Array, filename: string): void {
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
