import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser, Page } from 'playwright-core';
import { PDFDocument, PDFName, PDFDict, PDFString, PDFHexString } from 'pdf-lib';
import { launchBrowser, ToolSession } from '../helpers/browser';
import { makePdf, makeFormPdf, makeAnnotatedPdf, loadPdf, pageTexts } from '../helpers/fixtures';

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

function allStringsInFile(doc: PDFDocument): string[] {
  const out: string[] = [];
  const visit = (obj: unknown, depth = 0) => {
    if (depth > 6 || !obj) return;
    if (obj instanceof PDFString || obj instanceof PDFHexString) out.push(obj.decodeText());
    else if (obj instanceof PDFDict) for (const [, v] of obj.entries()) visit(v, depth + 1);
    else if (typeof (obj as any).asArray === 'function') for (const v of (obj as any).asArray()) visit(v, depth + 1);
    else if ((obj as any).dict instanceof PDFDict) visit((obj as any).dict, depth + 1);
  };
  for (const [, obj] of doc.context.enumerateIndirectObjects()) visit(obj);
  return out;
}

/** Leaves only the checkboxes whose label is in `keep` checked. */
async function setOptions(page: Page, keep: string[]) {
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

describe('remove-annotations tool page', () => {
  it('shows the "Annotations to remove" options after upload', async () => {
    const s = await openTool('remove-annotations');
    await s.upload([pdf('annotated.pdf', await makeAnnotatedPdf())]);
    await s.actionButton().waitFor({ state: 'visible' });
    expect(await s.page.getByText('Annotations to remove', { exact: true }).count()).toBe(1);
    expect(await s.page.locator('label:visible', { hasText: 'All Annotations' }).count()).toBe(1);
    expect(await s.actionButton().textContent()).toContain('Remove Annotations');
    await s.close();
  });

  it('comments and highlights are gone from the downloaded "clean" PDF', async () => {
    const s = await openTool('remove-annotations');
    await s.upload([pdf('annotated.pdf', await makeAnnotatedPdf())]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(files).toHaveLength(1);
    expect(files[0].filename).toMatch(/^annotated_.+\.pdf$/);
    const doc = await loadPdf(files[0].bytes);
    expect(doc.getPageCount()).toBe(2);
    const left = annotSubtypes(doc, 0);
    expect(left).not.toContain('Text');
    expect(left).not.toContain('Highlight');
    expect(await pageTexts(files[0].bytes)).toEqual(['Page 1', 'Page 2']);
    expect(s.pageErrors).toEqual([]);
    await s.close();
  });

  it('the reviewer comment text cannot be recovered from the downloaded file', async () => {
    const s = await openTool('remove-annotations');
    await s.upload([pdf('annotated.pdf', await makeAnnotatedPdf())]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(allStringsInFile(await loadPdf(files[0].bytes))).not.toContain('Reviewer comment');
    await s.close();
  });

  it('the per-type checkboxes are honoured (only "Highlights" => the sticky note stays)', async () => {
    const s = await openTool('remove-annotations');
    await s.upload([pdf('annotated.pdf', await makeAnnotatedPdf())]);
    await s.actionButton().waitFor({ state: 'visible' });
    await setOptions(s.page, ['Highlights']);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    const left = annotSubtypes(await loadPdf(files[0].bytes), 0);
    expect(left).not.toContain('Highlight');
    expect(left).toContain('Text');
    await s.close();
  });

  it('form fields are not destroyed', async () => {
    const s = await openTool('remove-annotations');
    await s.upload([pdf('form.pdf', await makeFormPdf())]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    const doc = await loadPdf(files[0].bytes);
    expect(doc.getForm().getFields()).toHaveLength(3);
    expect(doc.getForm().getTextField('applicant.name').getText()).toBe('Jane Doe');
    expect(annotSubtypes(doc, 0).filter((t) => t === 'Widget')).toHaveLength(3);
    await s.close();
  });

  it('a PDF without annotations completes and keeps its content', async () => {
    const s = await openTool('remove-annotations');
    await s.upload([pdf('plain.pdf', await makePdf({ pages: 2 }))]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(await pageTexts(files[0].bytes)).toEqual(['Page 1', 'Page 2']);
    await s.close();
  });

  it('shows an error for a corrupt PDF (no crash, no endless spinner)', async () => {
    const s = await openTool('remove-annotations');
    await s.upload([pdf('broken.pdf', new TextEncoder().encode('%PDF-1.7 not really'))]);
    await s.run();
    const result = await s.waitForResult(30_000);
    expect(result.status).toBe('error');
    expect(s.pageErrors).toEqual([]);
    await s.close();
  });
});
