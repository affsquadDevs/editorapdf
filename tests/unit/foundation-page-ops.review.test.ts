/**
 * Adversarial review of app/lib/pdf/pageOps.ts: odd-but-real inputs (broken page trees, inherited
 * attributes, everything-indirect objects, junk /Annots entries, widgets without /P, integer page
 * destinations, multi-level name trees), consumer-style call sequences, and performance sanity.
 */
import { describe, it, expect } from 'vitest';
import {
  PDFDocument,
  PDFName,
  PDFDict,
  PDFArray,
  PDFRef,
  PDFNumber,
  PDFNull,
  PDFString,
  PDFPageLeaf,
  PDFPageTree,
  StandardFonts,
} from 'pdf-lib';
import {
  rearrangePages,
  pruneUnreachableObjects,
  extractPagesToNewDocument,
  applyPagePlan,
  mergeDocuments,
  countOrphanPages,
  planKeep,
  planIdentity,
  planDelete,
  planReverse,
  planDuplicate,
  planInsertBlank,
  blankPageLike,
} from '@/app/lib/pdf/pageOps';
import { makePdfDoc, makePdf, makeFormPdf, makeOffsetBoxPdf, pageTexts } from '../helpers/fixtures';
import { makeInternalLinkPdf } from './organize-a.helpers';

const N = (s: string) => PDFName.of(s);

async function load(bytes: Uint8Array): Promise<PDFDocument> {
  return PDFDocument.load(bytes, { updateMetadata: false });
}

/** Output index of the page the first Link on `pageIndex` points to; -1 = orphan target, null = no link. */
function linkTarget(doc: PDFDocument, pageIndex: number): number | null {
  const pages = doc.getPages();
  const annots = pages[pageIndex].node.Annots();
  if (!annots) return null;
  for (const entry of annots.asArray()) {
    const dict = doc.context.lookup(entry);
    if (!(dict instanceof PDFDict) || dict.get(N('Subtype')) !== N('Link')) continue;
    const dest =
      dict.lookupMaybe(N('Dest'), PDFArray) ?? dict.lookupMaybe(N('A'), PDFDict)?.lookupMaybe(N('D'), PDFArray);
    if (!dest) continue;
    const target = dest.get(0);
    if (!(target instanceof PDFRef)) return -1;
    return pages.findIndex((p) => p.ref === target);
  }
  return null;
}

function kidsOfRoot(doc: PDFDocument): PDFRef[] {
  return doc.catalog.Pages().Kids().asArray() as PDFRef[];
}

function pageTreeNodeCount(doc: PDFDocument): number {
  let n = 0;
  for (const [, obj] of doc.context.enumerateIndirectObjects()) if (obj instanceof PDFPageTree) n++;
  return n;
}

// ---------------------------------------------------------------------------------------------
// fixtures
// ---------------------------------------------------------------------------------------------

/** The output of the OLD duplicate tool: the same page object listed twice in /Kids. */
async function sharedKidPdf(): Promise<Uint8Array> {
  const doc = await makePdfDoc({ pages: 3, label: (n) => `S${n}` });
  const root = doc.catalog.Pages();
  const refs = doc.getPages().map((p) => p.ref);
  root.set(N('Kids'), doc.context.obj([refs[0], refs[1], refs[1], refs[2]]));
  root.set(N('Count'), PDFNumber.of(4));
  return doc.save();
}

/** Everything that can be indirect is: /Annots, the link dicts, /Rect, /Dest, /A, its /D, root /Kids. */
async function indirectPdf(): Promise<Uint8Array> {
  const doc = await makePdfDoc({ pages: 3, label: (n) => `I${n}` });
  const ctx = doc.context;
  const p = doc.getPages();
  const rect = ctx.register(ctx.obj([50, 700, 250, 720]));
  const dest = ctx.register(ctx.obj([p[2].ref, 'Fit']));
  const link1 = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: rect, Dest: dest }));
  const action = ctx.register(ctx.obj({ S: 'GoTo', D: ctx.register(ctx.obj([p[1].ref, 'Fit'])) }));
  const link2 = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: rect, A: action }));
  p[0].node.set(N('Annots'), ctx.register(ctx.obj([link1, link2])));
  const root = doc.catalog.Pages();
  root.set(N('Kids'), ctx.register(root.Kids()));
  return doc.save();
}

/**
 * root(MediaBox 300x500, Rotate 90) -> mid(Resources = shared REF, CropBox) -> [leaf1, leaf2 (own Rotate 0)]
 *                                    -> leaf3 (own MediaBox). Leaves under `mid` carry none of the inherited keys.
 */
async function nestedInheritedPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const ctx = doc.context;
  const pages = [1, 2, 3].map((n) => {
    const page = doc.addPage([300, 500]);
    page.drawText(`Nest${n}`, { x: 20, y: 400, size: 20, font });
    return page;
  });
  await doc.flush();
  const root = doc.catalog.Pages();
  const rootRef = doc.catalog.get(N('Pages')) as PDFRef;
  // Shared resources dict: the font of page 1, referenced indirectly from the intermediate node.
  const sharedResources = ctx.register(pages[0].node.Resources()!.clone(ctx));
  const midRef = ctx.nextRef();
  const mid = PDFPageTree.withContext(ctx, rootRef);
  mid.set(N('Resources'), sharedResources);
  mid.set(N('CropBox'), ctx.obj([10, 10, 290, 490]));
  ctx.assign(midRef, mid);
  for (const page of pages.slice(0, 2)) {
    page.node.delete(N('Resources'));
    page.node.delete(N('MediaBox'));
    page.node.set(N('Parent'), midRef);
    mid.Kids().push(page.ref);
  }
  pages[1].node.set(N('Rotate'), PDFNumber.of(0));
  mid.set(N('Count'), PDFNumber.of(2));
  root.set(N('Kids'), ctx.obj([midRef, pages[2].ref]));
  root.set(N('Count'), PDFNumber.of(3));
  root.set(N('MediaBox'), ctx.obj([0, 0, 300, 500]));
  root.set(N('Rotate'), PDFNumber.of(90));
  return doc.save({ updateFieldAppearances: false });
}

/** Four pages, named destinations in a two-level /Names tree (kid A: pages 1-2, kid B: pages 3-4). */
async function kidsNameTreePdf(): Promise<Uint8Array> {
  const doc = await makePdfDoc({ pages: 4, label: (n) => `K${n}` });
  const ctx = doc.context;
  const p = doc.getPages();
  const kidA = ctx.register(
    ctx.obj({
      Limits: [PDFString.of('a1'), PDFString.of('a2')],
      Names: [PDFString.of('a1'), [p[0].ref, 'Fit'], PDFString.of('a2'), [p[1].ref, 'Fit']],
    }),
  );
  const kidB = ctx.register(
    ctx.obj({
      Limits: [PDFString.of('b1'), PDFString.of('b2')],
      Names: [PDFString.of('b1'), [p[2].ref, 'Fit'], PDFString.of('b2'), [p[3].ref, 'Fit']],
    }),
  );
  // /Names and /Dests themselves indirect, like most producers write them.
  doc.catalog.set(N('Names'), ctx.register(ctx.obj({ Dests: ctx.register(ctx.obj({ Kids: [kidA, kidB] })) })));
  const toB1 = ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [0, 0, 10, 10], Dest: PDFString.of('b1') });
  const toA2 = ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [0, 0, 10, 10], Dest: PDFString.of('a2') });
  p[0].node.set(N('Annots'), ctx.obj([ctx.register(toB1), ctx.register(toA2)]));
  return doc.save();
}

// ---------------------------------------------------------------------------------------------
// broken / odd page trees
// ---------------------------------------------------------------------------------------------

describe('page trees other producers (and our old tools) write', () => {
  it('a page object listed twice in /Kids comes out as two independent page objects', async () => {
    const src = await load(await sharedKidPdf());
    expect(src.getPageCount()).toBe(4);
    const out = await applyPagePlan(await sharedKidPdf(), planIdentity(4));
    const doc = await load(out);
    const kids = kidsOfRoot(doc);
    expect(kids).toHaveLength(4);
    expect(new Set(kids).size).toBe(4);
    expect(await pageTexts(out)).toEqual(['S1', 'S2', 'S2', 'S3']);
    expect(await countOrphanPages(out)).toBe(0);

    // dropping one of the two slots keeps the page (it is still in the plan), nothing is "removed"
    const kept = await load(await applyPagePlan(await sharedKidPdf(), planKeep([0, 1, 3])));
    expect(kept.getPageCount()).toBe(3);
    expect(new Set(kidsOfRoot(kept)).size).toBe(3);
    expect(await pageTexts(await kept.save())).toEqual(['S1', 'S2', 'S3']);
  });

  it('reports removed pages by object, not by slot, for such an input', async () => {
    const doc = await load(await sharedKidPdf());
    const report = rearrangePages(doc, planKeep([0, 3]));
    expect(report.removed).toBe(1);
    expect(report.duplicated).toBe(0);
    pruneUnreachableObjects(doc);
    expect(await pageTexts(await doc.save())).toEqual(['S1', 'S3']);
  });

  it('three-level tree with a shared indirect /Resources and root-level MediaBox + Rotate is flattened faithfully', async () => {
    const bytes = await nestedInheritedPdf();
    const before = await load(bytes);
    expect(before.getPages().map((p) => p.getRotation().angle)).toEqual([90, 0, 90]);

    const out = await applyPagePlan(bytes, planDelete(3, [1]));
    const doc = await load(out);
    expect(pageTreeNodeCount(doc)).toBe(1);
    expect(kidsOfRoot(doc).every((ref) => doc.context.lookup(ref) instanceof PDFPageLeaf)).toBe(true);
    const [p1, p3] = doc.getPages();
    expect(p1.getRotation().angle).toBe(90);
    expect(p1.getSize()).toEqual({ width: 300, height: 500 });
    expect(p1.getCropBox()).toEqual({ x: 10, y: 10, width: 280, height: 480 });
    expect(p1.node.get(N('Resources'))).toBeInstanceOf(PDFRef);
    expect(p3.getRotation().angle).toBe(90);
    expect(p3.getCropBox()).toEqual({ x: 0, y: 0, width: 300, height: 500 });
    for (const node of [doc.catalog.Pages()]) for (const key of ['MediaBox', 'Rotate', 'CropBox', 'Resources']) expect(node.has(N(key))).toBe(false);
    expect(await pageTexts(out)).toEqual(['Nest1', 'Nest3']);
    expect(await countOrphanPages(out)).toBe(0);
  });

  it('a duplicate of a leaf that inherited everything renders like the original', async () => {
    const out = await applyPagePlan(await nestedInheritedPdf(), planDuplicate(3, [0]));
    const doc = await load(out);
    const [a, b] = doc.getPages();
    expect(a.ref).not.toBe(b.ref);
    expect(b.getRotation().angle).toBe(90);
    expect(b.getCropBox()).toEqual(a.getCropBox());
    expect(await pageTexts(out)).toEqual(['Nest1', 'Nest1', 'Nest2', 'Nest3']);
  });

  it('offset MediaBox + CropBox + rotation survive a reverse untouched', async () => {
    const src = await load(await makeOffsetBoxPdf());
    src.getPage(1).setRotation({ type: 'degrees', angle: 270 } as any);
    const bytes = await src.save();
    const before = (await load(bytes)).getPages().map((p) => [p.getMediaBox(), p.getCropBox(), p.getRotation().angle]);
    const after = (await load(await applyPagePlan(bytes, planReverse(2)))).getPages().map((p) => [p.getMediaBox(), p.getCropBox(), p.getRotation().angle]);
    expect(after).toEqual([before[1], before[0]]);
  });
});

// ---------------------------------------------------------------------------------------------
// indirect objects and junk inside pages
// ---------------------------------------------------------------------------------------------

describe('indirect objects and junk entries', () => {
  it('everything-indirect link machinery: dead link removed, live GoTo kept, duplicate copies both', async () => {
    const out = await applyPagePlan(await indirectPdf(), planDelete(3, [2]));
    const doc = await load(out);
    const annots = doc.getPage(0).node.Annots()!;
    expect(annots.size()).toBe(1);
    expect(linkTarget(doc, 0)).toBe(1);
    expect(await pageTexts(out)).toEqual(['I1', 'I2']);

    const dup = await applyPagePlan(await indirectPdf(), planDuplicate(3, [0]));
    const dd = await load(dup);
    expect(dd.getPage(0).node.Annots()!.size()).toBe(2);
    expect(dd.getPage(1).node.Annots()!.size()).toBe(2);
    expect(linkTarget(dd, 0)).toBe(3);
    expect(linkTarget(dd, 1)).toBe(3);
    const copied = dd.getPage(1).node.Annots()!.asArray();
    const original = dd.getPage(0).node.Annots()!.asArray();
    expect(copied.some((r) => original.includes(r))).toBe(false);
  });

  it('null / number / direct-dict entries in /Annots and an integer page destination do not crash anything', async () => {
    const doc = await makePdfDoc({ pages: 3 });
    const ctx = doc.context;
    const p = doc.getPages();
    const intDest = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [0, 0, 10, 10], Dest: [2, 'Fit'] }));
    p[0].node.set(
      N('Annots'),
      ctx.obj([intDest, PDFNull, PDFNumber.of(5), ctx.obj({ Type: 'Annot', Subtype: 'Square', Rect: [0, 0, 5, 5] })]),
    );
    // the same annotation object also listed on the page that will be removed
    p[2].node.set(N('Annots'), ctx.obj([intDest]));
    doc.catalog.set(N('Outlines'), ctx.obj({ Type: 'Outlines' }));
    const bytes = await doc.save();

    const out = await applyPagePlan(bytes, planDelete(3, [2]));
    const od = await load(out);
    expect(od.getPage(0).node.Annots()!.size()).toBe(4);
    expect(od.catalog.has(N('Outlines'))).toBe(false);
    expect(await pageTexts(out)).toEqual(['Page 1', 'Page 2']);

    const dup = await applyPagePlan(bytes, planDuplicate(3, [0]));
    const dd = await load(dup);
    expect(dd.getPage(1).node.Annots()!.size()).toBe(2);
    expect(await countOrphanPages(dup)).toBe(0);
  });

  it('two-level /Names /Dests tree (indirect /Names and /Dests): kid nodes emptied by a delete are dropped', async () => {
    const out = await applyPagePlan(await kidsNameTreePdf(), planKeep([0, 1]));
    const od = await load(out);
    const tree = od.catalog.lookup(N('Names'), PDFDict).lookup(N('Dests'), PDFDict);
    expect(tree.lookup(N('Kids'), PDFArray).size()).toBe(1);
    const limits = tree.lookup(N('Limits'), PDFArray).asArray().map((s) => (s as PDFString).decodeText());
    expect(limits).toEqual(['a1', 'a2']);
    expect(od.getPage(0).node.Annots()!.size()).toBe(1); // the b1 link died, a2 lives

    const one = await load(await applyPagePlan(await kidsNameTreePdf(), planKeep([0])));
    const tree1 = one.catalog.lookup(N('Names'), PDFDict).lookup(N('Dests'), PDFDict);
    expect(tree1.lookup(N('Limits'), PDFArray).asArray().map((s) => (s as PDFString).decodeText())).toEqual(['a1', 'a1']);
    expect(one.getPage(0).node.Annots()!.size()).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------
// forms written by other producers
// ---------------------------------------------------------------------------------------------

describe('forms whose widgets have no or wrong /P', () => {
  it('widgets without /P are still recognised through /Annots and survive', async () => {
    const doc = await load(await makeFormPdf());
    for (const e of doc.getPage(0).node.Annots()!.asArray()) doc.context.lookup(e, PDFDict).delete(N('P'));
    const out = await applyPagePlan(await doc.save(), planDelete(2, [1]));
    const od = await load(out);
    expect(od.getForm().getFields().map((f) => f.getName()).sort()).toEqual(['applicant.agree', 'applicant.country', 'applicant.name']);
    expect(od.getForm().getTextField('applicant.name').getText()).toBe('Jane Doe');
  });

  it('widgets whose /P points at the removed page but that sit on a kept page are re-pointed, not dropped', async () => {
    const doc = await load(await makeFormPdf());
    for (const e of doc.getPage(0).node.Annots()!.asArray()) doc.context.lookup(e, PDFDict).set(N('P'), doc.getPage(1).ref);
    const out = await applyPagePlan(await doc.save(), planDelete(2, [1]));
    const od = await load(out);
    const pageRef = od.getPage(0).ref;
    for (const e of od.getPage(0).node.Annots()!.asArray()) expect(od.context.lookup(e, PDFDict).get(N('P'))).toBe(pageRef);
    expect(od.getForm().getFields()).toHaveLength(3);
    expect(await countOrphanPages(od)).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------
// consumer call sequences
// ---------------------------------------------------------------------------------------------

describe('call sequences the tool libs will use', () => {
  it('1-page document: empty plan rejected, duplicate works, blank-only plan removes the page', async () => {
    const one = await makePdf({ pages: 1, label: () => 'ONLY' });
    expect(planDelete(1, [0])).toEqual([]);
    await expect(applyPagePlan(one, planDelete(1, [0]))).rejects.toThrow(/at least one page/);
    await expect(extractPagesToNewDocument(one, [])).rejects.toThrow(/at least one page/);
    await expect(applyPagePlan(one, planKeep([1]))).rejects.toThrow(/out of range/);
    await expect(applyPagePlan(one, planKeep([-1]))).rejects.toThrow(/out of range/);
    await expect(applyPagePlan(one, planKeep([0.5]))).rejects.toThrow(/out of range/);

    expect(await pageTexts(await applyPagePlan(one, planDuplicate(1, [0], 2)))).toEqual(['ONLY', 'ONLY', 'ONLY']);

    const blankOnly = await applyPagePlan(one, [{ blank: { width: 100, height: 200 } }]);
    const bd = await load(blankOnly);
    expect(bd.getPageCount()).toBe(1);
    expect(bd.getPage(0).getSize()).toEqual({ width: 100, height: 200 });
    expect(Buffer.from(blankOnly).toString('latin1')).not.toContain('ONLY');
    expect(await pageTexts(blankOnly)).toEqual(['']);
  });

  it('accepts ArrayBuffer, Node Buffer and Uint8Array input alike', async () => {
    const bytes = await makePdf({ pages: 2 });
    const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    expect(await pageTexts(await applyPagePlan(ab, planReverse(2)))).toEqual(['Page 2', 'Page 1']);
    expect(await pageTexts(await applyPagePlan(Buffer.from(bytes), planReverse(2)))).toEqual(['Page 2', 'Page 1']);
    expect(await countOrphanPages(ab)).toBe(0);
    const merged = await mergeDocuments([ab, Buffer.from(bytes)]);
    expect(merged.getPageCount()).toBe(4);
  });

  it('several rearrangePages calls on one document, then addPage, then save', async () => {
    const doc = await load(await makeFormPdf());
    expect(doc.getForm().getFields()).toHaveLength(3); // consumers may validate the form first
    rearrangePages(doc, planDelete(2, [1]));
    expect(doc.getPageCount()).toBe(1);
    rearrangePages(doc, [{ source: 0 }, { source: 0 }]);
    expect(doc.getPageCount()).toBe(2);
    doc.addPage([200, 200]);
    expect(doc.getPageCount()).toBe(3);
    pruneUnreachableObjects(doc);
    const out = await doc.save();
    const od = await load(out);
    expect(await pageTexts(out)).toEqual(['Page 1', 'Page 1', '']);
    expect(od.getForm().getFields().map((f) => f.getName()).sort()).toEqual([
      'applicant.agree',
      'applicant.agree_2',
      'applicant.country',
      'applicant.country_2',
      'applicant.name',
      'applicant.name_2',
    ]);
    expect(await countOrphanPages(od)).toBe(0);
  });

  it('a font embedded before the prune can still be drawn with afterwards', async () => {
    const doc = await load(await makePdf({ pages: 2 }));
    const font = await doc.embedFont(StandardFonts.Courier);
    rearrangePages(doc, planDelete(2, [0]));
    pruneUnreachableObjects(doc);
    doc.getPage(0).drawText('LATEDRAW', { x: 50, y: 50, size: 20, font });
    expect(await pageTexts(await doc.save())).toEqual(['Page 2 LATEDRAW']);
  });

  it('planInsertBlank clamps the position and blankPageLike follows CropBox + rotation', async () => {
    const src = await load(await makeOffsetBoxPdf());
    src.getPage(0).setRotation({ type: 'degrees', angle: 90 } as any);
    const spec = blankPageLike(src.getPage(0));
    expect(spec).toEqual({ width: 500, height: 700, rotate: 90 });
    const bytes = await src.save();
    const plan = planInsertBlank(2, 99, 1, spec);
    expect(plan).toHaveLength(3);
    expect('blank' in plan[2]).toBe(true);
    expect(planInsertBlank(2, -5, 1, spec)[0]).toEqual({ blank: spec });
    expect(planInsertBlank(2, 1, 0, spec)).toEqual(planIdentity(2));
    const od = await load(await applyPagePlan(bytes, plan));
    expect(od.getPage(2).getSize()).toEqual({ width: 500, height: 700 });
    expect(od.getPage(2).getRotation().angle).toBe(90);
  });
});

// ---------------------------------------------------------------------------------------------
// merge
// ---------------------------------------------------------------------------------------------

describe('merge edge cases', () => {
  it('root-level /Rotate and /CropBox of the first document do not leak onto appended pages', async () => {
    const a = await makePdfDoc({ pages: 2, label: (n) => `A${n}` });
    a.catalog.Pages().set(N('Rotate'), PDFNumber.of(90));
    a.catalog.Pages().set(N('CropBox'), a.context.obj([0, 0, 400, 841.89]));
    const b = await makePdf({ pages: 1, label: () => 'B1' });
    const merged = await mergeDocuments([await a.save(), b]);
    const out = await merged.save();
    const doc = await load(out);
    expect(doc.getPages().map((p) => p.getRotation().angle)).toEqual([90, 90, 0]);
    expect(doc.getPage(2).getCropBox()).toEqual({ x: 0, y: 0, width: 595.28, height: 841.89 });
    expect(doc.getPage(0).getCropBox()).toEqual({ x: 0, y: 0, width: 400, height: 841.89 });
    expect(await pageTexts(out)).toEqual(['A1', 'A2', 'B1']);
  });

  it('nested first document: pages appended after it keep working and the tree stays consistent', async () => {
    const merged = await mergeDocuments([await nestedInheritedPdf(), await makePdf({ pages: 1, label: () => 'Tail' })]);
    const out = await merged.save();
    const doc = await load(out);
    expect(doc.getPages().map((p) => p.getRotation().angle)).toEqual([90, 0, 90, 0]);
    expect(await pageTexts(out)).toEqual(['Nest1', 'Nest2', 'Nest3', 'Tail']);
    expect(await countOrphanPages(out)).toBe(0);
  });

  it('merging a document with itself: each copy links into its own pages', async () => {
    const bytes = await makeInternalLinkPdf('dest');
    const out = await (await mergeDocuments([bytes, bytes])).save();
    const doc = await load(out);
    expect(doc.getPageCount()).toBe(6);
    expect(linkTarget(doc, 0)).toBe(2);
    expect(linkTarget(doc, 3)).toBe(5);
    expect(await countOrphanPages(doc)).toBe(0);
  });

  it('second source with widgets but no /AcroForm, and one with an empty /Fields, merge without creating junk', async () => {
    const orphan = await load(await makeFormPdf());
    orphan.catalog.delete(N('AcroForm'));
    const empty = await load(await makePdf({ pages: 1 }));
    empty.catalog.set(N('AcroForm'), empty.context.obj({ Fields: [] }));
    const merged = await mergeDocuments([await makePdf({ pages: 1 }), await orphan.save(), await empty.save()]);
    expect(merged.getPageCount()).toBe(4);
    expect(merged.catalog.has(N('AcroForm'))).toBe(false);
    expect(await countOrphanPages(await merged.save())).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------
// performance sanity
// ---------------------------------------------------------------------------------------------

describe('performance sanity', () => {
  it('1500-page document: reverse, delete half and merge with itself each finish quickly', async () => {
    const big = await makePdf({ pages: 1500 });
    let t = Date.now();
    const rev = await applyPagePlan(big, planReverse(1500));
    expect(Date.now() - t).toBeLessThan(5000);
    expect(rev.length).toBeLessThan(big.length * 1.1);
    t = Date.now();
    const del = await applyPagePlan(big, planDelete(1500, Array.from({ length: 750 }, (_, i) => i * 2)));
    expect(Date.now() - t).toBeLessThan(5000);
    expect(del.length).toBeLessThan(big.length * 0.6);
    t = Date.now();
    const merged = await (await mergeDocuments([big, big])).save();
    expect(Date.now() - t).toBeLessThan(10000);
    expect(merged.length).toBeLessThan(big.length * 2.2);
    expect((await load(merged)).getPageCount()).toBe(3000);
  });
});
