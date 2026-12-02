/**
 * Foundation module app/lib/pdf/pageOps.ts: in-place page rearrangement (keep / reorder / duplicate /
 * blank), dangling-reference clean-up, mark-and-sweep pruning and cross-document merge.
 */
import { describe, it, expect } from 'vitest';
import {
  PDFDocument,
  PDFName,
  PDFDict,
  PDFArray,
  PDFRef,
  PDFNumber,
  PDFString,
  PDFHexString,
  PDFPageLeaf,
  PDFPageTree,
  PDFOperator,
  PDFRawStream,
  StandardFonts,
  decodePDFRawStream,
  degrees,
  rgb,
} from 'pdf-lib';
import {
  rearrangePages,
  pruneUnreachableObjects,
  extractPagesToNewDocument,
  applyPagePlan,
  mergeDocuments,
  countOrphanPages,
  isIdentityPlan,
  planKeep,
  planIdentity,
  planDelete,
  planReverse,
  planDuplicate,
  planInsertBlank,
  blankPageLike,
} from '@/app/lib/pdf/pageOps';
import {
  makePdfDoc,
  makePdf,
  makeOutlinePdf,
  makeFormPdf,
  makeImagePdf,
  makeDirtyPdf,
  makeOffsetBoxPdf,
  makePng,
  pageTexts,
} from '../helpers/fixtures';
import { forensic, hexOf, makeInternalLinkPdf, makeCrossPageRadioPdf } from './organize-a.helpers';

const N = (s: string) => PDFName.of(s);

// ---------------------------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------------------------

async function load(bytes: Uint8Array): Promise<PDFDocument> {
  return PDFDocument.load(bytes, { updateMetadata: false });
}

/** True when `text` can be found anywhere in the file: raw bytes, hex-encoded text, or inflated streams. */
async function bytesContain(bytes: Uint8Array, text: string): Promise<boolean> {
  const raw = Buffer.from(bytes).toString('latin1');
  if (raw.includes(text) || raw.includes(hexOf(text))) return true;
  const { streamText } = await forensic(bytes);
  return streamText.includes(text) || streamText.includes(hexOf(text));
}

/** Output index of the page the first Link on `pageIndex` points to; -1 = orphan target, null = no link. */
function linkTarget(doc: PDFDocument, pageIndex: number): number | null {
  const pages = doc.getPages();
  const annots = pages[pageIndex].node.Annots();
  if (!annots) return null;
  for (const entry of annots.asArray()) {
    const dict = doc.context.lookup(entry, PDFDict);
    if (dict.get(N('Subtype')) !== N('Link')) continue;
    const dest =
      dict.lookupMaybe(N('Dest'), PDFArray) ?? dict.lookupMaybe(N('A'), PDFDict)?.lookupMaybe(N('D'), PDFArray);
    if (!dest) continue;
    const target = dest.get(0);
    if (!(target instanceof PDFRef)) return -1;
    return pages.findIndex((p) => p.ref === target);
  }
  return null;
}

async function pdfjs(): Promise<any> {
  const mod: any = await import('pdfjs-dist/legacy/build/pdf.js');
  return mod.getDocument ? mod : mod.default;
}

/** Page index pdf.js navigates to for the first Link on 1-based page `pageNo` (null = dead / none). */
async function pdfjsLinkTarget(bytes: Uint8Array, pageNo = 1): Promise<number | null> {
  const lib = await pdfjs();
  const pdf = await lib.getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
  const [a] = (await (await pdf.getPage(pageNo)).getAnnotations()).filter((x: any) => x.subtype === 'Link');
  let out: number | null = null;
  if (a?.dest) {
    const dest = typeof a.dest === 'string' ? await pdf.getDestination(a.dest) : a.dest;
    out = dest ? await pdf.getPageIndex(dest[0]).catch(() => null) : null;
  }
  await pdf.destroy();
  return out;
}

async function pdfjsOutlineTitles(bytes: Uint8Array): Promise<string[]> {
  const lib = await pdfjs();
  const pdf = await lib.getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
  const outline = (await pdf.getOutline()) ?? [];
  const flat: string[] = [];
  const walk = (items: any[], depth: number) => {
    for (const it of items) {
      flat.push(`${'  '.repeat(depth)}${it.title}`);
      walk(it.items ?? [], depth + 1);
    }
  };
  walk(outline, 0);
  await pdf.destroy();
  return flat;
}

interface OutlineNode {
  title: string;
  /** page index of the destination; null = no destination (folder) */
  page: number | null;
  kids: OutlineNode[];
}

/** Walk the outline the way a viewer does and assert that every structural invariant holds. */
function walkOutline(doc: PDFDocument): OutlineNode[] {
  const ctx = doc.context;
  const rootRef = doc.catalog.get(N('Outlines'));
  const root = doc.catalog.lookupMaybe(N('Outlines'), PDFDict);
  if (!root) return [];
  const pages = doc.getPages();
  /** For every child of `container`: how many descendants it shows when the viewer expands it (0 if closed). */
  const nodesToVisible = (container: PDFDict): number[] => {
    const out: number[] = [];
    let ref = container.get(N('First')) as PDFRef | undefined;
    while (ref) {
      const item = ctx.lookup(ref, PDFDict);
      const count = item.get(N('Count')) as PDFNumber | undefined;
      out.push(count instanceof PDFNumber && count.asNumber() > 0 ? count.asNumber() : 0);
      ref = item.get(N('Next')) as PDFRef | undefined;
    }
    return out;
  };
  const check = (container: PDFDict, containerRef: unknown): OutlineNode[] => {
    const nodes: OutlineNode[] = [];
    let prev: PDFRef | undefined;
    let ref = container.get(N('First')) as PDFRef | undefined;
    if (!ref) expect(container.get(N('Last'))).toBeUndefined();
    const items: PDFRef[] = [];
    while (ref) {
      items.push(ref);
      ref = ctx.lookup(ref, PDFDict).get(N('Next')) as PDFRef | undefined;
    }
    items.forEach((itemRef, i) => {
      const item = ctx.lookup(itemRef, PDFDict);
      expect(item.get(N('Parent'))).toBe(containerRef);
      expect(item.get(N('Prev'))).toBe(prev);
      if (i === items.length - 1) expect(container.get(N('Last'))).toBe(itemRef);
      const kids = check(item, itemRef);
      const kidsVisible = nodesToVisible(item);
      const count = item.get(N('Count')) as PDFNumber | undefined;
      if (kids.length === 0) expect(count).toBeUndefined();
      else {
        const visible = kids.length + kidsVisible.reduce((a, b) => a + b, 0);
        expect(count).toBeInstanceOf(PDFNumber);
        expect(Math.abs((count as PDFNumber).asNumber())).toBe(visible);
      }
      const dest = item.lookupMaybe(N('Dest'), PDFArray);
      const target = dest?.get(0);
      const page = target instanceof PDFRef ? pages.findIndex((p) => p.ref === target) : null;
      if (dest) expect(page).toBeGreaterThanOrEqual(0);
      const title: any = item.get(N('Title'));
      nodes.push({ title: title.decodeText(), page, kids });
      prev = itemRef;
    });
    return nodes;
  };
  const top = check(root, rootRef);
  const rootCount = root.get(N('Count')) as PDFNumber;
  expect(rootCount.asNumber()).toBe(top.length + nodesToVisible(root).reduce((a, b) => a + b, 0));
  return top;
}

/** pdf.js-style walk of the page tree: every leaf once, no node twice, /Count consistent. */
function walkKids(doc: PDFDocument): PDFRef[] {
  const ctx = doc.context;
  const seen = new Set<PDFRef>();
  const leaves: PDFRef[] = [];
  const walk = (ref: PDFRef, parentRef: PDFRef | undefined): number => {
    expect(seen.has(ref)).toBe(false);
    seen.add(ref);
    const node = ctx.lookup(ref, PDFDict);
    if (parentRef) expect(node.get(N('Parent'))).toBe(parentRef);
    if (node.get(N('Type')) === N('Pages')) {
      const kids = node.lookup(N('Kids'), PDFArray);
      let count = 0;
      for (const kid of kids.asArray()) count += walk(kid as PDFRef, ref);
      expect((node.get(N('Count')) as PDFNumber).asNumber()).toBe(count);
      return count;
    }
    leaves.push(ref);
    return 1;
  };
  walk(doc.catalog.get(N('Pages')) as PDFRef, undefined);
  return leaves;
}

function pageLeafCount(doc: PDFDocument): number {
  let n = 0;
  for (const [, obj] of doc.context.enumerateIndirectObjects()) if (obj instanceof PDFPageLeaf) n++;
  return n;
}

function pageTreeNodeCount(doc: PDFDocument): number {
  let n = 0;
  for (const [, obj] of doc.context.enumerateIndirectObjects()) if (obj instanceof PDFPageTree) n++;
  return n;
}

/** Page 1 links to page 3 (TOPSECRET) with an explicit /Dest; optionally the annotation carries /P. */
async function tocPdf(withP: boolean): Promise<Uint8Array> {
  const doc = await makePdfDoc({ pages: 3, label: (n) => (n === 3 ? 'TOPSECRET' : `Open${n}`) });
  const ctx = doc.context;
  const p1 = doc.getPage(0);
  const link = ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [50, 700, 250, 720], Dest: [doc.getPage(2).ref, 'XYZ', 0, 800, 0] }) as PDFDict;
  if (withP) link.set(N('P'), p1.ref);
  p1.node.set(N('Annots'), ctx.obj([ctx.register(link)]));
  return doc.save();
}

/** Two text fields under one parent "applicant": name on page 1, diagnosis (with a value) on page 2. */
async function hierarchicalForm(): Promise<Uint8Array> {
  const doc = await makePdfDoc({ pages: 2, label: (n) => (n === 2 ? 'TOPSECRET' : 'Open1') });
  const form = doc.getForm();
  form.createTextField('applicant.name').addToPage(doc.getPage(0), { x: 50, y: 600, width: 200, height: 20 });
  const diag = form.createTextField('applicant.diagnosis');
  diag.setText('FIELDSECRETVALUE');
  diag.addToPage(doc.getPage(1), { x: 50, y: 600, width: 200, height: 20 });
  return doc.save();
}

/** makeFormPdf() plus an explicit /DR (Helv + one extra font) and /DA on the AcroForm, like Acrobat writes. */
async function formWithDR(extraFont: string): Promise<Uint8Array> {
  const doc = await load(await makeFormPdf());
  const helv = await doc.embedFont(StandardFonts.Helvetica);
  const extra = await doc.embedFont(StandardFonts.Courier);
  const acro = doc.catalog.lookup(N('AcroForm'), PDFDict);
  acro.set(N('DR'), doc.context.obj({ Font: { Helv: helv.ref, [extraFont]: extra.ref } }));
  acro.set(N('DA'), PDFString.of('/Helv 0 Tf 0 g'));
  return doc.save();
}

/** Link on page 1 -> named destination "ch3", registered both in /Dests and in the /Names /Dests tree. */
async function namedDestPdf(): Promise<Uint8Array> {
  const doc = await makePdfDoc({ pages: 3, label: (n) => `N${n}` });
  const ctx = doc.context;
  doc.catalog.set(N('Dests'), ctx.obj({ ch3: [doc.getPage(2).ref, 'XYZ', 0, 800, 0], ch2: [doc.getPage(1).ref, 'Fit'] }));
  const names = ctx.obj({
    Dests: {
      Names: [PDFString.of('ch2'), [doc.getPage(1).ref, 'Fit'], PDFString.of('ch3'), { D: [doc.getPage(2).ref, 'Fit'] }],
    },
  });
  doc.catalog.set(N('Names'), names);
  const link = ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [50, 700, 250, 720], Dest: PDFString.of('ch3') });
  doc.getPage(0).node.set(N('Annots'), ctx.obj([ctx.register(link)]));
  doc.catalog.set(N('OpenAction'), ctx.obj([doc.getPage(2).ref, 'Fit']));
  return doc.save();
}

/** Two pages; "HIDDENLAYERTEXT" sits in an optional-content group that is OFF by default. */
async function hiddenLayerPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const ctx = doc.context;
  const ocg = ctx.register(ctx.obj({ Type: 'OCG', Name: PDFString.of('Internal notes') }));
  doc.catalog.set(N('OCProperties'), ctx.obj({ OCGs: [ocg], D: { OFF: [ocg], Order: [ocg] } }));
  for (let i = 0; i < 2; i++) {
    const page = doc.addPage([400, 400]);
    page.drawText(`Visible${i + 1}`, { x: 40, y: 300, size: 20, font });
    page.pushOperators(PDFOperator.of('BDC' as any, [N('OC'), N('MC0')]));
    page.drawText('HIDDENLAYERTEXT', { x: 40, y: 200, size: 20, font });
    page.pushOperators(PDFOperator.of('EMC' as any));
    page.node.Resources()!.set(N('Properties'), ctx.obj({ MC0: ocg }));
  }
  return doc.save();
}

async function hiddenLayerIsPainted(bytes: Uint8Array, pageNo: number): Promise<boolean> {
  const lib = await pdfjs();
  const pdf = await lib.getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
  const occ = await pdf.getOptionalContentConfig();
  const ops = await (await pdf.getPage(pageNo)).getOperatorList();
  const idx = ops.fnArray.findIndex((fn: number) => fn === lib.OPS.beginMarkedContentProps);
  const painted = idx < 0 ? false : occ.isVisible(ops.argsArray[idx][1]);
  await pdf.destroy();
  return painted;
}

// ---------------------------------------------------------------------------------------------
// privacy
// ---------------------------------------------------------------------------------------------

describe('rearrangePages: removed pages are gone for good', () => {
  for (const kind of ['dest', 'goto'] as const) {
    it(`page kept via link (${kind}) to a deleted page: the deleted text is not in the saved bytes`, async () => {
      const out = await applyPagePlan(await makeInternalLinkPdf(kind), planKeep([0, 1]));
      expect(await pageTexts(out)).toEqual(['Contents', 'Public2']);
      expect(await bytesContain(out, 'SECRETPAGE')).toBe(false);
      expect(await countOrphanPages(out)).toBe(0);
      const { pageObjects, visiblePages } = await forensic(out);
      expect(pageObjects).toBe(visiblePages);
      // the dead link was removed entirely (nothing left to click)
      expect(linkTarget(await load(out), 0)).toBeNull();
    });

    it(`extracting only the TOC page (${kind}) ships nothing else`, async () => {
      const doc = await extractPagesToNewDocument(await makeInternalLinkPdf(kind), [0]);
      const out = await doc.save();
      expect(await pageTexts(out)).toEqual(['Contents']);
      expect(await bytesContain(out, 'SECRETPAGE')).toBe(false);
      expect(await bytesContain(out, 'Public2')).toBe(false);
      expect(pageLeafCount(await load(out))).toBe(1);
    });
  }

  it('radio group with options on both pages: deleting page 2 removes its widget and text', async () => {
    const out = await applyPagePlan(await makeCrossPageRadioPdf(), planKeep([0]));
    expect(await pageTexts(out)).toEqual(['Public1']);
    expect(await bytesContain(out, 'SECRETPAGE')).toBe(false);
    const doc = await load(out);
    const radio = doc.getForm().getRadioGroup('choice');
    expect(radio.getOptions()).toEqual(['a']);
    expect(radio.acroField.getWidgets()).toHaveLength(1);
    expect(await countOrphanPages(doc)).toBe(0);
  });

  it('hierarchical form: the field that lived on the deleted page disappears together with its value', async () => {
    const out = await applyPagePlan(await hierarchicalForm(), planDelete(2, [1]));
    expect(await pageTexts(out)).toEqual(['Open1']);
    expect(await bytesContain(out, 'TOPSECRET')).toBe(false);
    expect(await bytesContain(out, 'FIELDSECRETVALUE')).toBe(false);
    const doc = await load(out);
    expect(doc.getForm().getFields().map((f) => f.getName())).toEqual(['applicant.name']);
  });

  it('annotation /P does not duplicate kept pages: exactly the visible pages exist as objects', async () => {
    const out = await applyPagePlan(await tocPdf(true), planDelete(3, [1]));
    const doc = await load(out);
    expect(doc.getPageCount()).toBe(2);
    expect(pageLeafCount(doc)).toBe(2);
    expect(linkTarget(doc, 0)).toBe(1);
  });

  it('reports what happened', async () => {
    const doc = await load(await makePdf({ pages: 4 }));
    const report = rearrangePages(doc, [{ source: 3 }, { source: 0 }, { source: 0 }, { blank: { width: 100, height: 100 } }]);
    expect(report.removed).toBe(2);
    expect(report.duplicated).toBe(1);
    expect(report.blanks).toBe(1);
    expect(report.scrubbed).toBe(0);
    expect(report.pages).toHaveLength(4);
    expect(doc.getPageCount()).toBe(4);
  });
});

// ---------------------------------------------------------------------------------------------
// links
// ---------------------------------------------------------------------------------------------

describe('links between kept pages keep working', () => {
  for (const kind of ['dest', 'goto'] as const) {
    it(`delete an unrelated page (${kind})`, async () => {
      const out = await applyPagePlan(await makeInternalLinkPdf(kind), planDelete(3, [1]));
      expect(await pageTexts(out)).toEqual(['Contents', 'SECRETPAGE']);
      expect(linkTarget(await load(out), 0)).toBe(1);
      expect(await pdfjsLinkTarget(out)).toBe(1);
    });

    it(`reorder (${kind}): the link follows its target page`, async () => {
      const out = await applyPagePlan(await makeInternalLinkPdf(kind), planKeep([2, 0, 1]));
      expect(await pageTexts(out)).toEqual(['SECRETPAGE', 'Contents', 'Public2']);
      expect(linkTarget(await load(out), 1)).toBe(0);
      expect(await pdfjsLinkTarget(out, 2)).toBe(0);
    });
  }

  it('named destinations survive a delete and are pruned when their page goes', async () => {
    const kept = await applyPagePlan(await namedDestPdf(), planDelete(3, [1]));
    expect(await pdfjsLinkTarget(kept)).toBe(1);
    const keptDoc = await load(kept);
    expect(keptDoc.catalog.lookup(N('Dests'), PDFDict).has(N('ch2'))).toBe(false);
    expect(keptDoc.catalog.lookup(N('Dests'), PDFDict).has(N('ch3'))).toBe(true);
    expect(keptDoc.catalog.has(N('OpenAction'))).toBe(true);

    const gone = await applyPagePlan(await namedDestPdf(), planDelete(3, [2]));
    const goneDoc = await load(gone);
    expect(goneDoc.catalog.lookup(N('Dests'), PDFDict).has(N('ch3'))).toBe(false);
    const tree = goneDoc.catalog.lookup(N('Names'), PDFDict).lookup(N('Dests'), PDFDict).lookup(N('Names'), PDFArray);
    expect(tree.asArray().filter((x) => x instanceof PDFString).map((x) => (x as PDFString).decodeText())).toEqual(['ch2']);
    expect(goneDoc.catalog.has(N('OpenAction'))).toBe(false);
    expect(linkTarget(goneDoc, 0)).toBeNull();
    expect(await pdfjsLinkTarget(gone)).toBeNull();
    expect(await countOrphanPages(goneDoc)).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------
// outlines
// ---------------------------------------------------------------------------------------------

const BOOK = [
  { title: 'Intro', pageIndex: 0 },
  {
    title: 'Chapter 1',
    pageIndex: 1,
    children: [
      { title: '1.1', pageIndex: 1 },
      { title: '1.2', pageIndex: 2 },
    ],
  },
  { title: 'Chapter 2', pageIndex: 3, children: [{ title: '2.1', pageIndex: 4 }] },
  { title: 'End', pageIndex: 4 },
];

describe('outlines are pruned and stay valid', () => {
  it('fixture sanity: the walker accepts the untouched outline', async () => {
    const doc = await load(await makeOutlinePdf(BOOK, { pages: 5 }));
    const top = walkOutline(doc);
    expect(top.map((n) => n.title)).toEqual(['Intro', 'Chapter 1', 'Chapter 2', 'End']);
  });

  it('deleting a page removes the items pointing at it; siblings are re-linked', async () => {
    const out = await applyPagePlan(await makeOutlinePdf(BOOK, { pages: 5 }), planDelete(5, [2]));
    const doc = await load(out);
    const top = walkOutline(doc);
    expect(top.map((n) => n.title)).toEqual(['Intro', 'Chapter 1', 'Chapter 2', 'End']);
    expect(top[1].kids.map((k) => k.title)).toEqual(['1.1']);
    expect(top[1].kids[0].page).toBe(1);
    expect(top[2].page).toBe(2);
    expect(top[3].page).toBe(3);
    expect(await pdfjsOutlineTitles(out)).toEqual(['Intro', 'Chapter 1', '  1.1', 'Chapter 2', '  2.1', 'End']);
  });

  it('an item whose page is gone but that still has children becomes a heading without destination', async () => {
    const out = await applyPagePlan(await makeOutlinePdf(BOOK, { pages: 5 }), planDelete(5, [3]));
    const top = walkOutline(await load(out));
    const ch2 = top[2];
    expect(ch2.title).toBe('Chapter 2');
    expect(ch2.page).toBeNull();
    expect(ch2.kids.map((k) => k.title)).toEqual(['2.1']);
    expect(ch2.kids[0].page).toBe(3);
  });

  it('whole subtrees vanish; when nothing survives /Outlines is dropped', async () => {
    const out = await applyPagePlan(await makeOutlinePdf(BOOK, { pages: 5 }), planKeep([0]));
    const doc = await load(out);
    expect(walkOutline(doc).map((n) => n.title)).toEqual(['Intro']);
    expect(await pdfjsOutlineTitles(out)).toEqual(['Intro']);

    const none = await load(await applyPagePlan(await makeOutlinePdf(BOOK, { pages: 6 }), planKeep([5])));
    expect(none.catalog.has(N('Outlines'))).toBe(false);
  });

  it('reorder keeps every bookmark and its destination follows the page', async () => {
    const out = await applyPagePlan(await makeOutlinePdf(BOOK, { pages: 5 }), planReverse(5));
    const doc = await load(out);
    const top = walkOutline(doc);
    expect(top.map((n) => [n.title, n.page])).toEqual([
      ['Intro', 4],
      ['Chapter 1', 3],
      ['Chapter 2', 1],
      ['End', 0],
    ]);
    expect(await pageTexts(out)).toEqual(['Page 5', 'Page 4', 'Page 3', 'Page 2', 'Page 1']);
  });
});

// ---------------------------------------------------------------------------------------------
// forms, metadata
// ---------------------------------------------------------------------------------------------

describe('AcroForm and metadata survive', () => {
  it('form stays fillable after deleting an unrelated page', async () => {
    const out = await applyPagePlan(await makeFormPdf(), planDelete(2, [1]));
    const doc = await load(out);
    const form = doc.getForm();
    expect(form.getFields().map((f) => f.getName()).sort()).toEqual(['applicant.agree', 'applicant.country', 'applicant.name']);
    expect(form.getTextField('applicant.name').getText()).toBe('Jane Doe');
    expect(form.getCheckBox('applicant.agree').isChecked()).toBe(true);
    form.getTextField('applicant.name').setText('Max');
    const again = await load(await doc.save());
    expect(again.getForm().getTextField('applicant.name').getText()).toBe('Max');
  });

  it('form stays fillable after a reorder and pdf.js still sees the widgets', async () => {
    const out = await applyPagePlan(await makeFormPdf(), planKeep([1, 0]));
    const doc = await load(out);
    expect(doc.getForm().getTextField('applicant.name').getText()).toBe('Jane Doe');
    const lib = await pdfjs();
    const pdf = await lib.getDocument({ data: new Uint8Array(out), verbosity: 0 }).promise;
    const widgets = (await (await pdf.getPage(2)).getAnnotations()).filter((a: any) => a.subtype === 'Widget');
    expect(widgets.map((w: any) => w.fieldName).sort()).toEqual(['applicant.agree', 'applicant.country', 'applicant.name']);
    await pdf.destroy();
  });

  it('Info dictionary, XMP metadata and attachments are untouched', async () => {
    const out = await applyPagePlan(await makeDirtyPdf(), planDelete(2, [1]));
    const doc = await load(out);
    expect(doc.getTitle()).toBe('Secret Title');
    expect(doc.getAuthor()).toBe('Secret Author');
    expect(doc.getSubject()).toBe('Secret Subject');
    expect(doc.getKeywords()).toBe('secret keywords');
    expect(doc.getCreator()).toBe('Secret Creator');
    expect(doc.getProducer()).toBe('Secret Producer');
    expect(doc.catalog.has(N('Metadata'))).toBe(true);
    const files = doc.catalog.lookup(N('Names'), PDFDict).lookup(N('EmbeddedFiles'), PDFDict).lookup(N('Names'), PDFArray);
    expect(files.size()).toBe(2);
    expect(await bytesContain(out, 'hidden attachment')).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------
// duplicates, size, blanks
// ---------------------------------------------------------------------------------------------

describe('duplicates and file size', () => {
  it('duplicate => independent page objects, valid /Kids walk, marginal size growth', async () => {
    const src = await makeImagePdf(3, [1600, 1200]);
    const out = await applyPagePlan(src, planDuplicate(3, [1], 3));
    const doc = await load(out);
    const leaves = walkKids(doc);
    expect(leaves).toHaveLength(6);
    expect(new Set(leaves).size).toBe(6);
    expect(pageLeafCount(doc)).toBe(6);
    expect(await pageTexts(out)).toEqual(['Page 1', 'Page 2', 'Page 2', 'Page 2', 'Page 2', 'Page 3']);
    expect(out.length).toBeLessThan(src.length * 1.1);
    // the copies are independent: rotating one does not rotate the original
    doc.getPage(2).setRotation(degrees(90));
    const again = await load(await doc.save());
    expect(again.getPage(1).getRotation().angle).toBe(0);
    expect(again.getPage(2).getRotation().angle).toBe(90);
  });

  it('reversing a document whose pages share one big image does not multiply its size', async () => {
    const src = await makeImagePdf(6, [2000, 1500]);
    const out = await applyPagePlan(src, planReverse(6));
    expect(await pageTexts(out)).toEqual(['Page 6', 'Page 5', 'Page 4', 'Page 3', 'Page 2', 'Page 1']);
    expect(out.length).toBeLessThan(src.length * 1.05);
    // identity (rotate-like) plan: same thing
    const same = await applyPagePlan(src, planIdentity(6));
    expect(same.length).toBeLessThan(src.length * 1.05);
  });

  it('duplicated form page: widgets become new, uniquely named, independently fillable fields', async () => {
    const out = await applyPagePlan(await makeFormPdf(), planKeep([0, 0, 1]));
    const doc = await load(out);
    const form = doc.getForm();
    // policy: the cloned terminal field stays in its group and gets a unique partial name
    const names = form.getFields().map((f) => f.getName()).sort();
    expect(names).toEqual([
      'applicant.agree',
      'applicant.agree_2',
      'applicant.country',
      'applicant.country_2',
      'applicant.name',
      'applicant.name_2',
    ]);
    expect(form.getTextField('applicant.name_2').getText()).toBe('Jane Doe');
    expect(form.getCheckBox('applicant.agree_2').isChecked()).toBe(true);
    expect(form.getDropdown('applicant.country_2').getSelected()).toEqual(['Ukraine']);
    form.getTextField('applicant.name_2').setText('Copy');
    const again = (await load(await doc.save())).getForm();
    expect(again.getTextField('applicant.name').getText()).toBe('Jane Doe');
    expect(again.getTextField('applicant.name_2').getText()).toBe('Copy');
    const lib = await pdfjs();
    const pdf = await lib.getDocument({ data: new Uint8Array(out), verbosity: 0 }).promise;
    const p2 = (await (await pdf.getPage(2)).getAnnotations()).filter((a: any) => a.subtype === 'Widget');
    expect(p2.map((w: any) => w.fieldName).sort()).toEqual(['applicant.agree_2', 'applicant.country_2', 'applicant.name_2']);
    await pdf.destroy();
  });

  it('duplicated radio page: the copy gets its own radio group', async () => {
    const out = await applyPagePlan(await makeCrossPageRadioPdf(), planKeep([0, 1, 1]));
    const form = (await load(out)).getForm();
    expect(form.getFields().map((f) => f.getName()).sort()).toEqual(['choice', 'choice_2']);
    expect(form.getRadioGroup('choice').getOptions()).toEqual(['a', 'b']);
    expect(form.getRadioGroup('choice_2').getOptions()).toEqual(['b']);
  });

  it('duplicated annotations are deep copies with /P and popup links rewired', async () => {
    const srcDoc = await makePdfDoc({ pages: 2 });
    const ctx = srcDoc.context;
    const page = srcDoc.getPage(0);
    const noteRef = ctx.nextRef();
    const popupRef = ctx.nextRef();
    ctx.assign(noteRef, ctx.obj({ Type: 'Annot', Subtype: 'Text', Rect: [10, 10, 30, 30], Contents: PDFString.of('note'), Popup: popupRef, P: page.ref }));
    ctx.assign(popupRef, ctx.obj({ Type: 'Annot', Subtype: 'Popup', Rect: [40, 40, 200, 200], Parent: noteRef, P: page.ref }));
    const linkRef = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [50, 700, 250, 720], Dest: [srcDoc.getPage(1).ref, 'Fit'] }));
    page.node.set(N('Annots'), ctx.obj([noteRef, popupRef, linkRef]));
    const out = await applyPagePlan(await srcDoc.save(), planKeep([0, 0, 1]));
    const doc = await load(out);
    const [orig, copy, target] = doc.getPages();
    const origAnnots = orig.node.Annots()!.asArray() as PDFRef[];
    const copyAnnots = copy.node.Annots()!.asArray() as PDFRef[];
    expect(copyAnnots).toHaveLength(3);
    copyAnnots.forEach((r, i) => {
      expect(r).not.toBe(origAnnots[i]);
      expect(doc.context.lookup(r, PDFDict).get(N('P'))).toBe(copy.ref);
    });
    const copiedNote = doc.context.lookup(copyAnnots[0], PDFDict);
    const copiedPopup = doc.context.lookup(copyAnnots[1], PDFDict);
    expect(copiedNote.get(N('Popup'))).toBe(copyAnnots[1]);
    expect(copiedPopup.get(N('Parent'))).toBe(copyAnnots[0]);
    expect(linkTarget(doc, 1)).toBe(2);
    expect(target.ref).toBe(doc.getPages()[2].ref);
  });

  it('blank pages take the requested size and rotation', async () => {
    const out = await applyPagePlan(await makePdf({ pages: 3 }), planInsertBlank(3, 1, 2, { width: 300, height: 500, rotate: 90 }));
    const doc = await load(out);
    expect(doc.getPageCount()).toBe(5);
    expect(await pageTexts(out)).toEqual(['Page 1', '', '', 'Page 2', 'Page 3']);
    const blank = doc.getPage(1);
    expect(blank.getSize()).toEqual({ width: 300, height: 500 });
    expect(blank.getRotation().angle).toBe(90);
    expect(doc.getPage(2).ref).not.toBe(blank.ref);
  });

  it('blankPageLike() uses the CropBox and rotation of the reference page', async () => {
    const doc = await load(await makeOffsetBoxPdf());
    doc.getPage(1).setRotation(degrees(270));
    expect(blankPageLike(doc.getPage(1))).toEqual({ width: 500, height: 700, rotate: 270 });
    expect(blankPageLike(doc.getPage(0)).rotate).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------------------------
// nested page tree
// ---------------------------------------------------------------------------------------------

describe('nested page trees with inherited attributes', () => {
  async function nestedTreePdf(): Promise<Uint8Array> {
    const doc = await PDFDocument.create();
    const ctx = doc.context;
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const rootRef = doc.catalog.get(N('Pages')) as PDFRef;
    const root = doc.catalog.Pages();
    const nodeRef = ctx.nextRef();
    const node = PDFPageTree.withContext(ctx, rootRef);
    node.set(N('MediaBox'), ctx.obj([0, 0, 300, 400]));
    node.set(N('Rotate'), PDFNumber.of(90));
    node.set(N('Resources'), ctx.obj({ Font: { F1: font.ref } }));
    const leaves: PDFRef[] = [];
    for (const label of ['Nested1', 'Nested2']) {
      const contents = ctx.register(ctx.stream(`BT /F1 24 Tf 40 300 Td (${label}) Tj ET`));
      // a real PDFPageLeaf (pdf-lib only counts those before the file is saved) with NO own
      // MediaBox / Resources: everything is inherited from the intermediate node
      const leaf = PDFPageLeaf.withContextAndParent(ctx, nodeRef);
      leaf.delete(N('MediaBox'));
      leaf.delete(N('Resources'));
      leaf.set(N('Contents'), contents);
      leaves.push(ctx.register(leaf));
    }
    node.set(N('Kids'), ctx.obj(leaves));
    node.set(N('Count'), PDFNumber.of(2));
    ctx.assign(nodeRef, node);
    root.Kids().push(nodeRef);
    root.set(N('Count'), PDFNumber.of(2));
    const top = doc.addPage([500, 500]);
    top.drawText('Top', { x: 40, y: 400, size: 24, font, color: rgb(0, 0, 0) });
    return doc.save();
  }

  it('fixture sanity: pdf.js reads the nested document', async () => {
    const src = await nestedTreePdf();
    expect(await pageTexts(src)).toEqual(['Nested1', 'Nested2', 'Top']);
    const doc = await load(src);
    expect(doc.getPage(0).getSize()).toEqual({ width: 300, height: 400 });
    expect(pageTreeNodeCount(doc)).toBe(2);
  });

  it('leaves carry MediaBox/Rotate/Resources after flattening and the tree has no intermediate nodes', async () => {
    const out = await applyPagePlan(await nestedTreePdf(), planReverse(3));
    expect(await pageTexts(out)).toEqual(['Top', 'Nested2', 'Nested1']);
    const doc = await load(out);
    expect(pageTreeNodeCount(doc)).toBe(1);
    expect(walkKids(doc)).toHaveLength(3);
    for (const i of [1, 2]) {
      const leaf = doc.getPage(i).node;
      expect(leaf.has(N('MediaBox'))).toBe(true);
      expect(leaf.has(N('Rotate'))).toBe(true);
      expect(leaf.has(N('Resources'))).toBe(true);
      expect(doc.getPage(i).getSize()).toEqual({ width: 300, height: 400 });
      expect(doc.getPage(i).getRotation().angle).toBe(90);
    }
    expect(doc.getPage(0).getRotation().angle).toBe(0);
    expect(await countOrphanPages(doc)).toBe(0);
  });

  it('extracting one nested page keeps its inherited font so the text still renders', async () => {
    const out = await (await extractPagesToNewDocument(await nestedTreePdf(), [1])).save();
    expect(await pageTexts(out)).toEqual(['Nested2']);
    expect(await bytesContain(out, 'Nested1')).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------
// merge
// ---------------------------------------------------------------------------------------------

describe('mergeDocuments', () => {
  for (const kind of ['dest', 'goto'] as const) {
    it(`TOC link of the second document (${kind}) resolves to the right merged page; no orphan pages`, async () => {
      const cover = await makePdf({ pages: 1, label: () => 'Cover' });
      const doc = await mergeDocuments([cover, await makeInternalLinkPdf(kind)]);
      const out = await doc.save();
      expect(await pageTexts(out)).toEqual(['Cover', 'Contents', 'Public2', 'SECRETPAGE']);
      const reloaded = await load(out);
      expect(linkTarget(reloaded, 1)).toBe(3);
      expect(await pdfjsLinkTarget(out, 2)).toBe(3);
      expect(await countOrphanPages(reloaded)).toBe(0);
      expect(pageLeafCount(reloaded)).toBe(4);
    });
  }

  it('links of the first document stay intact too', async () => {
    const out = await (await mergeDocuments([await makeInternalLinkPdf('dest'), await makePdf({ pages: 1 })])).save();
    expect(linkTarget(await load(out), 0)).toBe(2);
    expect(await pdfjsLinkTarget(out, 1)).toBe(2);
  });

  it('shared fonts/images are copied once per source (one copier per document)', async () => {
    const a = await makeImagePdf(4, [1600, 1200]);
    const b = await makeImagePdf(4, [1600, 1200]);
    const out = await (await mergeDocuments([a, b])).save();
    expect(out.length).toBeLessThan((a.length + b.length) * 1.05);
    expect(await pageTexts(out)).toHaveLength(8);
  });

  it('AcroForms are merged; colliding field names are renamed and both forms stay fillable', async () => {
    const doc = await mergeDocuments([await formWithDR('FontA'), await formWithDR('FontB')]);
    const out = await doc.save();
    const form = (await load(out)).getForm();
    expect(form.getFields().map((f) => f.getName()).sort()).toEqual([
      'applicant.agree',
      'applicant.country',
      'applicant.name',
      'applicant_2.agree',
      'applicant_2.country',
      'applicant_2.name',
    ]);
    expect(form.getTextField('applicant.name').getText()).toBe('Jane Doe');
    expect(form.getTextField('applicant_2.name').getText()).toBe('Jane Doe');
    form.getTextField('applicant_2.name').setText('Second');
    const again = (await load(await form.doc.save())).getForm();
    expect(again.getTextField('applicant.name').getText()).toBe('Jane Doe');
    expect(again.getTextField('applicant_2.name').getText()).toBe('Second');
    const acro = again.doc.catalog.lookup(N('AcroForm'), PDFDict);
    const drFonts = acro.lookup(N('DR'), PDFDict).lookup(N('Font'), PDFDict);
    expect(drFonts.keys().map((k) => k.decodeText()).sort()).toEqual(['FontA', 'FontB', 'Helv']);
    expect(acro.has(N('DA'))).toBe(true);
    const lib = await pdfjs();
    const pdf = await lib.getDocument({ data: new Uint8Array(out), verbosity: 0 }).promise;
    const p3 = (await (await pdf.getPage(3)).getAnnotations()).filter((a: any) => a.subtype === 'Widget');
    expect(p3.map((w: any) => w.fieldName).sort()).toEqual(['applicant_2.agree', 'applicant_2.country', 'applicant_2.name']);
    await pdf.destroy();
  });

  it('a form merged into a document without one gets a proper /AcroForm (DR/DA carried over)', async () => {
    const out = await (await mergeDocuments([await makePdf({ pages: 1 }), await formWithDR('FontA')])).save();
    const doc = await load(out);
    const acro = doc.catalog.lookup(N('AcroForm'), PDFDict);
    expect(acro.lookup(N('DR'), PDFDict).lookup(N('Font'), PDFDict).has(N('FontA'))).toBe(true);
    expect((acro.get(N('DA')) as PDFString).decodeText()).toBe('/Helv 0 Tf 0 g');
    expect(doc.getForm().getTextField('applicant.name').getText()).toBe('Jane Doe');
  });

  it('outlines are concatenated and their destinations point at the merged pages', async () => {
    const a = await makeOutlinePdf([{ title: 'A-Intro', pageIndex: 0 }, { title: 'A-End', pageIndex: 1 }], { pages: 2 });
    const b = await makeOutlinePdf(
      [{ title: 'B-Intro', pageIndex: 0, children: [{ title: 'B-1.1', pageIndex: 1 }] }, { title: 'B-End', pageIndex: 2 }],
      { pages: 3 },
    );
    const out = await (await mergeDocuments([a, b])).save();
    const doc = await load(out);
    const top = walkOutline(doc);
    expect(top.map((n) => [n.title, n.page])).toEqual([
      ['A-Intro', 0],
      ['A-End', 1],
      ['B-Intro', 2],
      ['B-End', 4],
    ]);
    expect(top[2].kids.map((k) => [k.title, k.page])).toEqual([['B-1.1', 3]]);
    expect(await pdfjsOutlineTitles(out)).toEqual(['A-Intro', 'A-End', 'B-Intro', '  B-1.1', 'B-End']);
    // a document without outlines first: the second one's outline becomes the outline
    const out2 = await (await mergeDocuments([await makePdf({ pages: 1 }), b])).save();
    expect(walkOutline(await load(out2)).map((n) => [n.title, n.page])).toEqual([
      ['B-Intro', 1],
      ['B-End', 3],
    ]);
  });

  it('keeps the first document metadata and merges attachments', async () => {
    const dirty = await makeDirtyPdf();
    const plain = await makePdf({ pages: 1, title: 'Plain' });
    const first = await load(await (await mergeDocuments([dirty, plain])).save());
    expect(first.getTitle()).toBe('Secret Title');
    expect(first.getProducer()).toBe('Secret Producer');
    const second = await load(await (await mergeDocuments([plain, dirty])).save());
    expect(second.getTitle()).toBe('Plain');
    const both = await (await mergeDocuments([dirty, dirty])).save();
    const lib = await pdfjs();
    const pdf = await lib.getDocument({ data: new Uint8Array(both), verbosity: 0 }).promise;
    expect(Object.keys((await pdf.getAttachments()) ?? {}).sort()).toEqual(['hidden.txt', 'hidden.txt_2']);
    await pdf.destroy();
  });

  it('a named-destination link of a later source still works after merging', async () => {
    const out = await (await mergeDocuments([await makePdf({ pages: 1 }), await namedDestPdf()])).save();
    expect(await pdfjsLinkTarget(out, 2)).toBe(3);
  });

  it('hidden optional-content layers stay hidden whichever position the document has', async () => {
    const hidden = await hiddenLayerPdf();
    const plain = await makePdf({ pages: 1 });
    expect(await hiddenLayerIsPainted(hidden, 1)).toBe(false);
    const first = await (await mergeDocuments([hidden, plain])).save();
    expect(await hiddenLayerIsPainted(first, 1)).toBe(false);
    const second = await (await mergeDocuments([plain, hidden])).save();
    expect(await hiddenLayerIsPainted(second, 2)).toBe(false);
    const twice = await (await mergeDocuments([hidden, hidden])).save();
    expect(await hiddenLayerIsPainted(twice, 1)).toBe(false);
    expect(await hiddenLayerIsPainted(twice, 3)).toBe(false);
  });

  it('a single source round-trips and an empty list is rejected', async () => {
    const out = await (await mergeDocuments([await makePdf({ pages: 2 })])).save();
    expect(await pageTexts(out)).toEqual(['Page 1', 'Page 2']);
    await expect(mergeDocuments([])).rejects.toThrow(/source/);
  });
});

// ---------------------------------------------------------------------------------------------
// pruneUnreachableObjects
// ---------------------------------------------------------------------------------------------

describe('pruneUnreachableObjects', () => {
  it('removes garbage, is idempotent and the result still parses', async () => {
    const doc = await load(await makePdf({ pages: 2 }));
    doc.context.register(doc.context.obj({ Secret: PDFString.of('LEFTOVER') }));
    expect(pruneUnreachableObjects(doc)).toBeGreaterThanOrEqual(1);
    expect(pruneUnreachableObjects(doc)).toBe(0);
    const out = await doc.save();
    expect(await bytesContain(out, 'LEFTOVER')).toBe(false);
    expect(await pageTexts(out)).toEqual(['Page 1', 'Page 2']);
  });

  it('does not touch objects pdf-lib registers lazily at save() (fonts, images, q/Q wrappers)', async () => {
    const doc = await load(await makePdf({ pages: 2 }));
    const font = await doc.embedFont(StandardFonts.TimesRoman);
    const png = await doc.embedPng(await makePng(40, 40));
    const page = doc.getPage(0);
    page.drawText('LateText', { x: 50, y: 300, size: 20, font });
    page.drawImage(png, { x: 50, y: 100, width: 40, height: 40 });
    rearrangePages(doc, planReverse(2));
    pruneUnreachableObjects(doc);
    const out = await doc.save();
    const texts = await pageTexts(out);
    expect(texts[1]).toContain('LateText');
    expect(texts[1]).toContain('Page 1');
    const reloaded = await load(out);
    const xobjects = reloaded.getPage(1).node.Resources()!.lookup(N('XObject'), PDFDict);
    expect(xobjects.keys().length).toBe(1);
  });

  it('handles object-stream input and keeps the content streams of kept pages', async () => {
    const src = await (await makePdfDoc({ pages: 3 })).save({ useObjectStreams: true });
    const doc = await load(src);
    rearrangePages(doc, planDelete(3, [0]));
    pruneUnreachableObjects(doc);
    const out = await doc.save({ useObjectStreams: true });
    expect(await pageTexts(out)).toEqual(['Page 2', 'Page 3']);
    expect(await bytesContain(out, 'Page 1')).toBe(false);
    let streams = 0;
    for (const [, obj] of (await load(out)).context.enumerateIndirectObjects()) if (obj instanceof PDFRawStream) streams++;
    expect(streams).toBeGreaterThanOrEqual(2);
  });
});

// ---------------------------------------------------------------------------------------------
// other catalog structures, validation, builders
// ---------------------------------------------------------------------------------------------

describe('other catalog structures', () => {
  it('/PageLabels is kept for identity plans and dropped when the order changes', async () => {
    const src = await makePdfDoc({ pages: 3 });
    src.catalog.set(N('PageLabels'), src.context.obj({ Nums: [0, { S: 'r' }, 1, { S: 'D' }] }));
    const bytes = await src.save();
    expect((await load(await applyPagePlan(bytes, planIdentity(3)))).catalog.has(N('PageLabels'))).toBe(true);
    expect((await load(await applyPagePlan(bytes, planReverse(3)))).catalog.has(N('PageLabels'))).toBe(false);
  });

  it('/StructTreeRoot and /MarkInfo are dropped only when pages were removed', async () => {
    const src = await makePdfDoc({ pages: 3 });
    const ctx = src.context;
    src.catalog.set(N('MarkInfo'), ctx.obj({ Marked: true }));
    src.catalog.set(N('StructTreeRoot'), ctx.register(ctx.obj({ Type: 'StructTreeRoot', K: [{ Type: 'StructElem', S: 'P', Pg: src.getPage(2).ref }] })));
    src.getPage(2).node.set(N('StructParents'), PDFNumber.of(0));
    const bytes = await src.save();
    const reordered = await load(await applyPagePlan(bytes, planReverse(3)));
    expect(reordered.catalog.has(N('StructTreeRoot'))).toBe(true);
    const out = await applyPagePlan(bytes, planDelete(3, [2]));
    const deleted = await load(out);
    expect(deleted.catalog.has(N('StructTreeRoot'))).toBe(false);
    expect(deleted.catalog.has(N('MarkInfo'))).toBe(false);
    expect(await countOrphanPages(deleted)).toBe(0);
    expect(await bytesContain(out, 'Page 3')).toBe(false);
  });

  /** 3 pages; one article thread whose beads sit on `beadPages` (ring in that order). */
  async function threadPdf(beadPages: number[]): Promise<Uint8Array> {
    const src = await makePdfDoc({ pages: 3 });
    const ctx = src.context;
    const pages = src.getPages();
    const threadRef = ctx.nextRef();
    const beadRefs = beadPages.map(() => ctx.nextRef());
    const n = beadRefs.length;
    beadRefs.forEach((ref, i) => {
      const page = pages[beadPages[i]];
      ctx.assign(ref, ctx.obj({ Type: 'Bead', T: threadRef, P: page.ref, R: [0, 0, 100, 100], N: beadRefs[(i + 1) % n], V: beadRefs[(i + n - 1) % n] }));
      page.node.set(N('B'), ctx.obj([ref]));
    });
    ctx.assign(threadRef, ctx.obj({ Type: 'Thread', F: beadRefs[0], I: { Title: PDFString.of('Story') } }));
    src.catalog.set(N('Threads'), ctx.obj([threadRef]));
    return src.save();
  }

  it('article threads: beads on removed pages are unlinked and the ring stays closed', async () => {
    const out = await applyPagePlan(await threadPdf([0, 1, 2]), planDelete(3, [1]));
    const doc = await load(out);
    const threads = doc.catalog.lookup(N('Threads'), PDFArray);
    expect(threads.size()).toBe(1);
    const thread = threads.lookup(0, PDFDict);
    const first = thread.get(N('F')) as PDFRef;
    const b1 = doc.context.lookup(first, PDFDict);
    const second = b1.get(N('N')) as PDFRef;
    const b2 = doc.context.lookup(second, PDFDict);
    expect(second).not.toBe(first);
    expect(b2.get(N('N'))).toBe(first);
    expect(b1.get(N('V'))).toBe(second);
    expect(b2.get(N('V'))).toBe(first);
    const [p1, p2] = doc.getPages();
    expect(b1.get(N('P'))).toBe(p1.ref);
    expect(b2.get(N('P'))).toBe(p2.ref);
    expect(p1.node.lookup(N('B'), PDFArray).asArray()).toEqual([first]);
    expect(await countOrphanPages(doc)).toBe(0);
    // every bead removed -> thread removed
    const none = await load(await applyPagePlan(await threadPdf([0, 1]), planKeep([2])));
    expect(none.catalog.has(N('Threads'))).toBe(false);
    expect(await countOrphanPages(none)).toBe(0);
  });

  it('a widget-less (data-only) field survives a delete', async () => {
    const src = await makePdfDoc({ pages: 2 });
    const form = src.getForm();
    form.createTextField('visible').addToPage(src.getPage(0), { x: 50, y: 500, width: 100, height: 20 });
    const hidden = form.createTextField('calc');
    hidden.setText('42');
    const out = await applyPagePlan(await src.save(), planDelete(2, [1]));
    const names = (await load(out)).getForm().getFields().map((f) => f.getName()).sort();
    expect(names).toEqual(['calc', 'visible']);
  });
});

describe('validation and plan builders', () => {
  it('rejects empty plans, out-of-range sources and bad blank sizes', async () => {
    const doc = await load(await makePdf({ pages: 2 }));
    expect(() => rearrangePages(doc, [])).toThrow(/at least one page/);
    expect(() => rearrangePages(doc, [{ source: 2 }])).toThrow(/out of range/);
    expect(() => rearrangePages(doc, [{ source: -1 }])).toThrow(/out of range/);
    expect(() => rearrangePages(doc, [{ blank: { width: 0, height: 10 } }])).toThrow(/blank/);
    expect(doc.getPageCount()).toBe(2);
  });

  it('builders produce the expected plans', () => {
    expect(planKeep([2, 0])).toEqual([{ source: 2 }, { source: 0 }]);
    expect(planIdentity(3)).toEqual([{ source: 0 }, { source: 1 }, { source: 2 }]);
    expect(planDelete(4, [0, 2])).toEqual([{ source: 1 }, { source: 3 }]);
    expect(planReverse(3)).toEqual([{ source: 2 }, { source: 1 }, { source: 0 }]);
    expect(planDuplicate(3, [1], 2)).toEqual([{ source: 0 }, { source: 1 }, { source: 1 }, { source: 1 }, { source: 2 }]);
    expect(planInsertBlank(2, 2, 1, { width: 1, height: 2 })).toEqual([{ source: 0 }, { source: 1 }, { blank: { width: 1, height: 2 } }]);
    expect(planInsertBlank(2, 0, 1, { width: 1, height: 2 })).toEqual([{ blank: { width: 1, height: 2 } }, { source: 0 }, { source: 1 }]);
    expect(isIdentityPlan(planIdentity(3), 3)).toBe(true);
    expect(isIdentityPlan(planReverse(3), 3)).toBe(false);
    expect(isIdentityPlan(planIdentity(2), 3)).toBe(false);
  });

  it('extractPagesToNewDocument: several parts from the same bytes are independent and complete', async () => {
    const src = await makeInternalLinkPdf('dest');
    const part1 = await (await extractPagesToNewDocument(src, [0, 1])).save();
    const part2 = await (await extractPagesToNewDocument(src, [2])).save();
    const part3 = await (await extractPagesToNewDocument(src, [0, 2])).save();
    expect(await pageTexts(part1)).toEqual(['Contents', 'Public2']);
    expect(await bytesContain(part1, 'SECRETPAGE')).toBe(false);
    expect(await pageTexts(part2)).toEqual(['SECRETPAGE']);
    expect(await pageTexts(part3)).toEqual(['Contents', 'SECRETPAGE']);
    expect(linkTarget(await load(part3), 0)).toBe(1);
  });

  it('the output of every operation reloads with pdf-lib (sanity across saves)', async () => {
    const src = await makeOutlinePdf(BOOK, { pages: 5, title: 'T' });
    const out = await applyPagePlan(src, [{ source: 4 }, { source: 4 }, { blank: { width: 200, height: 200 } }, { source: 0 }]);
    const doc = await load(out);
    expect(doc.getPageCount()).toBe(4);
    expect(doc.getTitle()).toBe('T');
    expect(await pageTexts(out)).toEqual(['Page 5', 'Page 5', '', 'Page 1']);
    // Chapter 2's own page (4th) is gone but its child 2.1 (5th page) survives -> heading without destination
    const top = walkOutline(doc);
    expect(top.map((n) => [n.title, n.page])).toEqual([
      ['Intro', 3],
      ['Chapter 2', null],
      ['End', 0],
    ]);
    expect(top[1].kids.map((k) => [k.title, k.page])).toEqual([['2.1', 0]]);
    expect(await countOrphanPages(doc)).toBe(0);
  });
});
