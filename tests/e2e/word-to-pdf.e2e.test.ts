/**
 * word-to-pdf — browser tests against the real ToolView (mammoth's browser build + pdf-lib run in
 * headless Chrome). See convert-d.harness.ts for how the page is reached while the route is a 404.
 * "BUG" tests encode expected behaviour and fail today.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser } from 'playwright-core';
import { Document, Packer, Paragraph, TextRun, HeadingLevel, Table, TableRow, TableCell } from 'docx';
import { launchBrowser } from '../helpers/browser';
import { loadPdf, pageTexts } from '../helpers/fixtures';
import { openTool, realErrors, pageItems, outcome } from './convert-d.harness';

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

let browser: Browser;
beforeAll(async () => { browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); });

async function docx(name: string, children: any[]) {
  const buf = await Packer.toBuffer(new Document({ sections: [{ children }] }));
  return { name, mimeType: DOCX_MIME, bytes: new Uint8Array(buf) };
}
const para = (text: string) => new Paragraph({ children: [new TextRun(text)] });

describe('word-to-pdf tool page', () => {
  it('happy path: upload .docx -> Convert -> download <name>.pdf with the document text', async () => {
    const { session: s } = await openTool(browser, 'word-to-pdf');
    await s.upload([await docx('report.docx', [
      new Paragraph({ text: 'Quarterly Report', heading: HeadingLevel.HEADING_1 }),
      para('Revenue grew in the third quarter.'),
    ])]);
    await s.run();
    expect(outcome(await s.waitForResult())).toBe('complete');
    const files = await s.download();
    expect(files).toHaveLength(1);
    expect(files[0].filename).toBe('report.pdf');
    expect((await loadPdf(files[0].bytes)).getPageCount()).toBe(1);
    const text = (await pageTexts(files[0].bytes)).join(' ');
    expect(text).toContain('Quarterly Report');
    expect(text).toContain('Revenue grew in the third quarter.');
    expect(realErrors(s)).toEqual([]);
    await s.close();
  });

  it('long document paginates in the browser build too (all pages carry text, last paragraph present)', async () => {
    const { session: s } = await openTool(browser, 'word-to-pdf');
    await s.upload([await docx('long.docx', Array.from({ length: 150 }, (_, i) =>
      para(`Paragraph ${i + 1} lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod marker${i + 1}end.`)))]);
    await s.run();
    expect(outcome(await s.waitForResult())).toBe('complete');
    const [file] = await s.download();
    await s.close();
    const items = await pageItems(file.bytes);
    expect(items.length).toBeGreaterThan(1);
    expect(items.every((p) => p.length > 0)).toBe(true);
    expect(items[items.length - 1].some((i) => i.str.includes('marker150end'))).toBe(true);
  });

  it('legacy .doc (OLE2) upload ends in a readable error, not a spinner or crash', async () => {
    const { session: s } = await openTool(browser, 'word-to-pdf');
    const ole = new Uint8Array(2048);
    ole.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    await s.upload([{ name: 'legacy.doc', mimeType: 'application/msword', bytes: ole }]);
    await s.run();
    const result = await s.waitForResult();
    expect(result.status).toBe('error');
    expect(outcome(result)).toMatch(/Old DOC format/);
    expect(realErrors(s)).toEqual([]);
    await s.close();
  });

  it('BUG: ".doc" is offered everywhere (file picker accept, upload hint, card text) although every .doc is rejected', async () => {
    const { session: s } = await openTool(browser, 'word-to-pdf');
    const accept = (await s.page.locator('#tool-file-input-word-to-pdf').getAttribute('accept')) ?? '';
    const hint = (await s.page.locator('.upload-zone').innerText()).replace(/\s+/g, ' ');
    const heading = (await s.page.locator('h1').first().locator('xpath=..').innerText()).replace(/\s+/g, ' ');
    await s.close();
    const advertised = /(^|,)\s*\.doc\s*(,|$)/.test(accept) || /\.doc\b(?!x)/i.test(hint) || /\bDOC\b/.test(heading);
    expect(advertised, `accept="${accept}" hint="${hint}" heading="${heading}"`).toBe(false);
  });

  it('BUG: a Ukrainian DOCX must convert; today: «Failed to convert Word document to PDF: WinAnsi cannot encode "Д"»', async () => {
    const { session: s } = await openTool(browser, 'word-to-pdf');
    await s.upload([await docx('dogovir.docx', [para('Договір оренди № 5'), para('Сторони домовились про наступне.')])]);
    await s.run();
    const result = await s.waitForResult();
    await s.close();
    expect(outcome(result)).toBe('complete');
  });

  it('BUG: one arrow "→" (Word autocorrects "-->" to it) makes the whole document fail', async () => {
    const { session: s } = await openTool(browser, 'word-to-pdf');
    await s.upload([await docx('arrow.docx', [para('Open Settings → Privacy → Clear data')])]);
    await s.run();
    const result = await s.waitForResult();
    await s.close();
    expect(outcome(result)).toBe('complete');
  });

  it('BUG: "&" and "<" must be printed literally and paragraphs / table rows must keep their own lines', async () => {
    const row = (...cells: string[]) => new TableRow({ children: cells.map((c) => new TableCell({ children: [new Paragraph(c)] })) });
    const { session: s } = await openTool(browser, 'word-to-pdf');
    await s.upload([await docx('structure.docx', [
      new Paragraph({ text: 'R&D Budget', heading: HeadingLevel.HEADING_1 }),
      para('First paragraph with a < b.'),
      para('Second paragraph.'),
      new Table({ rows: [row('Name', 'Qty'), row('Apple', '3')] }),
    ])]);
    await s.run();
    expect(outcome(await s.waitForResult())).toBe('complete');
    const [file] = await s.download();
    await s.close();
    const items = (await pageItems(file.bytes))[0];
    const text = items.map((i) => i.str).join(' ');
    expect(text).not.toMatch(/&amp;|&lt;/);
    expect(text).toContain('R&D Budget');
    const ys = ['Budget', 'First paragraph', 'Second paragraph', 'Name', 'Apple']
      .map((n) => Math.round(items.find((i) => i.str.includes(n))?.y ?? -1));
    expect(new Set(ys).size, `baselines: ${ys.join(',')}`).toBe(5);
  });

  it('after an error, uploading a good file and converting again succeeds (no stuck error state)', async () => {
    const { session: s } = await openTool(browser, 'word-to-pdf');
    await s.upload([{ name: 'broken.docx', mimeType: DOCX_MIME, bytes: new TextEncoder().encode('not a zip at all') }]);
    await s.run();
    expect((await s.waitForResult()).status).toBe('error');
    await s.upload([await docx('good.docx', [para('GOOD-FILE')])]);
    await s.run();
    const done = s.page.locator('div[class*="border-success-500"] h3').first();
    await done.waitFor({ state: 'visible', timeout: 60_000 });
    const [file] = await s.download();
    expect(file.filename).toBe('good.pdf');
    expect((await pageTexts(file.bytes)).join(' ')).toContain('GOOD-FILE');
    await s.close();
  });
});
