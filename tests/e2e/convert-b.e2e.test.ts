/**
 * Group-level browser checks shared by pdf-to-word / pdf-to-text / pdf-to-html / pdf-to-markdown.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser } from 'playwright-core';
import { launchBrowser } from '../helpers/browser';
import { makePdf } from '../helpers/fixtures';
import { openTool, uploadFile, pdfUpload, convert, chromePrintedPdf } from './convert-b.session';
import { textLines } from '../unit/convert-b.fixtures';

let browser: Browser;
beforeAll(async () => { browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); });

const decode = (bytes: Uint8Array) => new TextDecoder('utf-8', { fatal: true }).decode(bytes);

describe('convert-b group', () => {
  it('localized page (uk) converts just like the English one', async () => {
    const s = await openTool(browser, 'pdf-to-text', { locale: 'uk' });
    const files = await convert(s, pdfUpload('doc.pdf', await makePdf({ pages: 2 })));
    expect(files[0].filename).toBe('doc.txt');
    expect(textLines(decode(files[0].bytes))).toEqual(['Page 1', 'Page 2']);
    expect(s.pageErrors).toEqual([]);
    await s.close();
  });

  it('a file without the .pdf extension / with an odd MIME type still converts and gets a sane download name', async () => {
    const s = await openTool(browser, 'pdf-to-markdown');
    await uploadFile(s, { name: 'scan-2024', mimeType: 'application/octet-stream', bytes: await makePdf({ pages: 1 }) });
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(files[0].filename).toBe('scan-2024.md');
    await s.close();
  });

  it('right-to-left text (Hebrew, printed by Chrome): the segments of a line come out in logical order', async () => {
    const pdf = await chromePrintedPdf(browser, '<div dir="rtl" style="font-size:14pt"><p>שלום <b>עולם</b> זה משפט בעברית</p></div>');
    const s = await openTool(browser, 'pdf-to-text');
    const files = await convert(s, pdfUpload('hebrew.pdf', pdf));
    const lines = textLines(decode(files[0].bytes));
    expect(lines).toEqual(['שלום עולם זה משפט בעברית']);
    await s.close();
  });

  it('"everything runs in your browser": with cdnjs unreachable (firewall / ad-blocker / offline) every conversion still succeeds (self-hosted worker)', async () => {
    for (const tool of ['pdf-to-text', 'pdf-to-word', 'pdf-to-html', 'pdf-to-markdown']) {
      const s = await openTool(browser, tool, { cdn: 'blocked' });
      await uploadFile(s, pdfUpload('doc.pdf', await makePdf({ pages: 1 })));
      await s.run();
      const res = await s.waitForResult(60_000);
      expect(res, tool).toEqual({ status: 'complete' });
      await s.close();
    }
  });
});
