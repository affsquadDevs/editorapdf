import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser, Page } from 'playwright-core';
import { PDFDocument, PDFName, PDFDict, PDFString, StandardFonts } from 'pdf-lib';
import { launchBrowser, ToolSession } from '../helpers/browser';
import { makePdf, makePdfDoc, makeFormPdf, makeAnnotatedPdf, loadPdf, pageTexts } from '../helpers/fixtures';

let browser: Browser;
beforeAll(async () => { browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); });

/** ToolSession.open with retries: the shared test server is sometimes slow and page.goto times out. */
async function openTool(toolId: string): Promise<ToolSession> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      return await ToolSession.open(browser, toolId);
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  throw lastErr;
}

const pdf = (name: string, bytes: Uint8Array) => ({ name, mimeType: 'application/pdf', bytes });

function annotSubtypes(doc: PDFDocument, pageIndex: number): string[] {
  const annots = doc.getPage(pageIndex).node.Annots();
  if (!annots) return [];
  const out: string[] = [];
  for (let i = 0; i < annots.size(); i++) {
    const a = annots.lookupMaybe(i, PDFDict);
    const st = a?.get(PDFName.of('Subtype'));
    out.push(st ? String(st).replace('/', '') : '?');
  }
  return out;
}

/** One page with a filled text field AND a Stamp annotation that has a real appearance stream. */
async function makeFormAndStampPdf(): Promise<Uint8Array> {
  const doc = await makePdfDoc({ pages: 1 });
  const ctx = doc.context;
  const page = doc.getPage(0);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const ap = ctx.register(
    ctx.stream('BT /F1 12 Tf 2 5 Td (STAMPED) Tj ET', {
      Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 120, 20], Resources: { Font: { F1: font.ref } },
    }),
  );
  const stamp = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Stamp', Rect: [300, 600, 420, 620], F: 4, AP: { N: ap }, Contents: PDFString.of('stamp') }));
  page.node.set(PDFName.of('Annots'), ctx.obj([stamp]));
  const tf = doc.getForm().createTextField('who');
  tf.setText('Jane Doe');
  tf.addToPage(page, { x: 50, y: 400, width: 200, height: 24 });
  return doc.save();
}

/** Leaves only the checkboxes whose label is in `keep` checked. */
async function setFlattenOptions(page: Page, keep: string[]) {
  // Verifier: robust against UIs where a master checkbox ("All ...") disables / re-checks the others:
  // iterate until every checkbox has the desired state, skipping disabled boxes in each pass.
  for (let pass = 0; pass < 4; pass++) {
    const labels = page.locator('label:visible').filter({ has: page.locator('input[type="checkbox"]') });
    const n = await labels.count();
    let changed = false;
    // last label first, so a trailing master toggle such as "All Annotations" is switched off before the others
    for (let i = n - 1; i >= 0; i--) {
      const label = labels.nth(i);
      const text = ((await label.textContent()) ?? '').trim();
      const box = label.locator('input[type="checkbox"]');
      const desired = keep.includes(text);
      if ((await box.isChecked()) === desired) continue;
      if (await box.isDisabled()) continue;
      await box.setChecked(desired);
      changed = true;
    }
    if (!changed) break;
  }
}

describe('flatten tool page', () => {
  it('shows the "What to flatten" options after upload', async () => {
    const s = await openTool('flatten');
    await s.upload([pdf('form.pdf', await makeFormPdf())]);
    await s.actionButton().waitFor({ state: 'visible' });
    expect(await s.page.getByText('What to flatten', { exact: true }).count()).toBe(1);
    expect(await s.page.locator('label:visible', { hasText: /^\s*Form Fields\s*$/ }).count()).toBe(1);
    expect(await s.page.locator('label:visible', { hasText: /^\s*Annotations\s*$/ }).count()).toBe(1);
    expect(await s.actionButton().textContent()).toContain('Flatten PDF');
    await s.close();
  });

  it('a filled form comes back with no fields and with the values painted on the page', async () => {
    const s = await openTool('flatten');
    await s.upload([pdf('form.pdf', await makeFormPdf())]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(files).toHaveLength(1);
    expect(files[0].filename).toBe('form_flattened.pdf');
    const doc = await loadPdf(files[0].bytes);
    expect(doc.getPageCount()).toBe(2);
    expect(doc.getForm().getFields().map((f) => f.getName())).toEqual([]);
    expect(annotSubtypes(doc, 0).filter((t) => t === 'Widget')).toEqual([]);
    const text = (await pageTexts(files[0].bytes))[0];
    expect(text).toContain('Jane Doe');
    expect(text).toContain('Ukraine');
    expect(s.pageErrors).toEqual([]);
    await s.close();
  });

  it('annotations are flattened too ("Flatten form fields and annotations into content")', async () => {
    const s = await openTool('flatten');
    await s.upload([pdf('both.pdf', await makeFormAndStampPdf())]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    const doc = await loadPdf(files[0].bytes);
    expect(annotSubtypes(doc, 0)).not.toContain('Stamp');
    expect((await pageTexts(files[0].bytes))[0]).toContain('STAMPED');
    await s.close();
  });

  it('comments and highlights of makeAnnotatedPdf are no longer live annotations', async () => {
    const s = await openTool('flatten');
    await s.upload([pdf('annotated.pdf', await makeAnnotatedPdf())]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    const left = annotSubtypes(await loadPdf(files[0].bytes), 0);
    expect(left).not.toContain('Text');
    expect(left).not.toContain('Highlight');
    await s.close();
  });

  it('the "What to flatten" checkboxes are honoured (only "Form Fields" => annotations stay live)', async () => {
    const s = await openTool('flatten');
    await s.upload([pdf('both.pdf', await makeFormAndStampPdf())]);
    await s.actionButton().waitFor({ state: 'visible' });
    await setFlattenOptions(s.page, ['Form Fields']);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    const doc = await loadPdf(files[0].bytes);
    expect(doc.getForm().getFields()).toHaveLength(0);
    expect((await pageTexts(files[0].bytes))[0]).toContain('Jane Doe');
    expect(annotSubtypes(doc, 0)).toContain('Stamp');
    await s.close();
  });

  it('the "What to flatten" checkboxes are honoured (only "Annotations" => form stays fillable)', async () => {
    const s = await openTool('flatten');
    await s.upload([pdf('both.pdf', await makeFormAndStampPdf())]);
    await s.actionButton().waitFor({ state: 'visible' });
    await setFlattenOptions(s.page, ['Annotations']);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    const doc = await loadPdf(files[0].bytes);
    expect(doc.getForm().getFields()).toHaveLength(1);
    expect(annotSubtypes(doc, 0)).not.toContain('Stamp');
    expect((await pageTexts(files[0].bytes))[0]).toContain('STAMPED');
    await s.close();
  });

  it('a PDF without any form or annotation still completes and keeps its content', async () => {
    const s = await openTool('flatten');
    await s.upload([pdf('plain.pdf', await makePdf({ pages: 2 }))]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(files[0].filename).toBe('plain_flattened.pdf');
    expect(await pageTexts(files[0].bytes)).toEqual(['Page 1', 'Page 2']);
    expect(s.pageErrors).toEqual([]);
    await s.close();
  });

  it('shows an error for a corrupt PDF (no crash, no endless spinner)', async () => {
    const s = await openTool('flatten');
    await s.upload([pdf('broken.pdf', new TextEncoder().encode('%PDF-1.7 not really'))]);
    await s.run();
    const result = await s.waitForResult(30_000);
    expect(result.status).toBe('error');
    expect(s.pageErrors).toEqual([]);
    await s.close();
  });
});
