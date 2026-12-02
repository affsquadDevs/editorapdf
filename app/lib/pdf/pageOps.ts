/**
 * Page-level operations on pdf-lib documents that keep every document-level structure intact
 * (outlines, AcroForm, named destinations, Info/XMP metadata, attachments, optional content, ...)
 * and leave NO trace of removed pages in the saved bytes.
 *
 * Why this exists: the "PDFDocument.create() + copyPages()" idiom follows every reference reachable
 * from a copied page (link destinations, annotation /P back-references, sibling widgets through
 * /Parent -> /Kids). Pages the user deleted therefore survive in the output as recoverable orphan
 * objects, internal links point at those orphans (dead links), shared fonts/images get copied once
 * per copyPages() call (file size multiplies), and everything hanging off the catalog is lost.
 *
 * This module edits the loaded document IN PLACE:
 *   rearrangePages()          - keep / reorder / duplicate / insert blank pages, rebuild a flat page
 *                               tree, cut every dangling reference to removed pages
 *   pruneUnreachableObjects() - mark-and-sweep from the trailer so removed pages, their content and
 *                               their private resources are physically gone from the saved bytes
 *   extractPagesToNewDocument() / applyPagePlan() - load + rearrange + prune (+ save) conveniences
 *   mergeDocuments()          - cross-document merge with link / form / outline / layer repair
 *
 * Everything here is pdf-lib only (no pdf.js, no DOM) and works in the browser and in Node.
 */
import {
  PDFArray,
  PDFBool,
  PDFContext,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNull,
  PDFNumber,
  PDFObject,
  PDFObjectCopier,
  PDFPage,
  PDFPageLeaf,
  PDFPageTree,
  PDFRef,
  PDFStream,
  PDFString,
} from 'pdf-lib';
import type { LoadOptions, SaveOptions } from 'pdf-lib';

// ---------------------------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------------------------

export interface BlankPageSpec {
  width: number;
  height: number;
  /** /Rotate of the blank page (0, 90, 180, 270). */
  rotate?: number;
}

/**
 * One output page. `source` is the 0-based index of a page of the loaded document; an index that
 * appears more than once duplicates the page (2nd+ occurrences become independent page objects).
 */
export type PagePlanItem = { source: number } | { blank: BlankPageSpec };

export interface RearrangeReport {
  /** Refs of the output pages, in order. */
  pages: PDFRef[];
  /** Number of source pages that are not part of the output any more. */
  removed: number;
  /** Number of extra page copies that were created. */
  duplicated: number;
  /** Number of blank pages that were created. */
  blanks: number;
  /**
   * Dangling references to removed pages that the generic safety net had to cut after the targeted
   * clean-up (links, outlines, named destinations, forms, threads). Usually 0.
   */
  scrubbed: number;
}

export interface PageOpsLoadOptions {
  /** Passed to PDFDocument.load (defaults to `{ updateMetadata: false }` so Producer/ModDate survive). */
  load?: LoadOptions;
}

export interface ApplyPlanOptions extends PageOpsLoadOptions {
  save?: SaveOptions;
}

export interface MergeOptions extends PageOpsLoadOptions {
  /** Rename an incoming top-level field whose name already exists (suffix `_2`, `_3`, ...). Default true. */
  renameCollidingFields?: boolean;
  /** Append each source's top-level outline items to the merged outline. Default true. */
  mergeOutlines?: boolean;
  /** Carry the embedded files (attachments) of every source into the merged document. Default true. */
  mergeAttachments?: boolean;
}

// ---------------------------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------------------------

const N = (name: string) => PDFName.of(name);
const INHERITABLE = ['Resources', 'MediaBox', 'CropBox', 'Rotate'] as const;

function dictOf(ctx: PDFContext, obj: PDFObject | undefined): PDFDict | undefined {
  const v = obj instanceof PDFRef ? ctx.lookup(obj) : obj;
  return v instanceof PDFDict ? v : undefined;
}

function arrayOf(ctx: PDFContext, obj: PDFObject | undefined): PDFArray | undefined {
  const v = obj instanceof PDFRef ? ctx.lookup(obj) : obj;
  return v instanceof PDFArray ? v : undefined;
}

function textOf(obj: PDFObject | undefined): string | undefined {
  if (obj instanceof PDFName) return obj.decodeText();
  if (obj instanceof PDFString || obj instanceof PDFHexString) return obj.decodeText();
  return undefined;
}

function getOrCreateArray(ctx: PDFContext, dict: PDFDict, key: string): PDFArray {
  const existing = arrayOf(ctx, dict.get(N(key)));
  if (existing) return existing;
  const created = ctx.obj([]) as PDFArray;
  dict.set(N(key), created);
  return created;
}

function getOrCreateDict(ctx: PDFContext, dict: PDFDict, key: string): PDFDict {
  const existing = dictOf(ctx, dict.get(N(key)));
  if (existing) return existing;
  const created = ctx.obj({}) as PDFDict;
  dict.set(N(key), created);
  return created;
}

function inheritedFieldAttribute(ctx: PDFContext, dict: PDFDict, key: string): PDFObject | undefined {
  let node: PDFDict | undefined = dict;
  const seen = new Set<PDFDict>();
  while (node && !seen.has(node)) {
    seen.add(node);
    const v = node.get(N(key));
    if (v !== undefined) return v;
    node = dictOf(ctx, node.get(N('Parent')));
  }
  return undefined;
}

function partialName(dict: PDFDict): string | undefined {
  return textOf(dict.get(N('T')));
}

/** Give `dict` a /T that no sibling in `container` uses (suffix _2, _3, ... on collision). */
function renameUnique(ctx: PDFContext, dict: PDFDict, container: PDFArray): void {
  const taken = new Set<string>();
  for (const entry of container.asArray()) {
    const sibling = dictOf(ctx, entry);
    const name = sibling && partialName(sibling);
    if (name !== undefined) taken.add(name);
  }
  const base = partialName(dict) ?? 'field';
  let candidate = base;
  for (let n = 2; taken.has(candidate); n++) candidate = `${base}_${n}`;
  if (candidate !== base || !dict.has(N('T'))) dict.set(N('T'), PDFHexString.fromText(candidate));
}

function linkSiblings(ctx: PDFContext, container: PDFDict, items: PDFRef[]): void {
  if (items.length === 0) {
    container.delete(N('First'));
    container.delete(N('Last'));
    return;
  }
  container.set(N('First'), items[0]);
  container.set(N('Last'), items[items.length - 1]);
  items.forEach((ref, i) => {
    const item = ctx.lookup(ref, PDFDict);
    if (i > 0) item.set(N('Prev'), items[i - 1]);
    else item.delete(N('Prev'));
    if (i < items.length - 1) item.set(N('Next'), items[i + 1]);
    else item.delete(N('Next'));
  });
}

/** Refs of the items of one outline sibling chain starting at `first` (cycle-safe). */
function siblingChain(ctx: PDFContext, first: PDFObject | undefined): PDFRef[] {
  const out: PDFRef[] = [];
  const seen = new Set<PDFRef>();
  let cur = first instanceof PDFRef ? first : undefined;
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const item = dictOf(ctx, cur);
    if (!item) break;
    out.push(cur);
    const next = item.get(N('Next'));
    cur = next instanceof PDFRef ? next : undefined;
  }
  return out;
}

function forEachOutlineItem(doc: PDFDocument, visit: (item: PDFDict, ref: PDFRef) => void): void {
  const ctx = doc.context;
  const root = dictOf(ctx, doc.catalog.get(N('Outlines')));
  if (!root) return;
  const seen = new Set<PDFRef>();
  const walk = (first: PDFObject | undefined) => {
    for (const ref of siblingChain(ctx, first)) {
      if (seen.has(ref)) continue;
      seen.add(ref);
      const item = ctx.lookup(ref, PDFDict);
      visit(item, ref);
      walk(item.get(N('First')));
    }
  };
  walk(root.get(N('First')));
}

/** Visit every (decoded key, value) pair of a name tree, in tree order. */
function walkNameTree(
  ctx: PDFContext,
  node: PDFDict,
  visit: (key: string, value: PDFObject) => void,
  seen: Set<PDFDict> = new Set(),
): void {
  if (seen.has(node)) return;
  seen.add(node);
  const kids = arrayOf(ctx, node.get(N('Kids')));
  if (kids) {
    for (const kid of kids.asArray()) {
      const kidDict = dictOf(ctx, kid);
      if (kidDict) walkNameTree(ctx, kidDict, visit, seen);
    }
  }
  const names = arrayOf(ctx, node.get(N('Names')));
  if (names) {
    for (let i = 0; i + 1 < names.size(); i += 2) {
      const key = textOf(names.get(i));
      if (key !== undefined) visit(key, names.get(i + 1));
    }
  }
}

/** Explicit destination array a destination value resolves to (handles /D wrappers). */
function destinationArray(ctx: PDFContext, value: PDFObject | undefined): PDFArray | undefined {
  const v = value instanceof PDFRef ? ctx.lookup(value) : value;
  if (v instanceof PDFArray) return v;
  if (v instanceof PDFDict) return arrayOf(ctx, v.get(N('D')));
  return undefined;
}

/** Look a named destination up in the catalog /Dests dict and the /Names /Dests tree. */
function lookupNamedDestination(doc: PDFDocument, name: string): PDFArray | undefined {
  const ctx = doc.context;
  const dests = dictOf(ctx, doc.catalog.get(N('Dests')));
  if (dests) {
    for (const [key, value] of dests.entries()) {
      if (key.decodeText() === name) return destinationArray(ctx, value);
    }
  }
  const names = dictOf(ctx, doc.catalog.get(N('Names')));
  const tree = names && dictOf(ctx, names.get(N('Dests')));
  if (tree) {
    let found: PDFObject | undefined;
    walkNameTree(ctx, tree, (key, value) => {
      if (found === undefined && key === name) found = value;
    });
    return destinationArray(ctx, found);
  }
  return undefined;
}

function pageTreeRoot(doc: PDFDocument): { rootRef: PDFRef; root: PDFDict } {
  const catalog = doc.catalog;
  const root = catalog.Pages();
  const existing = catalog.get(N('Pages'));
  if (existing instanceof PDFRef) return { rootRef: existing, root };
  // A direct /Pages dict is invalid but seen in the wild; leaves need a ref to point /Parent at.
  const rootRef = doc.context.register(root);
  catalog.set(N('Pages'), rootRef);
  return { rootRef, root };
}

/**
 * pdf-lib caches the page list and the page count on the document; both must be dropped after the
 * page tree was rebuilt by hand. (Private fields, stable in pdf-lib 1.17.x.)
 */
function invalidatePageCache(doc: PDFDocument): void {
  const d = doc as unknown as { pageCache: { invalidate(): void }; pageCount?: number };
  d.pageCache.invalidate();
  d.pageCount = undefined;
}

/**
 * Copy the attributes a leaf inherits from intermediate /Pages nodes onto the leaf itself so the
 * leaf can be moved anywhere in the tree (or into a flat tree) without changing how it renders.
 */
function materialiseInherited(ctx: PDFContext, leaf: PDFPageLeaf): void {
  for (const key of INHERITABLE) {
    const name = N(key);
    if (leaf.has(name)) continue;
    const v = leaf.getInheritableAttribute(name);
    if (v === undefined) continue;
    // Direct dicts/arrays held by the parent node are cloned so leaves never share a mutable value.
    leaf.set(name, v instanceof PDFDict || v instanceof PDFArray ? v.clone(ctx) : v);
  }
}

/**
 * Materialise inherited attributes on every existing leaf and strip them from the /Pages nodes, so
 * that pages appended afterwards cannot pick up e.g. a root-level /Rotate or /CropBox of this document.
 */
function flattenInheritance(doc: PDFDocument): void {
  const ctx = doc.context;
  for (const page of doc.getPages()) materialiseInherited(ctx, page.node);
  const strip = (node: PDFDict) => {
    for (const key of INHERITABLE) node.delete(N(key));
  };
  const root = doc.catalog.Pages();
  root.traverse((node) => {
    if (node instanceof PDFPageTree) strip(node);
  });
  strip(root);
}

// ---------------------------------------------------------------------------------------------
// Page cloning (duplicates)
// ---------------------------------------------------------------------------------------------

/**
 * Clones form-field widgets for a duplicated page.
 *
 * Policy: a widget on a duplicated page becomes a NEW field with a unique name (suffix _2, _3, ...)
 * so the copy can be filled independently of the original:
 *   - merged field+widget dicts are cloned as a sibling field in the same container (AcroForm /Fields
 *     or the parent group's /Kids);
 *   - a plain widget whose /Parent is a terminal field gets a clone of that field (one clone per
 *     duplicated page per field) holding only the widgets that live on the duplicated page;
 *   - signature fields and widgets of documents without an /AcroForm are dropped from the copy.
 * Appearance streams are shared by reference, so the copy costs a few dictionaries only.
 */
class WidgetCloner {
  private readonly ctx: PDFContext;
  private readonly clonedFields = new Map<PDFRef, Map<PDFRef, PDFRef>>();

  constructor(private readonly doc: PDFDocument) {
    this.ctx = doc.context;
  }

  clone(widget: PDFDict, widgetRef: PDFRef, newRef: PDFRef, pageRef: PDFRef): PDFRef | undefined {
    const ctx = this.ctx;
    const acro = dictOf(ctx, this.doc.catalog.get(N('AcroForm')));
    if (!acro) return undefined;
    if (inheritedFieldAttribute(ctx, widget, 'FT') === N('Sig')) return undefined;

    const parentRef = widget.get(N('Parent'));
    const parent = parentRef instanceof PDFRef ? dictOf(ctx, parentRef) : undefined;

    if (!parent || widget.has(N('T'))) {
      // Merged field + widget: clone it as a sibling of the original.
      if (!widget.has(N('T')) && !widget.has(N('FT'))) return undefined;
      const container = parent ? getOrCreateArray(ctx, parent, 'Kids') : getOrCreateArray(ctx, acro, 'Fields');
      const copy = widget.clone(ctx);
      copy.set(N('P'), pageRef);
      if (!parent) copy.delete(N('Parent'));
      renameUnique(ctx, copy, container);
      ctx.assign(newRef, copy);
      container.push(newRef);
      return newRef;
    }

    // Plain widget under a terminal field: one cloned field per (duplicated page, field).
    const perPage = this.clonedFields.get(pageRef) ?? new Map<PDFRef, PDFRef>();
    this.clonedFields.set(pageRef, perPage);
    // Radio / check-box groups keep one export value per widget in /Opt, aligned with /Kids.
    const parentKids = arrayOf(ctx, parent.get(N('Kids')));
    const parentOpt = arrayOf(ctx, parent.get(N('Opt')));
    const optAligned = !!parentKids && !!parentOpt && parentOpt.size() === parentKids.size();
    let fieldCloneRef = perPage.get(parentRef as PDFRef);
    if (!fieldCloneRef) {
      const grand = dictOf(ctx, parent.get(N('Parent')));
      const container = grand ? getOrCreateArray(ctx, grand, 'Kids') : getOrCreateArray(ctx, acro, 'Fields');
      const fieldClone = parent.clone(ctx);
      fieldClone.set(N('Kids'), ctx.obj([]));
      if (optAligned) fieldClone.set(N('Opt'), ctx.obj([]));
      if (!grand) fieldClone.delete(N('Parent'));
      renameUnique(ctx, fieldClone, container);
      fieldCloneRef = ctx.register(fieldClone);
      container.push(fieldCloneRef);
      perPage.set(parentRef as PDFRef, fieldCloneRef);
    }
    const fieldClone = ctx.lookup(fieldCloneRef, PDFDict);
    const copy = widget.clone(ctx);
    copy.set(N('P'), pageRef);
    copy.set(N('Parent'), fieldCloneRef);
    ctx.assign(newRef, copy);
    getOrCreateArray(ctx, fieldClone, 'Kids').push(newRef);
    if (optAligned) {
      const idx = (parentKids as PDFArray).indexOf(widgetRef);
      if (idx !== undefined) getOrCreateArray(ctx, fieldClone, 'Opt').push((parentOpt as PDFArray).get(idx));
    }
    return newRef;
  }
}

/**
 * Independent copy of a page: fresh page dict, deep-copied annotations (with /P on the copy, popup
 * and reply links rewired to the copied annotations), content streams / resources / fonts / images
 * shared by reference so the file does not grow.
 */
function clonePageLeaf(doc: PDFDocument, src: PDFPageLeaf, cloner: WidgetCloner): PDFRef {
  const ctx = doc.context;
  const newRef = ctx.nextRef();
  const copy = src.clone();
  for (const [key, value] of copy.entries()) {
    if (value instanceof PDFDict || value instanceof PDFArray) copy.set(key, value.clone(ctx));
  }
  copy.delete(N('Parent'));
  copy.delete(N('Annots'));
  // Beads and structure-tree keys describe the original page only.
  copy.delete(N('B'));
  copy.delete(N('StructParents'));

  const srcAnnots = src.Annots();
  if (srcAnnots) {
    const entries = srcAnnots.asArray();
    const refMap = new Map<PDFRef, PDFRef>();
    for (const entry of entries) {
      if (entry instanceof PDFRef && dictOf(ctx, entry)) refMap.set(entry, ctx.nextRef());
    }
    const out: PDFObject[] = [];
    for (const entry of entries) {
      const annot = dictOf(ctx, entry);
      if (!annot) continue;
      const target = entry instanceof PDFRef ? refMap.get(entry) : undefined;
      if (annot.get(N('Subtype')) === N('Widget')) {
        if (!target) continue;
        const cloned = cloner.clone(annot, entry as PDFRef, target, newRef);
        if (cloned) out.push(cloned);
        continue;
      }
      const annotCopy = annot.clone(ctx);
      annotCopy.set(N('P'), newRef);
      for (const key of ['Popup', 'Parent', 'IRT']) {
        const v = annotCopy.get(N(key));
        if (v instanceof PDFRef && refMap.has(v)) annotCopy.set(N(key), refMap.get(v) as PDFRef);
      }
      if (target) {
        ctx.assign(target, annotCopy);
        out.push(target);
      } else {
        out.push(annotCopy);
      }
    }
    if (out.length > 0) copy.set(N('Annots'), ctx.obj(out));
  }

  ctx.assign(newRef, copy);
  return newRef;
}

function createBlankLeaf(ctx: PDFContext, parentRef: PDFRef, spec: BlankPageSpec): PDFRef {
  const leaf = PDFPageLeaf.withContextAndParent(ctx, parentRef);
  leaf.set(N('MediaBox'), ctx.obj([0, 0, spec.width, spec.height]));
  if (spec.rotate) leaf.set(N('Rotate'), PDFNumber.of(spec.rotate));
  return ctx.register(leaf);
}

// ---------------------------------------------------------------------------------------------
// Dangling-reference clean-up after pages were removed
// ---------------------------------------------------------------------------------------------

interface DeadChecks {
  dest: (value: PDFObject | undefined) => boolean;
  action: (value: PDFObject | undefined) => boolean;
}

function makeDeadChecks(ctx: PDFContext, removed: Set<PDFRef>, removedNames: Set<string>): DeadChecks {
  const dest = (value: PDFObject | undefined, depth = 0): boolean => {
    if (value === undefined || depth > 4) return false;
    const v = value instanceof PDFRef ? ctx.lookup(value) : value;
    if (v instanceof PDFArray) {
      const target = v.get(0);
      return target instanceof PDFRef && removed.has(target);
    }
    if (v instanceof PDFDict) return dest(v.get(N('D')), depth + 1);
    const name = textOf(v);
    return name !== undefined && removedNames.has(name);
  };
  const action = (value: PDFObject | undefined): boolean => {
    const a = dictOf(ctx, value);
    if (!a || a.get(N('S')) !== N('GoTo')) return false;
    return dest(a.get(N('D')));
  };
  return { dest: (v) => dest(v), action };
}

/** Remove named destinations that point at removed pages; returns the names that were removed. */
function pruneNamedDestinations(doc: PDFDocument, removed: Set<PDFRef>): Set<string> {
  const ctx = doc.context;
  const catalog = doc.catalog;
  const removedNames = new Set<string>();
  const { dest: isDead } = makeDeadChecks(ctx, removed, new Set());

  const dests = dictOf(ctx, catalog.get(N('Dests')));
  if (dests) {
    for (const [key, value] of dests.entries()) {
      if (isDead(value)) {
        dests.delete(key);
        removedNames.add(key.decodeText());
      }
    }
  }

  const names = dictOf(ctx, catalog.get(N('Names')));
  const tree = names && dictOf(ctx, names.get(N('Dests')));
  if (names && tree) {
    const pruneNode = (node: PDFDict, seen: Set<PDFDict>): boolean => {
      // returns true when the node has nothing left
      if (seen.has(node)) return true;
      seen.add(node);
      const kids = arrayOf(ctx, node.get(N('Kids')));
      if (kids) {
        for (let i = kids.size() - 1; i >= 0; i--) {
          const kid = dictOf(ctx, kids.get(i));
          if (!kid || pruneNode(kid, seen)) kids.remove(i);
        }
        if (kids.size() === 0) return true;
        const lo = arrayOf(ctx, dictOf(ctx, kids.get(0))?.get(N('Limits')))?.get(0);
        const hi = arrayOf(ctx, dictOf(ctx, kids.get(kids.size() - 1))?.get(N('Limits')))?.get(1);
        if (lo && hi) node.set(N('Limits'), ctx.obj([lo, hi]));
        return false;
      }
      const pairs = arrayOf(ctx, node.get(N('Names')));
      if (!pairs) return true;
      for (let i = pairs.size() - 2; i >= 0; i -= 2) {
        if (!isDead(pairs.get(i + 1))) continue;
        const key = textOf(pairs.get(i));
        if (key !== undefined) removedNames.add(key);
        pairs.remove(i + 1);
        pairs.remove(i);
      }
      if (pairs.size() < 2) return true;
      if (node.has(N('Limits'))) node.set(N('Limits'), ctx.obj([pairs.get(0), pairs.get(pairs.size() - 2)]));
      return false;
    };
    if (pruneNode(tree, new Set())) names.delete(N('Dests'));
  }
  return removedNames;
}

/**
 * Drop outline items whose destination page was removed. An item that still has surviving children
 * is kept as a heading without a destination (children are not re-parented upwards). Fixes
 * /First /Last /Next /Prev /Parent /Count; drops the whole /Outlines when nothing survives.
 */
function pruneOutlines(doc: PDFDocument, dead: DeadChecks, dropStructureRefs: boolean): void {
  const ctx = doc.context;
  const catalog = doc.catalog;
  let rootRef = catalog.get(N('Outlines'));
  const root = dictOf(ctx, rootRef);
  if (!root) return;
  if (!(rootRef instanceof PDFRef)) {
    rootRef = ctx.register(root);
    catalog.set(N('Outlines'), rootRef);
  }

  const visited = new Set<PDFRef>();
  const visibleDescendants = new Map<PDFRef, number>();
  const isOpen = new Map<PDFRef, boolean>();

  const pruneChain = (first: PDFObject | undefined, parentRef: PDFRef): PDFRef[] => {
    const survivors: PDFRef[] = [];
    for (const ref of siblingChain(ctx, first)) {
      if (visited.has(ref)) continue;
      visited.add(ref);
      const item = ctx.lookup(ref, PDFDict);
      if (dropStructureRefs) item.delete(N('SE'));
      const count = item.get(N('Count'));
      const open = count instanceof PDFNumber ? count.asNumber() > 0 : false;
      const kids = pruneChain(item.get(N('First')), ref);
      let cut = false;
      if (dead.dest(item.get(N('Dest')))) {
        item.delete(N('Dest'));
        cut = true;
      }
      if (dead.action(item.get(N('A')))) {
        item.delete(N('A'));
        cut = true;
      }
      if (cut && kids.length === 0) continue;
      linkSiblings(ctx, item, kids);
      let total = kids.length;
      for (const kid of kids) if (isOpen.get(kid)) total += visibleDescendants.get(kid) ?? 0;
      visibleDescendants.set(ref, total);
      isOpen.set(ref, open);
      if (kids.length > 0) item.set(N('Count'), PDFNumber.of(open ? total : -total));
      else item.delete(N('Count'));
      item.set(N('Parent'), parentRef);
      survivors.push(ref);
    }
    return survivors;
  };

  const top = pruneChain(root.get(N('First')), rootRef as PDFRef);
  if (top.length === 0) {
    catalog.delete(N('Outlines'));
    return;
  }
  linkSiblings(ctx, root, top);
  let total = top.length;
  for (const ref of top) if (isOpen.get(ref)) total += visibleDescendants.get(ref) ?? 0;
  root.set(N('Count'), PDFNumber.of(total));
}

/**
 * Remove widgets that lived on removed pages from the field tree: a node survives only if it is a
 * widget on a kept page, a widget-less (data-only) field, or still has surviving /Kids. Fields that
 * lose every widget disappear together with their /V.
 */
function pruneAcroForm(doc: PDFDocument, keptWidgets: Set<PDFRef>): void {
  const ctx = doc.context;
  const acro = dictOf(ctx, doc.catalog.get(N('AcroForm')));
  const fields = acro && arrayOf(ctx, acro.get(N('Fields')));
  if (!acro || !fields) return;

  const alive = new Set<PDFRef>();
  const visiting = new Set<PDFRef>();
  const looksLikeWidget = (d: PDFDict) => d.get(N('Subtype')) === N('Widget') || d.has(N('Rect'));
  const kidSurvives = (kid: PDFObject): boolean => {
    if (kid instanceof PDFRef) return survives(kid);
    return kid instanceof PDFDict && !looksLikeWidget(kid);
  };
  const survives = (ref: PDFRef): boolean => {
    if (alive.has(ref)) return true;
    if (visiting.has(ref)) return false;
    visiting.add(ref);
    const dict = dictOf(ctx, ref);
    if (!dict) return false;
    const kids = arrayOf(ctx, dict.get(N('Kids')));
    let ok: boolean;
    if (kids) {
      const before = kids.size();
      // Radio / check-box groups keep one export value per widget in /Opt, aligned with /Kids.
      const opt = arrayOf(ctx, dict.get(N('Opt')));
      const optAligned = !!opt && opt.size() === before;
      for (let i = kids.size() - 1; i >= 0; i--) {
        if (kidSurvives(kids.get(i))) continue;
        kids.remove(i);
        if (optAligned) (opt as PDFArray).remove(i);
      }
      // pdf-lib writes data-only fields as `/Kids []`: an empty array that lost nothing is not dead.
      ok = kids.size() > 0 || (before === 0 && !looksLikeWidget(dict));
    } else if (looksLikeWidget(dict)) {
      ok = keptWidgets.has(ref);
    } else {
      ok = true;
    }
    if (ok) alive.add(ref);
    return ok;
  };

  for (let i = fields.size() - 1; i >= 0; i--) if (!kidSurvives(fields.get(i))) fields.remove(i);
  const co = arrayOf(ctx, acro.get(N('CO')));
  if (co) {
    for (let i = co.size() - 1; i >= 0; i--) {
      const ref = co.get(i);
      if (ref instanceof PDFRef && !alive.has(ref)) co.remove(i);
    }
  }
}

/** Article threads: drop beads on removed pages, re-close each ring, drop empty threads. */
function pruneThreads(doc: PDFDocument, removed: Set<PDFRef>, keptLeaves: PDFRef[]): void {
  const ctx = doc.context;
  const catalog = doc.catalog;
  const threads = arrayOf(ctx, catalog.get(N('Threads')));
  if (!threads) return;
  const aliveBeads = new Set<PDFRef>();
  for (let i = threads.size() - 1; i >= 0; i--) {
    const thread = dictOf(ctx, threads.get(i));
    if (!thread) {
      threads.remove(i);
      continue;
    }
    const ring: PDFRef[] = [];
    const seen = new Set<PDFRef>();
    let cur = thread.get(N('F'));
    while (cur instanceof PDFRef && !seen.has(cur)) {
      seen.add(cur);
      const bead = dictOf(ctx, cur);
      if (!bead) break;
      ring.push(cur);
      cur = bead.get(N('N'));
    }
    const kept = ring.filter((ref) => {
      const page = ctx.lookup(ref, PDFDict).get(N('P'));
      return !(page instanceof PDFRef && removed.has(page));
    });
    if (kept.length === 0) {
      threads.remove(i);
      continue;
    }
    kept.forEach((ref, j) => {
      const bead = ctx.lookup(ref, PDFDict);
      bead.set(N('N'), kept[(j + 1) % kept.length]);
      bead.set(N('V'), kept[(j - 1 + kept.length) % kept.length]);
      aliveBeads.add(ref);
    });
    thread.set(N('F'), kept[0]);
  }
  if (threads.size() === 0) catalog.delete(N('Threads'));
  for (const leafRef of keptLeaves) {
    const beads = arrayOf(ctx, ctx.lookup(leafRef, PDFDict).get(N('B')));
    if (!beads) continue;
    for (let i = beads.size() - 1; i >= 0; i--) {
      const ref = beads.get(i);
      if (!(ref instanceof PDFRef) || !aliveBeads.has(ref)) beads.remove(i);
    }
  }
}

/** Trailer roots plus the two content streams pdf-lib caches on the context (q / Q wrappers). */
function traversalRoots(ctx: PDFContext): PDFObject[] {
  const hidden = ctx as unknown as {
    pushGraphicsStateContentStreamRef?: PDFRef;
    popGraphicsStateContentStreamRef?: PDFRef;
  };
  const roots = [
    ctx.trailerInfo.Root,
    ctx.trailerInfo.Info,
    ctx.trailerInfo.Encrypt,
    ctx.trailerInfo.ID,
    hidden.pushGraphicsStateContentStreamRef,
    hidden.popGraphicsStateContentStreamRef,
  ];
  return roots.filter((r): r is PDFObject => r !== undefined);
}

/**
 * Safety net: walk everything reachable from the trailer and cut any reference to a removed page
 * that the targeted clean-up did not know about (dict entries are deleted, array slots nulled).
 */
function scrubRemovedPageRefs(doc: PDFDocument, removed: Set<PDFRef>): number {
  const ctx = doc.context;
  let scrubbed = 0;
  const seen = new Set<PDFRef>();
  const stack: PDFObject[] = traversalRoots(ctx);
  while (stack.length > 0) {
    const obj = stack.pop() as PDFObject;
    if (obj instanceof PDFRef) {
      if (removed.has(obj) || seen.has(obj)) continue;
      seen.add(obj);
      const value = ctx.lookup(obj);
      if (value) stack.push(value);
    } else if (obj instanceof PDFDict) {
      for (const [key, value] of obj.entries()) {
        if (value instanceof PDFRef && removed.has(value)) {
          obj.delete(key);
          scrubbed++;
        } else {
          stack.push(value);
        }
      }
    } else if (obj instanceof PDFArray) {
      for (let i = 0; i < obj.size(); i++) {
        const value = obj.get(i);
        if (value instanceof PDFRef && removed.has(value)) {
          obj.set(i, PDFNull);
          scrubbed++;
        } else {
          stack.push(value);
        }
      }
    } else if (obj instanceof PDFStream) {
      stack.push(obj.dict);
    }
  }
  return scrubbed;
}

function removeDanglingReferences(doc: PDFDocument, removed: Set<PDFRef>, keptLeaves: PDFRef[]): number {
  const ctx = doc.context;
  const catalog = doc.catalog;
  const removedNames = pruneNamedDestinations(doc, removed);
  const dead = makeDeadChecks(ctx, removed, removedNames);

  const keptWidgets = new Set<PDFRef>();
  for (const leafRef of keptLeaves) {
    const leaf = ctx.lookup(leafRef, PDFDict);
    leaf.delete(N('StructParents'));
    const annots = arrayOf(ctx, leaf.get(N('Annots')));
    if (!annots) continue;
    for (let i = annots.size() - 1; i >= 0; i--) {
      const entry = annots.get(i);
      const annot = dictOf(ctx, entry);
      if (!annot) continue;
      const page = annot.get(N('P'));
      if (page instanceof PDFRef && removed.has(page)) annot.set(N('P'), leafRef);
      let cut = false;
      if (dead.dest(annot.get(N('Dest')))) {
        annot.delete(N('Dest'));
        cut = true;
      }
      if (dead.action(annot.get(N('A')))) {
        annot.delete(N('A'));
        cut = true;
      }
      const subtype = annot.get(N('Subtype'));
      if (cut && subtype === N('Link') && !annot.has(N('Dest')) && !annot.has(N('A'))) {
        annots.remove(i);
        continue;
      }
      if (subtype === N('Widget') && entry instanceof PDFRef) keptWidgets.add(entry);
    }
  }

  // The structure tree references every page; rebuilding it is out of scope, so it is dropped
  // (together with the outline items' /SE pointers into it).
  catalog.delete(N('StructTreeRoot'));
  catalog.delete(N('MarkInfo'));
  pruneOutlines(doc, dead, true);

  const openAction = catalog.get(N('OpenAction'));
  if (dead.dest(openAction) || dead.action(openAction)) catalog.delete(N('OpenAction'));

  pruneAcroForm(doc, keptWidgets);
  pruneThreads(doc, removed, keptLeaves);
  return scrubRemovedPageRefs(doc, removed);
}

// ---------------------------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------------------------

/**
 * Rearrange the pages of a loaded document IN PLACE according to `plan` (see PagePlanItem).
 * Pages not mentioned in the plan are removed and every reference to them is cut; the page tree is
 * rebuilt flat with inherited attributes materialised on the leaves. Call pruneUnreachableObjects()
 * before save() so the removed pages physically disappear from the output.
 *
 * Side effects worth knowing: /PageLabels is dropped unless the plan is the identity; when pages are
 * removed the structure tree (/StructTreeRoot, /MarkInfo) is dropped as well.
 */
export function rearrangePages(doc: PDFDocument, plan: PagePlanItem[]): RearrangeReport {
  if (plan.length === 0) throw new Error('A PDF must keep at least one page');
  const ctx = doc.context;
  const srcPages = doc.getPages();
  const srcRefs = srcPages.map((p) => p.ref);

  plan.forEach((item, i) => {
    if ('source' in item) {
      if (!Number.isInteger(item.source) || item.source < 0 || item.source >= srcRefs.length) {
        throw new Error(`Page plan item ${i}: page index ${item.source} is out of range (0-${srcRefs.length - 1})`);
      }
    } else if (!(item.blank.width > 0) || !(item.blank.height > 0)) {
      throw new Error(`Page plan item ${i}: a blank page needs a positive width and height`);
    }
  });

  const { rootRef, root } = pageTreeRoot(doc);
  const used = new Set<number>();
  for (const item of plan) {
    if ('source' in item && !used.has(item.source)) {
      used.add(item.source);
      materialiseInherited(ctx, srcPages[item.source].node);
    }
  }

  const cloner = new WidgetCloner(doc);
  const outRefs: PDFRef[] = [];
  // Tracked by ref, not by index: a broken input whose /Kids lists one page object several times
  // (what the old duplicate tool produced) must come out with one independent object per slot.
  const seen = new Set<PDFRef>();
  let duplicated = 0;
  let blanks = 0;
  for (const item of plan) {
    if ('blank' in item) {
      outRefs.push(createBlankLeaf(ctx, rootRef, item.blank));
      blanks++;
    } else if (!seen.has(srcRefs[item.source])) {
      seen.add(srcRefs[item.source]);
      outRefs.push(srcRefs[item.source]);
    } else {
      outRefs.push(clonePageLeaf(doc, srcPages[item.source].node, cloner));
      duplicated++;
    }
  }

  root.set(N('Kids'), ctx.obj(outRefs));
  root.set(N('Count'), PDFNumber.of(outRefs.length));
  for (const key of INHERITABLE) root.delete(N(key));
  for (const ref of outRefs) ctx.lookup(ref, PDFDict).set(N('Parent'), rootRef);
  invalidatePageCache(doc);

  const removed = new Set(srcRefs.filter((ref) => !seen.has(ref)));
  const identity = plan.length === srcRefs.length && plan.every((item, i) => 'source' in item && item.source === i);
  if (!identity) doc.catalog.delete(N('PageLabels'));
  const scrubbed = removed.size > 0 ? removeDanglingReferences(doc, removed, outRefs) : 0;

  return { pages: outRefs, removed: removed.size, duplicated, blanks, scrubbed };
}

/**
 * Mark-and-sweep garbage collection over the document's object table: everything that is not
 * reachable from the trailer (catalog, Info, Encrypt, ID) is deleted from the context, so it is
 * not written by save(). Safe to call repeatedly and before/after other edits; objects pdf-lib
 * registers lazily at save() time (embedded fonts/images, field appearances) are not affected
 * because they are either not in the table yet or referenced from a page / the AcroForm.
 * Returns the number of objects removed.
 */
export function pruneUnreachableObjects(doc: PDFDocument): number {
  const ctx = doc.context;
  const reachable = new Set<PDFRef>();
  const stack: PDFObject[] = traversalRoots(ctx);
  while (stack.length > 0) {
    const obj = stack.pop() as PDFObject;
    if (obj instanceof PDFRef) {
      if (reachable.has(obj)) continue;
      reachable.add(obj);
      const value = ctx.lookup(obj);
      if (value) stack.push(value);
    } else if (obj instanceof PDFDict) {
      for (const [, value] of obj.entries()) stack.push(value);
    } else if (obj instanceof PDFArray) {
      for (const value of obj.asArray()) stack.push(value);
    } else if (obj instanceof PDFStream) {
      stack.push(obj.dict);
    }
  }
  let deleted = 0;
  for (const [ref] of ctx.enumerateIndirectObjects()) {
    if (!reachable.has(ref)) {
      ctx.delete(ref);
      deleted++;
    }
  }
  return deleted;
}

/** Load a document for page operations (metadata untouched unless the caller asks otherwise). */
async function loadForPageOps(bytes: Uint8Array | ArrayBuffer, opts?: PageOpsLoadOptions): Promise<PDFDocument> {
  return PDFDocument.load(bytes, { updateMetadata: false, ...opts?.load });
}

/**
 * Load `srcBytes`, keep only `indices` (in that order; repeats duplicate), prune. Links between kept
 * pages keep working, forms / outlines / metadata survive, removed pages are gone for good.
 * Each call loads the bytes afresh, so one source can produce many independent parts.
 */
export async function extractPagesToNewDocument(
  srcBytes: Uint8Array | ArrayBuffer,
  indices: number[],
  opts?: PageOpsLoadOptions,
): Promise<PDFDocument> {
  const doc = await loadForPageOps(srcBytes, opts);
  rearrangePages(doc, planKeep(indices));
  pruneUnreachableObjects(doc);
  return doc;
}

/** load + rearrangePages + pruneUnreachableObjects + save in one call. */
export async function applyPagePlan(
  srcBytes: Uint8Array | ArrayBuffer,
  plan: PagePlanItem[],
  opts?: ApplyPlanOptions,
): Promise<Uint8Array> {
  const doc = await loadForPageOps(srcBytes, opts);
  rearrangePages(doc, plan);
  pruneUnreachableObjects(doc);
  return doc.save(opts?.save);
}

// ---------------------------------------------------------------------------------------------
// Plan builders (so tool libs do not have to think about indices)
// ---------------------------------------------------------------------------------------------

export function planKeep(indices: number[]): PagePlanItem[] {
  return indices.map((source) => ({ source }));
}

export function planIdentity(pageCount: number): PagePlanItem[] {
  return planKeep(Array.from({ length: pageCount }, (_, i) => i));
}

export function planDelete(pageCount: number, deleteIndices: Iterable<number>): PagePlanItem[] {
  const drop = new Set(deleteIndices);
  return planIdentity(pageCount).filter((item) => 'source' in item && !drop.has(item.source));
}

export function planReverse(pageCount: number): PagePlanItem[] {
  return planIdentity(pageCount).reverse();
}

/** Every page in order; each index in `duplicateIndices` is followed by `copies` extra copies. */
export function planDuplicate(pageCount: number, duplicateIndices: Iterable<number>, copies = 1): PagePlanItem[] {
  const dup = new Set(duplicateIndices);
  const plan: PagePlanItem[] = [];
  for (let i = 0; i < pageCount; i++) {
    plan.push({ source: i });
    if (dup.has(i)) for (let c = 0; c < copies; c++) plan.push({ source: i });
  }
  return plan;
}

/** Every page in order with `count` blank pages inserted before output position `at` (0..pageCount). */
export function planInsertBlank(pageCount: number, at: number, count: number, blank: BlankPageSpec): PagePlanItem[] {
  const plan = planIdentity(pageCount);
  const blanks: PagePlanItem[] = Array.from({ length: count }, () => ({ blank: { ...blank } }));
  plan.splice(Math.max(0, Math.min(at, pageCount)), 0, ...blanks);
  return plan;
}

/** Blank-page spec matching a page's visible size (CropBox) and orientation (/Rotate). */
export function blankPageLike(page: PDFPage): BlankPageSpec {
  const box = page.getCropBox();
  return { width: box.width, height: box.height, rotate: page.getRotation().angle || undefined };
}

// ---------------------------------------------------------------------------------------------
// Merge
// ---------------------------------------------------------------------------------------------

/** Replace named destinations in links / outline items / OpenAction by explicit arrays. */
function resolveNamedDestinationsInPlace(doc: PDFDocument): void {
  const ctx = doc.context;
  const cache = new Map<string, PDFArray | undefined>();
  const resolve = (name: string): PDFArray | undefined => {
    if (!cache.has(name)) cache.set(name, lookupNamedDestination(doc, name));
    return cache.get(name);
  };
  const fixAction = (action: PDFDict) => {
    if (action.get(N('S')) !== N('GoTo')) return;
    const name = textOf(action.get(N('D')));
    const arr = name !== undefined ? resolve(name) : undefined;
    if (arr) action.set(N('D'), arr);
  };
  const fixHolder = (holder: PDFDict) => {
    const name = textOf(holder.get(N('Dest')));
    const arr = name !== undefined ? resolve(name) : undefined;
    if (arr) holder.set(N('Dest'), arr);
    const action = dictOf(ctx, holder.get(N('A')));
    if (action) fixAction(action);
  };
  for (const page of doc.getPages()) {
    const annots = page.node.Annots();
    if (!annots) continue;
    for (const entry of annots.asArray()) {
      const annot = dictOf(ctx, entry);
      if (annot) fixHolder(annot);
    }
  }
  forEachOutlineItem(doc, (item) => fixHolder(item));
  const openAction = doc.catalog.get(N('OpenAction'));
  const openName = textOf(openAction);
  if (openName !== undefined) {
    const arr = resolve(openName);
    if (arr) doc.catalog.set(N('OpenAction'), arr);
  } else {
    const action = dictOf(ctx, openAction);
    if (action) fixAction(action);
  }
}

/**
 * pdf-lib's copier with its (private, but stable in 1.17.x) traversal map exposed: pre-seeding the
 * map with `srcPageRef -> dstPageRef` is what makes every reference to a source page land on the
 * copied page in the page tree instead of on a fresh orphan copy.
 */
interface Copier {
  copy(object: PDFObject): PDFObject;
  traversedObjects: Map<PDFObject, PDFObject>;
}

function copierFor(src: PDFDocument, dst: PDFDocument): Copier {
  return PDFObjectCopier.for(src.context, dst.context) as unknown as Copier;
}

function mergeAcroForm(dst: PDFDocument, src: PDFDocument, copier: Copier, rename: boolean): void {
  const srcAcro = dictOf(src.context, src.catalog.get(N('AcroForm')));
  const srcFields = srcAcro && arrayOf(src.context, srcAcro.get(N('Fields')));
  if (!srcAcro || !srcFields || srcFields.size() === 0) return;
  const ctx = dst.context;
  const dstAcro = dst.catalog.getOrCreateAcroForm().dict;
  const dstFields = getOrCreateArray(ctx, dstAcro, 'Fields');

  for (const entry of srcFields.asArray()) {
    const copied = copier.copy(entry);
    const dict = dictOf(ctx, copied);
    if (!dict) continue;
    if (rename) renameUnique(ctx, dict, dstFields);
    dstFields.push(copied);
  }

  const srcDR = srcAcro.get(N('DR'));
  if (srcDR !== undefined) {
    const copiedDR = dictOf(ctx, copier.copy(srcDR));
    const dstDR = dictOf(ctx, dstAcro.get(N('DR')));
    if (copiedDR && !dstDR) {
      dstAcro.set(N('DR'), copiedDR);
    } else if (copiedDR && dstDR) {
      for (const [category, value] of copiedDR.entries()) {
        const srcSub = dictOf(ctx, value);
        if (!srcSub) {
          if (!dstDR.has(category)) dstDR.set(category, value);
          continue;
        }
        const dstSub = getOrCreateDict(ctx, dstDR, category.decodeText());
        for (const [key, res] of srcSub.entries()) if (!dstSub.has(key)) dstSub.set(key, res);
      }
    }
  }
  if (!dstAcro.has(N('DA')) && srcAcro.has(N('DA'))) dstAcro.set(N('DA'), copier.copy(srcAcro.get(N('DA')) as PDFObject));
  if (!dstAcro.has(N('Q')) && srcAcro.has(N('Q'))) dstAcro.set(N('Q'), copier.copy(srcAcro.get(N('Q')) as PDFObject));
  if (srcAcro.get(N('NeedAppearances')) === PDFBool.True) dstAcro.set(N('NeedAppearances'), PDFBool.True);
  const srcCO = arrayOf(src.context, srcAcro.get(N('CO')));
  if (srcCO) {
    const dstCO = getOrCreateArray(ctx, dstAcro, 'CO');
    for (const entry of srcCO.asArray()) dstCO.push(copier.copy(entry));
  }
  // An XFA packet describes one document's form only; after a merge the AcroForm is the truth.
  dstAcro.delete(N('XFA'));
}

function mergeOutlines(dst: PDFDocument, src: PDFDocument, copier: Copier): void {
  const srcRoot = dictOf(src.context, src.catalog.get(N('Outlines')));
  const srcTop = srcRoot ? siblingChain(src.context, srcRoot.get(N('First'))) : [];
  if (srcTop.length === 0) return;
  const ctx = dst.context;

  // /SE would drag the whole structure tree of the source along; it has no meaning in the target.
  forEachOutlineItem(src, (item) => item.delete(N('SE')));
  const copiedTop = srcTop.map((ref) => copier.copy(ref) as PDFRef);

  let rootRef = dst.catalog.get(N('Outlines'));
  let root = dictOf(ctx, rootRef);
  if (!root) {
    root = ctx.obj({ Type: 'Outlines' }) as PDFDict;
    rootRef = ctx.register(root);
    dst.catalog.set(N('Outlines'), rootRef);
  } else if (!(rootRef instanceof PDFRef)) {
    rootRef = ctx.register(root);
    dst.catalog.set(N('Outlines'), rootRef);
  }
  const combined = [...siblingChain(ctx, root.get(N('First'))), ...copiedTop];
  for (const ref of copiedTop) ctx.lookup(ref, PDFDict).set(N('Parent'), rootRef as PDFRef);
  linkSiblings(ctx, root, combined);
  let total = 0;
  for (const ref of combined) {
    const count = ctx.lookup(ref, PDFDict).get(N('Count'));
    total += 1 + (count instanceof PDFNumber && count.asNumber() > 0 ? count.asNumber() : 0);
  }
  root.set(N('Count'), PDFNumber.of(total));
}

function mergeOptionalContent(dst: PDFDocument, src: PDFDocument, copier: Copier): void {
  const srcOC = src.catalog.get(N('OCProperties'));
  if (!dictOf(src.context, srcOC)) return;
  const ctx = dst.context;
  const copied = copier.copy(srcOC as PDFObject);
  const copiedDict = dictOf(ctx, copied) as PDFDict;
  const dstOC = dictOf(ctx, dst.catalog.get(N('OCProperties')));
  if (!dstOC) {
    dst.catalog.set(N('OCProperties'), copied);
    return;
  }
  const appendArray = (into: PDFDict, from: PDFDict, key: string) => {
    const source = arrayOf(ctx, from.get(N(key)));
    if (!source) return;
    const target = getOrCreateArray(ctx, into, key);
    for (const entry of source.asArray()) target.push(entry);
  };
  appendArray(dstOC, copiedDict, 'OCGs');
  const srcD = dictOf(ctx, copiedDict.get(N('D')));
  if (srcD) {
    const dstD = getOrCreateDict(ctx, dstOC, 'D');
    for (const key of ['ON', 'OFF', 'Order', 'RBGroups', 'Locked']) appendArray(dstD, srcD, key);
  }
}

function mergeEmbeddedFiles(dst: PDFDocument, src: PDFDocument, copier: Copier): void {
  const srcNames = dictOf(src.context, src.catalog.get(N('Names')));
  const srcTree = srcNames && dictOf(src.context, srcNames.get(N('EmbeddedFiles')));
  if (!srcTree) return;
  const ctx = dst.context;
  const entries: Array<[string, PDFObject]> = [];
  const dstNames = getOrCreateDict(ctx, dst.catalog, 'Names');
  const dstTree = dictOf(ctx, dstNames.get(N('EmbeddedFiles')));
  if (dstTree) walkNameTree(ctx, dstTree, (key, value) => entries.push([key, value]));
  const taken = new Set(entries.map(([key]) => key));
  walkNameTree(src.context, srcTree, (key, value) => {
    let unique = key;
    for (let n = 2; taken.has(unique); n++) unique = `${key}_${n}`;
    taken.add(unique);
    entries.push([unique, copier.copy(value)]);
  });
  entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const names = ctx.obj([]) as PDFArray;
  for (const [key, value] of entries) {
    names.push(PDFHexString.fromText(key));
    names.push(value);
  }
  dstNames.set(N('EmbeddedFiles'), ctx.obj({ Names: names }));
}

function mergeThreads(dst: PDFDocument, src: PDFDocument, copier: Copier): void {
  const srcThreads = arrayOf(src.context, src.catalog.get(N('Threads')));
  if (!srcThreads || srcThreads.size() === 0) return;
  const dstThreads = getOrCreateArray(dst.context, dst.catalog, 'Threads');
  for (const entry of srcThreads.asArray()) dstThreads.push(copier.copy(entry));
}

/**
 * Append every page of `src` to `dst`. One PDFObjectCopier per source, pre-seeded with the refs of
 * the new pages so that every reference to a source page (link /Dest, GoTo /D, annotation /P,
 * outline destinations, beads) lands on the page that is in the page tree, never on an orphan copy.
 */
async function appendDocument(dst: PDFDocument, src: PDFDocument, opts: MergeOptions): Promise<void> {
  await src.flush();
  resolveNamedDestinationsInPlace(src);
  const copier = copierFor(src, dst);
  const srcPages = src.getPages();
  const newRefs = srcPages.map(() => dst.context.nextRef());
  srcPages.forEach((page, i) => copier.traversedObjects.set(page.ref, newRefs[i]));
  srcPages.forEach((page, i) => {
    const leaf = copier.copy(page.node) as PDFPageLeaf;
    dst.context.assign(newRefs[i], leaf);
    dst.addPage(PDFPage.of(leaf, newRefs[i], dst));
  });
  mergeAcroForm(dst, src, copier, opts.renameCollidingFields !== false);
  if (opts.mergeOutlines !== false) mergeOutlines(dst, src, copier);
  if (opts.mergeAttachments !== false) mergeEmbeddedFiles(dst, src, copier);
  mergeOptionalContent(dst, src, copier);
  mergeThreads(dst, src, copier);
}

/**
 * Merge several PDFs into one document. The first source is loaded and used as the target (so its
 * metadata, outlines, form, attachments, layers and viewer preferences are kept as they are); the
 * pages of every other source are appended with repaired internal links, merged AcroForm (colliding
 * top-level field names get a `_2`, `_3`... suffix; /DR fonts merged; /NeedAppearances carried),
 * concatenated outlines, merged attachments and optional-content groups. Finishes with
 * pruneUnreachableObjects(); the caller saves.
 */
export async function mergeDocuments(
  sources: Array<Uint8Array | ArrayBuffer>,
  opts: MergeOptions = {},
): Promise<PDFDocument> {
  if (sources.length === 0) throw new Error('mergeDocuments needs at least one source');
  const dst = await loadForPageOps(sources[0], opts);
  if (sources.length > 1) flattenInheritance(dst);
  for (let i = 1; i < sources.length; i++) {
    const src = await loadForPageOps(sources[i], opts);
    await appendDocument(dst, src, opts);
  }
  pruneUnreachableObjects(dst);
  return dst;
}

// ---------------------------------------------------------------------------------------------
// Diagnostics (used by tests and tool libs)
// ---------------------------------------------------------------------------------------------

/** Number of /Page objects in the object table that are NOT part of the page tree (0 = clean). */
export async function countOrphanPages(input: PDFDocument | Uint8Array | ArrayBuffer): Promise<number> {
  const doc = input instanceof PDFDocument ? input : await PDFDocument.load(input, { updateMetadata: false });
  const inTree = new Set(doc.getPages().map((p) => p.ref));
  let orphans = 0;
  for (const [ref, obj] of doc.context.enumerateIndirectObjects()) {
    const isPage = obj instanceof PDFPageLeaf || (obj instanceof PDFDict && obj.get(N('Type')) === N('Page'));
    if (isPage && !inTree.has(ref)) orphans++;
  }
  return orphans;
}

/** True when `plan` keeps every page of a `pageCount`-page document in its original order. */
export function isIdentityPlan(plan: PagePlanItem[], pageCount: number): boolean {
  return plan.length === pageCount && plan.every((item, i) => 'source' in item && item.source === i);
}
