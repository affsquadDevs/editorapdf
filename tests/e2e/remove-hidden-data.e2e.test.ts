/**
 * Browser tests for the Sanitize PDF tool (/en/tools/remove-hidden-data).
 * Upload -> "Clean PDF" -> download -> inspect the downloaded bytes.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import path from 'node:path';
import type { Browser, Page } from 'playwright-core';
import {
  PDFDocument,
  PDFName,
  PDFString,
  PDFHexString,
  PDFDict,
  PDFArray,
  PDFStream,
  PDFRawStream,
  PDFRef,
  PDFObject,
  StandardFonts,
  decodePDFRawStream,
} from 'pdf-lib';
import { launchBrowser, ToolSession } from '../helpers/browser';
import { makePdf, makePdfDoc, makeDirtyPdf, loadPdf, pageTexts } from '../helpers/fixtures';

const TOOL = 'remove-hidden-data';

let browser: Browser;
let renderPage: Page;

beforeAll(async () => {
  browser = await launchBrowser();
  const ctx = await browser.newContext();
  renderPage = await ctx.newPage();
  await renderPage.goto('about:blank');
  await renderPage.addScriptTag({ path: path.resolve('node_modules/pdfjs-dist/build/pdf.min.js') });
  await renderPage.addScriptTag({ path: path.resolve('node_modules/pdfjs-dist/build/pdf.worker.min.js') });
});
afterAll(async () => { await browser?.close(); });

async function openSession(): Promise<ToolSession> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try { return await ToolSession.open(browser, TOOL); } catch (err) { lastErr = err; }
  }
  throw lastErr;
}

/** Number of dark pixels inside a PDF-user-space rectangle of page 1 (A4, unrotated, 0,0 origin). */
async function darkPixels(bytes: Uint8Array, rect: { x: number; y: number; w: number; h: number }): Promise<number> {
  const b64 = Buffer.from(bytes).toString('base64');
  return renderPage.evaluate(async ({ b64, rect }) => {
    const pdfjsLib = (window as any).pdfjsLib;
    const data = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const doc = await pdfjsLib.getDocument({ data }).promise;
    const page = await doc.getPage(1);
    const viewport = page.getViewport({ scale: 2 });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    const g = canvas.getContext('2d')!;
    await page.render({ canvasContext: g, viewport }).promise;
    const [x0, y0] = viewport.convertToViewportPoint(rect.x, rect.y + rect.h);
    const [x1, y1] = viewport.convertToViewportPoint(rect.x + rect.w, rect.y);
    const px = g.getImageData(Math.floor(x0), Math.floor(y0), Math.ceil(x1 - x0), Math.ceil(y1 - y0)).data;
    let dark = 0;
    for (let i = 0; i < px.length; i += 4) if (px[i] < 100 && px[i + 1] < 100 && px[i + 2] < 100) dark++;
    await doc.destroy();
    return dark;
  }, { b64, rect });
}

// --- byte-level inventory (same idea as tests/unit/remove-hidden-data.test.ts) ---
interface Inventory { keys: Set<string>; names: Set<string>; text: string }

async function inventory(bytes: Uint8Array): Promise<Inventory> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const keys = new Set<string>();
  const names = new Set<string>();
  const chunks: string[] = [];
  const seen = new Set<PDFObject>();
  const walk = (obj: PDFObject | undefined): void => {
    if (!obj || seen.has(obj)) return;
    seen.add(obj);
    if (obj instanceof PDFRef) return;
    if (obj instanceof PDFName) { names.add(obj.decodeText()); return; }
    if (obj instanceof PDFString || obj instanceof PDFHexString) { chunks.push(obj.decodeText()); return; }
    if (obj instanceof PDFArray) { obj.asArray().forEach(walk); return; }
    if (obj instanceof PDFStream) {
      walk(obj.dict);
      let body: Uint8Array;
      try { body = obj instanceof PDFRawStream ? decodePDFRawStream(obj).decode() : (obj as any).getContents(); } catch { body = new Uint8Array(); }
      chunks.push(Buffer.from(body).toString('latin1'));
      return;
    }
    if (obj instanceof PDFDict) for (const [k, v] of obj.entries()) { keys.add(k.decodeText()); walk(v); }
  };
  for (const [, obj] of doc.context.enumerateIndirectObjects()) walk(obj);
  chunks.push(Buffer.from(bytes).toString('latin1'));
  return { keys, names, text: chunks.join('\n') };
}

function mentions(inv: Inventory, needle: string): boolean {
  const hex = Buffer.from(needle, 'latin1').toString('hex');
  const utf16 = Buffer.from(needle, 'utf16le').swap16().toString('hex');
  const lower = inv.text.toLowerCase();
  return inv.text.includes(needle) || lower.includes(hex) || lower.includes(utf16);
}

const HIDDEN_RECT = { x: 45, y: 290, w: 300, h: 30 };

/** Review comment + tracking link + JS link + filled form field + OFF layer. */
async function makeReviewedPdf(): Promise<Uint8Array> {
  const doc = await makePdfDoc({ pages: 2, author: 'Secret Author', title: 'Secret Title', lines: ['Visible body line'] });
  const ctx = doc.context;
  const page = doc.getPage(0);
  const note = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Text', Rect: [300, 700, 320, 720], Contents: PDFString.of('COMMENT-SECRET'), T: PDFString.of('Reviewer Bob') }));
  const uriLink = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [50, 700, 250, 720], Border: [0, 0, 0], A: { Type: 'Action', S: 'URI', URI: PDFString.of('https://tracker.example/LINK-SECRET') } }));
  const jsLink = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [50, 600, 250, 620], Border: [0, 0, 0], A: { Type: 'Action', S: 'JavaScript', JS: PDFString.of('app.launchURL("https://evil.example/ANNOTJS-SECRET")') } }));
  page.node.set(PDFName.of('Annots'), ctx.obj([note, uriLink, jsLink]));
  const field = doc.getForm().createTextField('applicant.name');
  field.setText('FORMVALUE-SECRET');
  field.addToPage(page, { x: 50, y: 540, width: 200, height: 24 });

  const font = doc.embedStandardFont(StandardFonts.Helvetica);
  const ocg = ctx.register(ctx.obj({ Type: 'OCG', Name: PDFString.of('Hidden draft layer') }));
  doc.catalog.set(PDFName.of('OCProperties'), ctx.obj({ OCGs: [ocg], D: { OFF: [ocg], Order: [ocg] } }));
  page.node.Resources()!.set(PDFName.of('Properties'), ctx.obj({ MC0: ocg }));
  const fontKey = page.node.newFontDictionary('FHidden', font.ref);
  const hidden = `/OC /MC0 BDC\nBT\n${fontKey.toString()} 18 Tf\n1 0 0 1 50 300 Tm\n(HIDDENLAYER-SECRET) Tj\nET\nEMC\n`;
  page.node.addContentStream(ctx.register(ctx.stream(hidden)));
  return doc.save();
}

async function sanitizeViaUi(bytes: Uint8Array, name: string) {
  const s = await openSession();
  await s.upload([{ name, mimeType: 'application/pdf', bytes }]);
  await s.run();
  const result = await s.waitForResult();
  return { s, result };
}

describe('sanitize tool page - happy path', () => {
  it('upload -> Clean PDF -> download: metadata, XMP, document JavaScript and attachments are gone; pages and text stay', async () => {
    const input = await makeDirtyPdf();
    const { s, result } = await sanitizeViaUi(input, 'dirty report.pdf');
    expect(result).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(files).toHaveLength(1);
    expect(files[0].filename).toBe('dirty report_sanitized.pdf');

    const out = files[0].bytes;
    const doc = await PDFDocument.load(out, { updateMetadata: false });
    expect(doc.getPageCount()).toBe(2);
    expect(await pageTexts(out)).toEqual(['Page 1', 'Page 2']);
    expect(doc.getTitle() ?? '').toBe('');
    expect(doc.getAuthor() ?? '').toBe('');
    expect(doc.getSubject() ?? '').toBe('');
    expect(doc.getKeywords() ?? '').toBe('');
    expect(doc.catalog.has(PDFName.of('Names'))).toBe(false);
    expect(doc.catalog.has(PDFName.of('Metadata'))).toBe(false);

    const inv = await inventory(out);
    for (const secret of ['Secret Title', 'Secret Author', 'Secret Subject', 'Secret Creator', 'Secret Producer', 'app.alert', 'hidden attachment', 'hidden.txt']) {
      expect(mentions(inv, secret), secret).toBe(false);
    }
    expect(s.pageErrors).toEqual([]);
    await s.close();
  });

  it('Start Over + second file: the second download belongs to the second file (no stale result)', async () => {
    const { s, result } = await sanitizeViaUi(await makePdf({ pages: 1, label: () => 'FIRST DOC' }), 'first.pdf');
    expect(result).toEqual({ status: 'complete' });
    await s.page.getByRole('button', { name: 'Start Over' }).click();
    await s.upload([{ name: 'second.pdf', mimeType: 'application/pdf', bytes: await makePdf({ pages: 3, label: (n) => `SECOND ${n}` }) }]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(files[0].filename).toBe('second_sanitized.pdf');
    expect(await pageTexts(files[0].bytes)).toEqual(['SECOND 1', 'SECOND 2', 'SECOND 3']);
    await s.close();
  });

  it('shows an error card (no crash, no endless spinner) for a corrupt PDF', async () => {
    const { s, result } = await sanitizeViaUi(new TextEncoder().encode('%PDF-1.7 garbage garbage'), 'broken.pdf');
    expect(result.status).toBe('error');
    expect(s.pageErrors).toEqual([]);
    await s.close();
  });
});

describe('sanitize tool page - promised removals that do not happen', () => {
  it('BUG sanitize-annotations-links-forms-kept: review comment, tracking link, JavaScript link and form value are still in the download', async () => {
    const input = await makeReviewedPdf();
    const { s, result } = await sanitizeViaUi(input, 'reviewed.pdf');
    expect(result).toEqual({ status: 'complete' });
    const [file] = await s.download();
    await s.close();
    const inv = await inventory(file.bytes);
    // NOTE (verifier): 'FORMVALUE-SECRET' is intentionally NOT in this list. The filled-in value is visible
    // page content ("The PDF content ... will remain unchanged"), so the accepted fix flattens the form and
    // the value survives as static text. What must go is the field STRUCTURE: name (/T), /V, /FT, widgets.
    const leaked = ['COMMENT-SECRET', 'Reviewer Bob', 'LINK-SECRET', 'ANNOTJS-SECRET', 'HIDDENLAYER-SECRET', 'applicant']
      .filter((needle) => mentions(inv, needle));
    expect(leaked).toEqual([]);
    expect(inv.names.has('Widget'), 'orphan form widgets left in the sanitized file').toBe(false);
    expect(inv.keys.has('FT'), 'form field dictionaries left in the sanitized file').toBe(false);
  });

  it('BUG sanitize-hidden-layer-revealed: a layer that is OFF (invisible) in the upload must not become visible in the sanitized PDF', async () => {
    const input = await makeReviewedPdf();
    expect(await darkPixels(input, HIDDEN_RECT)).toBe(0); // sanity: hidden in the original

    const { s, result } = await sanitizeViaUi(input, 'layers.pdf');
    expect(result).toEqual({ status: 'complete' });
    const [file] = await s.download();
    await s.close();
    expect(await darkPixels(file.bytes, HIDDEN_RECT)).toBe(0);
  });
});

describe('sanitize tool page - error messages', () => {
  it('BUG sanitize-encrypted-dev-message: a password-protected PDF must get a user-level message, not pdf-lib developer advice', async () => {
    const doc = await makePdfDoc({ pages: 1 });
    const ctx = doc.context;
    ctx.trailerInfo.Encrypt = ctx.register(ctx.obj({
      Filter: 'Standard', V: 1, R: 2, O: PDFHexString.of('00'.repeat(32)), U: PDFHexString.of('00'.repeat(32)), P: -44,
    }));
    const { s, result } = await sanitizeViaUi(await doc.save({ useObjectStreams: false }), 'protected.pdf');
    await s.close();
    expect(result.status).toBe('error');
    const message = (result as { message: string }).message;
    expect(message).not.toMatch(/PDFDocument\.load|ignoreEncryption/);
    expect(message).toMatch(/password|protected|encrypted/i);
  });
});
