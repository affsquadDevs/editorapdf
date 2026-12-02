/**
 * Adversarial verifier for the organize-a audit (merge, split, delete-pages, extract-pages).
 *
 * Independent proofs, written without the auditor's forensic()/internalLinkTarget() helpers so that a
 * bug in those helpers cannot produce a false finding. Every test encodes the EXPECTED behaviour:
 *   - "control" / "guard" tests pass today and must keep passing after the fix,
 *   - the remaining tests failed before the fix for the reason given in their name and are its regression tests.
 * (The verifier first ran all of them in inverted form to prove today's behaviour.)
 */
import { describe, it, expect } from 'vitest';
import { PDFDocument, PDFName, PDFDict, PDFArray, PDFRef, PDFPageLeaf, PDFString, PDFOperator, StandardFonts } from 'pdf-lib';
import { mergePdf } from '@/app/lib/pdf/mergePdf';
import { deletePages } from '@/app/lib/pdf/deletePages';
import { extractPages } from '@/app/lib/pdf/extractPages';
import { splitPdf, parsePageRange } from '@/app/lib/pdf/splitPdf';
import { makePdfDoc, makePdf, makeFormPdf, toFile, pageTexts } from '../helpers/fixtures';

/** Page 1 links to page 3 (TOPSECRET) with an explicit destination array; optionally the annotation has /P. */
async function tocPdf(withP: boolean): Promise<Uint8Array> {
  const doc = await makePdfDoc({ pages: 3, label: (n) => (n === 3 ? 'TOPSECRET' : `Open${n}`) });
  const ctx = doc.context;
  const p1 = doc.getPage(0);
  const link = ctx.obj({
    Type: 'Annot',
    Subtype: 'Link',
    Rect: [50, 700, 250, 720],
    Dest: [doc.getPage(2).ref, 'XYZ', 0, 800, 0],
  }) as PDFDict;
  if (withP) link.set(PDFName.of('P'), p1.ref);
  p1.node.set(PDFName.of('Annots'), ctx.obj([ctx.register(link)]));
  return doc.save();
}

/**
 * Two plain text fields "applicant.name" (page 1) and "applicant.diagnosis" (page 2). Dotted names are the
 * normal Acrobat / LiveCycle / pdf-lib convention; both fields hang under one parent node "applicant",
 * and every widget has /P -> its page. No radio group and no link is needed for the leak.
 */
async function hierarchicalForm(): Promise<Uint8Array> {
  const doc = await makePdfDoc({ pages: 2, label: (n) => (n === 2 ? 'TOPSECRET' : 'Open1') });
  const form = doc.getForm();
  form.createTextField('applicant.name').addToPage(doc.getPage(0), { x: 50, y: 600, width: 200, height: 20 });
  const diag = form.createTextField('applicant.diagnosis');
  diag.setText('FIELDSECRETVALUE');
  diag.addToPage(doc.getPage(1), { x: 50, y: 600, width: 200, height: 20 });
  return doc.save();
}

/** "Attacker": hang every /Page object that is NOT in the page tree back into the tree and read the text. */
async function recover(bytes: Uint8Array): Promise<{ orphans: number; texts: string[] }> {
  const doc = await PDFDocument.load(bytes);
  const inTree = new Set(doc.getPages().map((p) => p.ref));
  const orphans: PDFRef[] = [];
  for (const [ref, obj] of doc.context.enumerateIndirectObjects()) {
    if (obj instanceof PDFPageLeaf && !inTree.has(ref)) orphans.push(ref);
  }
  const pagesRef = doc.catalog.get(PDFName.of('Pages')) as PDFRef;
  const pagesDict = doc.context.lookup(pagesRef, PDFDict);
  const kids = pagesDict.lookup(PDFName.of('Kids'), PDFArray);
  for (const ref of orphans) {
    const leaf = doc.context.lookup(ref, PDFDict);
    leaf.set(PDFName.of('Parent'), pagesRef);
    leaf.delete(PDFName.of('Annots'));
    kids.push(ref);
  }
  pagesDict.set(PDFName.of('Count'), doc.context.obj(kids.size()));
  return { orphans: orphans.length, texts: await pageTexts(await doc.save()) };
}

function pageLeafCount(doc: PDFDocument): number {
  let n = 0;
  for (const [, obj] of doc.context.enumerateIndirectObjects()) if (obj instanceof PDFPageLeaf) n++;
  return n;
}

/** Index (in the page tree) of the page the first link on `pageIndex` points to; null = no destination left. */
function linkTarget(doc: PDFDocument, pageIndex: number): number | null {
  const annots = doc.getPage(pageIndex).node.lookupMaybe(PDFName.of('Annots'), PDFArray);
  if (!annots) return null;
  for (const a of annots.asArray()) {
    const dict = doc.context.lookupMaybe(a, PDFDict);
    if (!dict || dict.get(PDFName.of('Subtype')) !== PDFName.of('Link')) continue;
    const dest =
      dict.lookupMaybe(PDFName.of('Dest'), PDFArray) ??
      dict.lookupMaybe(PDFName.of('A'), PDFDict)?.lookupMaybe(PDFName.of('D'), PDFArray);
    if (!dest) continue;
    const target = dest.get(0);
    return doc.getPages().findIndex((p) => p.ref === target);
  }
  return null;
}

describe('privacy: a removed page must not be recoverable from the output', () => {
  it('control: plain PDF - nothing to recover (so a failure below is caused by the reference, not by this test)', async () => {
    const src = await makePdf({ pages: 3, label: (n) => (n === 3 ? 'TOPSECRET' : `Open${n}`) });
    const { orphans, texts } = await recover(await deletePages(toFile(src, 't.pdf'), '3'));
    expect(orphans).toBe(0);
    expect(texts).toEqual(['Open1', 'Open2']);
  });

  it('delete-pages: deleted page 3 cannot be recovered by re-attaching orphan page objects', async () => {
    const out = await deletePages(toFile(await tocPdf(false), 't.pdf'), '3');
    expect(await pageTexts(out)).toEqual(['Open1', 'Open2']);
    expect((await recover(out)).texts).not.toContain('TOPSECRET');
  });

  it('extract-pages: extracting page 1 only does not ship page 3', async () => {
    const out = await extractPages(toFile(await tocPdf(false), 't.pdf'), '1');
    expect((await recover(out)).texts).not.toContain('TOPSECRET');
  });

  it('split: part [1,2] does not ship page 3', async () => {
    const [part] = await splitPdf(toFile(await tocPdf(false), 't.pdf'), [[0, 1]]);
    expect((await recover(part)).texts).not.toContain('TOPSECRET');
  });

  it('delete-pages: ordinary form with dotted field names - page 2 is not recoverable through the field tree', async () => {
    const out = await deletePages(toFile(await hierarchicalForm(), 'form.pdf'), '2');
    expect(await pageTexts(out)).toEqual(['Open1']);
    expect((await recover(out)).texts.join(' ')).not.toContain('TOPSECRET');
  });

  it('delete-pages: the VALUE typed into a field that lived on the deleted page is gone as well', async () => {
    const out = await deletePages(toFile(await hierarchicalForm(), 'form.pdf'), '2');
    const doc = await PDFDocument.load(out);
    const values: string[] = [];
    for (const [, obj] of doc.context.enumerateIndirectObjects()) {
      if (!(obj instanceof PDFDict)) continue;
      const v: any = obj.get(PDFName.of('V'));
      if (v?.decodeText) values.push(v.decodeText());
    }
    expect(values).not.toContain('FIELDSECRETVALUE');
  });

  it('annotation /P does not duplicate annotated KEPT pages - the file contains exactly the visible pages', async () => {
    const doc = await PDFDocument.load(await deletePages(toFile(await tocPdf(true), 't.pdf'), '2'));
    expect(doc.getPageCount()).toBe(2);
    expect(pageLeafCount(doc)).toBe(2); // today: 4 (orphan copy of page 1 via /P + orphan copy of page 3 via /Dest)
  });
});

describe('internal links', () => {
  it('delete-pages: link 1 -> 3 points at the 2nd output page after page 2 was deleted (checked with pdf.js, the viewer engine of Firefox and of this app)', async () => {
    const out = await deletePages(toFile(await tocPdf(false), 't.pdf'), '2');
    expect(linkTarget(await PDFDocument.load(out), 0)).toBe(1);
    const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.js');
    const lib = pdfjs.getDocument ? pdfjs : pdfjs.default;
    const pdf = await lib.getDocument({ data: new Uint8Array(out), verbosity: 0 }).promise;
    const [a] = (await (await pdf.getPage(1)).getAnnotations()).filter((x: any) => x.subtype === 'Link');
    // today the orphan has no /Parent, pdf.js "resolves" it to index 0: the link jumps to page 1 (itself)
    const resolved = await pdf.getPageIndex(a.dest[0]).catch(() => 'rejected');
    await pdf.destroy();
    expect(resolved).toBe(1);
  });

  it('split: building part 1 does not break the links of part 2 (parts are independent of each other)', async () => {
    const [part1, part2] = await splitPdf(toFile(await tocPdf(true), 't.pdf'), [[0, 1], [0, 2]]);
    // part 1 does not contain the target page: the link must not reference a page outside the tree
    expect(linkTarget(await PDFDocument.load(part1), 0)).not.toBe(-1);
    expect((await recover(part1)).texts).not.toContain('TOPSECRET');
    // part 2 contains source pages 1 and 3: the link must work and point at output page 2
    expect(linkTarget(await PDFDocument.load(part2), 0)).toBe(1);
    expect(await pageTexts(part2)).toEqual(['Open1', 'TOPSECRET']);
  });
});

describe('forms', () => {
  it('delete-pages: pdf.js (Chrome/Firefox form filling, this app\'s own form tools) still sees every field after deleting an unrelated page', async () => {
    const src = await makeFormPdf();
    const out = await deletePages(toFile(src, 'f.pdf'), '2');
    const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.js');
    const lib = pdfjs.getDocument ? pdfjs : pdfjs.default;
    // pdf.js lists the non-terminal "applicant" node as well; the output must report exactly what the source does.
    const fieldKeys = async (bytes: Uint8Array) => {
      const pdf = await lib.getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
      const fields = await pdf.getFieldObjects();
      const widgets = (await (await pdf.getPage(1)).getAnnotations()).filter((a: any) => a.subtype === 'Widget');
      await pdf.destroy();
      return { keys: Object.keys(fields ?? {}).sort(), widgets: widgets.length };
    };
    const before = await fieldKeys(src);
    const after = await fieldKeys(out);
    expect(after.widgets).toBe(3); // guard: the widgets themselves are (and stay) there
    expect(before.keys).toEqual(expect.arrayContaining(['applicant.agree', 'applicant.country', 'applicant.name']));
    expect(after.keys).toEqual(before.keys);
  });
});

describe('parsePageRange - contract the fix must keep / introduce', () => {
  it('guard: a range that STARTS inside the document and ends past it stays clamped ("3-99" of 5 => 3..5); other groups\' tests rely on it', () => {
    expect(parsePageRange('3-99', 5)).toEqual([2, 3, 4]);
  });

  it('a single page / range start outside the document is rejected (message /range|page/i) or ignored - never substituted by page 1 / the last page', () => {
    const allowed: Record<string, number[]> = { '7': [], '0': [], '2, 99': [1], '10-20': [] };
    for (const [input, ifNotThrowing] of Object.entries(allowed)) {
      let result: number[] | null = null;
      try {
        result = parsePageRange(input, 5);
      } catch (e) {
        expect(String(e), input).toMatch(/range|page/i);
        continue;
      }
      expect(result, input).toEqual(ifNotThrowing);
    }
  });
});

/**
 * Second verifier pass: two document-level structures the auditor's findings (and suggested fix) do not cover.
 */

/** Link on page 1 -> NAMED destination "ch3" (catalog /Dests), the form Chrome "Save as PDF" and LaTeX write. */
async function namedDestPdf(): Promise<Uint8Array> {
  const doc = await makePdfDoc({ pages: 3, label: (n) => `N${n}` });
  const ctx = doc.context;
  doc.catalog.set(PDFName.of('Dests'), ctx.obj({ ch3: [doc.getPage(2).ref, 'XYZ', 0, 800, 0] }));
  const link = ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [50, 700, 250, 720], Dest: 'ch3' });
  doc.getPage(0).node.set(PDFName.of('Annots'), ctx.obj([ctx.register(link)]));
  return doc.save();
}

/** Output page index pdf.js navigates to for the first link on page 1 (null = dead link). */
async function pdfjsLinkTarget(bytes: Uint8Array): Promise<number | null> {
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.js');
  const lib = pdfjs.getDocument ? pdfjs : pdfjs.default;
  const pdf = await lib.getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
  const [a] = (await (await pdf.getPage(1)).getAnnotations()).filter((x: any) => x.subtype === 'Link');
  let out: number | null = null;
  if (a?.dest) {
    const dest = typeof a.dest === 'string' ? await pdf.getDestination(a.dest) : a.dest;
    out = dest ? await pdf.getPageIndex(dest[0]).catch(() => null) : null;
  }
  await pdf.destroy();
  return out;
}

/** Two pages; "HIDDENLAYERTEXT" sits in an optional-content group that is OFF by default (a hidden layer). */
async function hiddenLayerPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const ctx = doc.context;
  const ocg = ctx.register(ctx.obj({ Type: 'OCG', Name: PDFString.of('Internal notes') }));
  doc.catalog.set(PDFName.of('OCProperties'), ctx.obj({ OCGs: [ocg], D: { OFF: [ocg], Order: [ocg] } }));
  for (let i = 0; i < 2; i++) {
    const page = doc.addPage([400, 400]);
    page.drawText(`Visible${i + 1}`, { x: 40, y: 300, size: 20, font });
    page.pushOperators(PDFOperator.of('BDC' as any, [PDFName.of('OC'), PDFName.of('MC0')]));
    page.drawText('HIDDENLAYERTEXT', { x: 40, y: 200, size: 20, font });
    page.pushOperators(PDFOperator.of('EMC' as any));
    page.node.Resources()!.set(PDFName.of('Properties'), ctx.obj({ MC0: ocg }));
  }
  return doc.save();
}

/** Would pdf.js (Firefox, this app's own viewer) paint the marked-content section of page 1? */
async function hiddenLayerIsPainted(bytes: Uint8Array): Promise<boolean> {
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.js');
  const lib = pdfjs.getDocument ? pdfjs : pdfjs.default;
  const pdf = await lib.getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
  const occ = await pdf.getOptionalContentConfig();
  const ops = await (await pdf.getPage(1)).getOperatorList();
  const idx = ops.fnArray.findIndex((fn: number) => fn === lib.OPS.beginMarkedContentProps);
  const painted = idx < 0 ? false : occ.isVisible(ops.argsArray[idx][1]);
  await pdf.destroy();
  return painted;
}

describe('verifier pass 2: named destinations and optional-content layers', () => {
  it('guard: fixtures behave as described before any tool touches them', async () => {
    expect(await pdfjsLinkTarget(await namedDestPdf())).toBe(2);
    expect(await hiddenLayerIsPainted(await hiddenLayerPdf())).toBe(false);
  });

  it('delete-pages: a link with a NAMED destination (Chrome / LaTeX PDFs) keeps working after deleting an unrelated page', async () => {
    const out = await deletePages(toFile(await namedDestPdf(), 'n.pdf'), '2');
    expect(await pdfjsLinkTarget(out)).toBe(1);
  });

  it('merge: the same named-destination link keeps working after merging', async () => {
    const out = await mergePdf([toFile(await makePdf({ pages: 1 }), 'cover.pdf'), toFile(await namedDestPdf(), 'n.pdf')]);
    const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.js');
    const lib = pdfjs.getDocument ? pdfjs : pdfjs.default;
    const pdf = await lib.getDocument({ data: new Uint8Array(out), verbosity: 0 }).promise;
    const [a] = (await (await pdf.getPage(2)).getAnnotations()).filter((x: any) => x.subtype === 'Link');
    const dest = typeof a.dest === 'string' ? await pdf.getDestination(a.dest) : a.dest;
    const target = dest ? await pdf.getPageIndex(dest[0]).catch(() => null) : null;
    await pdf.destroy();
    expect(target).toBe(3);
  });

  it('delete-pages / extract-pages / split / merge: a layer that is hidden in the source stays hidden in the output (catalog /OCProperties is kept)', async () => {
    const src = await hiddenLayerPdf();
    const painted = {
      'delete-pages': await hiddenLayerIsPainted(await deletePages(toFile(src, 'l.pdf'), '2')),
      'extract-pages': await hiddenLayerIsPainted(await extractPages(toFile(src, 'l.pdf'), '1')),
      split: await hiddenLayerIsPainted((await splitPdf(toFile(src, 'l.pdf'), [[0]]))[0]),
      merge: await hiddenLayerIsPainted(await mergePdf([toFile(src, 'l.pdf'), toFile(await makePdf({ pages: 1 }), 'x.pdf')])),
    };
    expect(painted).toEqual({ 'delete-pages': false, 'extract-pages': false, split: false, merge: false });
  });
});
