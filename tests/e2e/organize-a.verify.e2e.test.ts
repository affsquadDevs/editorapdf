/**
 * Adversarial verifier for the organize-a audit - browser level.
 *
 * Every test goes through the REAL tool page and encodes the EXPECTED behaviour; the non-guard tests failed
 * before the fix and are its regression tests. They deliberately use inputs the auditor did not use:
 *   - a form with ordinary dotted field names (no link, no radio group) for the privacy leak,
 *   - a PDF printed by Chrome itself (named destinations in the catalog /Dests dictionary) for the
 *     internal-link finding - the auditor's fixtures only use explicit [pageRef /Fit] destinations.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser } from 'playwright-core';
import { PDFDocument, PDFName, PDFDict, PDFArray, PDFRef, PDFPageLeaf } from 'pdf-lib';
import { launchBrowser } from '../helpers/browser';
import { makePdfDoc, pageTexts } from '../helpers/fixtures';
import { openSession, pdfUpload, waitForPageGrid, clickPages } from './organize-a.helpers';

let browser: Browser;
beforeAll(async () => { browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); });

/** Fields "applicant.name" (page 1) and "applicant.diagnosis" (page 2, filled in) under one parent node. */
async function hierarchicalForm(): Promise<Uint8Array> {
  const doc = await makePdfDoc({ pages: 2, label: (n) => (n === 2 ? 'TOPSECRET' : 'Open1') });
  const form = doc.getForm();
  form.createTextField('applicant.name').addToPage(doc.getPage(0), { x: 50, y: 600, width: 200, height: 20 });
  const diag = form.createTextField('applicant.diagnosis');
  diag.setText('FIELDSECRETVALUE');
  diag.addToPage(doc.getPage(1), { x: 50, y: 600, width: 200, height: 20 });
  return doc.save();
}

/** Re-attach every /Page object that is not in the page tree and read the text of all pages. */
async function recover(bytes: Uint8Array): Promise<string[]> {
  const doc = await PDFDocument.load(bytes);
  const inTree = new Set(doc.getPages().map((p) => p.ref));
  const pagesRef = doc.catalog.get(PDFName.of('Pages')) as PDFRef;
  const pagesDict = doc.context.lookup(pagesRef, PDFDict);
  const kids = pagesDict.lookup(PDFName.of('Kids'), PDFArray);
  for (const [ref, obj] of doc.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFPageLeaf) || inTree.has(ref)) continue;
    obj.set(PDFName.of('Parent'), pagesRef);
    obj.delete(PDFName.of('Annots'));
    kids.push(ref);
  }
  pagesDict.set(PDFName.of('Count'), doc.context.obj(kids.size()));
  return pageTexts(await doc.save());
}

function fieldValues(doc: PDFDocument): string[] {
  const out: string[] = [];
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFDict)) continue;
    const v: any = obj.get(PDFName.of('V'));
    if (v?.decodeText) out.push(v.decodeText());
  }
  return out;
}

/** A PDF produced by Chrome's own "Save as PDF": TOC page with <a href="#id"> links -> named destinations. */
async function chromePrintedToc(): Promise<Uint8Array> {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.setContent(`<html><body style="font-family:Arial">
    <h1>Contents</h1><p><a href="#ch1">Chapter one</a></p><p><a href="#ch2">Chapter two</a></p>
    <div style="page-break-before:always"><h1 id="ch1">Chapter one</h1><p>CHONE</p></div>
    <div style="page-break-before:always"><h1 id="ch2">Chapter two</h1><p>CHTWO</p></div>
  </body></html>`);
  const pdf = await page.pdf({ format: 'A4' });
  await ctx.close();
  return new Uint8Array(pdf);
}

/** For every link on page 1: the 0-based output page pdf.js (= Firefox, this app's viewer) navigates to, or null. */
async function resolvedLinkTargets(bytes: Uint8Array): Promise<Array<number | null>> {
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.js');
  const lib = pdfjs.getDocument ? pdfjs : pdfjs.default;
  const pdf = await lib.getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
  const links = (await (await pdf.getPage(1)).getAnnotations()).filter((a: any) => a.subtype === 'Link');
  const out: Array<number | null> = [];
  for (const a of links) {
    const dest = typeof a.dest === 'string' ? await pdf.getDestination(a.dest) : a.dest;
    out.push(dest ? await pdf.getPageIndex(dest[0]).catch(() => null) : null);
  }
  await pdf.destroy();
  return out;
}

describe('organize-a verifier (browser)', () => {
  it('privacy (forms): extracting page 1 of an ordinary two-page form through the UI ships neither page 2 nor the value typed on it', async () => {
    const s = await openSession(browser, 'extract-pages');
    await s.upload([pdfUpload('application.pdf', await hierarchicalForm())]);
    await waitForPageGrid(s.page, 2);
    await clickPages(s.page, [1]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const [file] = await s.download();
    expect(await pageTexts(file.bytes)).toEqual(['Open1']); // what every viewer shows
    expect((await recover(file.bytes)).join(' ')).not.toContain('TOPSECRET');
    expect(fieldValues(await PDFDocument.load(file.bytes))).not.toContain('FIELDSECRETVALUE');
    await s.close();
  });

  it('guard: the Chrome-printed fixture really has working named-destination links', async () => {
    expect(await resolvedLinkTargets(await chromePrintedToc())).toEqual([1, 2]);
  });

  it('links (named destinations): deleting page 2 of a Chrome-printed PDF keeps the TOC link to the page that is kept', async () => {
    const s = await openSession(browser, 'delete-pages');
    await s.upload([pdfUpload('printed.pdf', await chromePrintedToc())]);
    await waitForPageGrid(s.page, 3);
    await clickPages(s.page, [2]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const [file] = await s.download();
    const texts = await pageTexts(file.bytes);
    expect(texts.length).toBe(2);
    expect(texts[1]).toContain('CHTWO');
    // link 1 pointed at the deleted page (null = removed / unresolved is fine); link 2 must reach output page 2
    const targets = await resolvedLinkTargets(file.bytes);
    expect(targets[targets.length - 1]).toBe(1);
    await s.close();
  });
});
