/**
 * Adversarial-verifier browser probes (second pass) for the convert-b group.
 * These tests only RECORD behaviour (console.log) plus a few assertions that pass today.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser } from 'playwright-core';
import { PDFDocument, PDFName, PDFString } from 'pdf-lib';
import { launchBrowser, type ToolSession } from '../helpers/browser';
import { makePdf, A4 } from '../helpers/fixtures';
import { openTool, uploadFile, pdfUpload, convert, chromePrintedPdf } from './convert-b.session';
import { textLines } from '../unit/convert-b.fixtures';

let browser: Browser;
beforeAll(async () => { browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); });

const decode = (bytes: Uint8Array) => new TextDecoder('utf-8', { fatal: true }).decode(bytes);
const rangeInput = (s: ToolSession) => s.page.locator('input[type="text"]:visible').first();

async function predefinedCmapPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage(A4);
  const ctx = doc.context;
  const desc = ctx.register(ctx.obj({
    Type: 'FontDescriptor', FontName: 'HeiseiMin-W3', Flags: 6, FontBBox: [-123, -257, 1001, 910],
    ItalicAngle: 0, Ascent: 859, Descent: -140, CapHeight: 709, StemV: 69,
  }));
  const sysInfo = ctx.obj({});
  sysInfo.set(PDFName.of('Registry'), PDFString.of('Adobe'));
  sysInfo.set(PDFName.of('Ordering'), PDFString.of('Japan1'));
  sysInfo.set(PDFName.of('Supplement'), ctx.obj(2));
  const cid = ctx.obj({ Type: 'Font', Subtype: 'CIDFontType0', BaseFont: 'HeiseiMin-W3', FontDescriptor: desc, DW: 1000 });
  cid.set(PDFName.of('CIDSystemInfo'), sysInfo);
  const cidRef = ctx.register(cid);
  const font = ctx.register(ctx.obj({ Type: 'Font', Subtype: 'Type0', BaseFont: 'HeiseiMin-W3-UniJIS-UCS2-H', Encoding: 'UniJIS-UCS2-H', DescendantFonts: [cidRef] }));
  page.node.setFontDictionary(PDFName.of('FJ'), font);
  page.node.addContentStream(ctx.register(ctx.stream('BT /FJ 14 Tf 50 700 Td <65E5672C8A9E> Tj ET')));
  return doc.save();
}

describe('convert-b verifier 2 (browser)', () => {
  it('Arabic printed by Chrome through pdf-to-text (records the output)', async () => {
    const pdf = await chromePrintedPdf(browser, '<div dir="rtl" style="font-size:14pt"><p>مرحبا بالعالم هذا نص عربي</p></div>');
    const s = await openTool(browser, 'pdf-to-text');
    const files = await convert(s, pdfUpload('arabic.pdf', pdf));
    const text = decode(files[0].bytes);
    console.log('--- arabic output ---\n' + JSON.stringify(text) + '\n--- end ---');
    expect(text.length).toBeGreaterThan(0);
    await s.close();
  });

  it('MISSED: PDF with a predefined CMap (non-embedded CJK font): "Done!" + a file that claims the PDF has no text', async () => {
    const s = await openTool(browser, 'pdf-to-text');
    const files = await convert(s, pdfUpload('cjk-predefined.pdf', await predefinedCmapPdf()));
    const text = decode(files[0].bytes);
    console.log('--- predefined cmap output ---\n' + text + '\n--- end ---');
    expect(text).not.toContain('日本語');
    expect(text).toMatch(/No text content found/);
    await s.close();
  });

  it('client-side navigation pdf-to-word -> pdf-to-text: does a typed page range leak into the tool that has no input for it?', async () => {
    const s = await openTool(browser, 'pdf-to-word');
    await uploadFile(s, pdfUpload('six.pdf', await makePdf({ pages: 6 })));
    await rangeInput(s).waitFor({ state: 'visible', timeout: 15_000 });
    await rangeInput(s).fill('2');
    const link = s.page.locator('a[href="/en/tools/pdf-to-text"]').first();
    await link.scrollIntoViewIfNeeded();
    await link.click();
    await s.page.waitForURL('**/en/tools/pdf-to-text', { timeout: 30_000 });
    await s.page.locator('#tool-file-input-pdf-to-text').waitFor({ state: 'attached', timeout: 20_000 });
    const s2 = s as any;
    s2.toolId = 'pdf-to-text';
    await uploadFile(s, pdfUpload('three.pdf', await makePdf({ pages: 3 })));
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    const lines = textLines(decode(files[0].bytes));
    console.log('after client-side navigation, pdf-to-text produced:', JSON.stringify(lines));
    expect(lines).toEqual(['Page 1', 'Page 2', 'Page 3']); // no leak: ToolView is remounted per tool route
    await s.close();
  });
});
