import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser, Page } from 'playwright-core';
import { launchBrowser } from '../helpers/browser';
import { makePdf, loadPdf, pageTexts } from '../helpers/fixtures';
import { runTool, openTool } from './enhance-a.helpers';
import {
  ENC_OWNER_ONLY_B64,
  ENC_USER_PASSWORD_B64,
  ENC_TEXT,
  b64ToBytes,
  makePhotoPdf,
  pageImages,
} from '../unit/enhance-a.fixtures';

let browser: Browser;
beforeAll(async () => { browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); });

const pickLevel = (level: 'Low' | 'Medium' | 'High') => async (page: Page) => {
  const btn = page.getByRole('button', { name: level, exact: true });
  await btn.click();
  await expect.poll(async () => (await btn.getAttribute('class')) ?? '').toContain('text-primary-300');
};

describe('compress tool page', () => {
  it('runs end to end on a text PDF: <name>_compressed.pdf, same pages + text, no runtime errors', async () => {
    const input = await makePdf({ pages: 3, lines: ['alpha beta gamma'] });
    const r = await runTool(browser, 'compress', { name: 'report.pdf', bytes: input });
    expect(r.status).toBe('complete');
    expect(r.doneText).toMatch(/compressed pdf/i);
    expect(r.files.map((f) => f.filename)).toEqual(['report_compressed.pdf']);
    const out = r.files[0].bytes;
    expect((await loadPdf(out)).getPageCount()).toBe(3);
    expect(await pageTexts(out)).toEqual(['Page 1 alpha beta gamma', 'Page 2 alpha beta gamma', 'Page 3 alpha beta gamma']);
    expect(r.pageErrors).toEqual([]);
  });

  it('an image-heavy PDF is reduced by at least 30% at "High" while text stays text', async () => {
    const input = await makePhotoPdf({ pages: 2, px: [2400, 1800] });
    const r = await runTool(browser, 'compress', { name: 'photos.pdf', bytes: input }, pickLevel('High'));
    expect(r.status).toBe('complete');
    const out = r.files[0].bytes;
    const imgs = (await pageImages(out)).flat();
    // Text must stay text (no silent rasterisation) …
    expect(await pageTexts(out)).toEqual(['Photo page 1', 'Photo page 2']);
    // … while 2 x 4.3-megapixel q92 photos leave plenty of room: require at least 30% saving.
    expect(
      out.length,
      `input ${input.length} B -> output ${out.length} B; images in output: ${imgs.map((i) => `${i.width}x${i.height} ${i.bytes} B`).join(', ')}`,
    ).toBeLessThan(input.length * 0.7);
  });

  it('Low / Medium / High give progressively smaller results on an image-heavy PDF', async () => {
    const input = await makePhotoPdf({ pages: 1, px: [2000, 1500] });
    const sizes: Record<string, number> = {};
    for (const level of ['Low', 'Medium', 'High'] as const) {
      const r = await runTool(browser, 'compress', { name: 'photo.pdf', bytes: input }, pickLevel(level));
      expect(r.status).toBe('complete');
      sizes[level] = r.files[0].bytes.length;
    }
    const msg = `input ${input.length} B -> ${JSON.stringify(sizes)}`;
    expect.soft(sizes.High, msg).toBeLessThan(sizes.Medium * 0.95);
    expect.soft(sizes.Medium, msg).toBeLessThan(sizes.Low * 0.95);
  });

  it('"Low" never makes an ordinary text PDF bigger than the upload', async () => {
    const input = await makePdf({
      pages: 30,
      lines: Array.from({ length: 30 }, (_, i) => `Line number ${i} of perfectly ordinary text`),
    });
    const r = await runTool(browser, 'compress', { name: 'text.pdf', bytes: input }, pickLevel('Low'));
    expect(r.status).toBe('complete');
    expect(r.files[0].bytes.length, `input ${input.length} B -> output ${r.files[0].bytes.length} B`).toBeLessThanOrEqual(input.length);
  });

  it('"High" keeps the document Title / Author / Subject / Keywords', async () => {
    const input = await makePdf({ pages: 2, title: 'Annual Report 2025', author: 'Jane Doe', subject: 'Finance', keywords: ['q4', 'board'] });
    const r = await runTool(browser, 'compress', { name: 'meta.pdf', bytes: input }, pickLevel('High'));
    expect(r.status).toBe('complete');
    const doc = await loadPdf(r.files[0].bytes);
    expect({ title: doc.getTitle(), author: doc.getAuthor(), subject: doc.getSubject(), keywords: doc.getKeywords() }).toEqual({
      title: 'Annual Report 2025',
      author: 'Jane Doe',
      subject: 'Finance',
      keywords: 'q4 board',
    });
  });

  it('"Medium" keeps the document metadata', async () => {
    const input = await makePdf({ pages: 1, title: 'Annual Report 2025', author: 'Jane Doe' });
    const r = await runTool(browser, 'compress', { name: 'meta.pdf', bytes: input });
    const doc = await loadPdf(r.files[0].bytes);
    expect([doc.getTitle(), doc.getAuthor()]).toEqual(['Annual Report 2025', 'Jane Doe']);
  });

  it('owner-password ("restricted") PDF is refused with a clear error (never a damaged download)', async () => {
    const input = b64ToBytes(ENC_OWNER_ONLY_B64);
    const r = await runTool(browser, 'compress', { name: 'restricted.pdf', bytes: input });
    if (r.status === 'error') {
      expect(r.message ?? '').toMatch(/password|protected|encrypted/i); // a clear refusal is fine
      return;
    }
    let text: string[] | string;
    try {
      text = await pageTexts(r.files[0].bytes);
    } catch (e) {
      text = `cannot open output: ${String(e)}`;
    }
    expect(text).toEqual([ENC_TEXT]);
  });

  it('user-password PDF shows a "password protected" error', async () => {
    const r = await runTool(browser, 'compress', { name: 'locked.pdf', bytes: b64ToBytes(ENC_USER_PASSWORD_B64) });
    expect(r.status).toBe('error');
    expect(r.message ?? '').toMatch(/password|protected|encrypted/i);
  });

  it('shows an error (no endless spinner) for a non-PDF / zero-byte upload', async () => {
    for (const bytes of [new TextEncoder().encode('not a pdf at all'), new Uint8Array(0)]) {
      const r = await runTool(browser, 'compress', { name: 'broken.pdf', bytes });
      expect(r.status).toBe('error');
      expect(r.message ?? '').not.toBe('');
    }
  });

  it('Start Over, then a second file: result belongs to (and is named after) the second file', async () => {
    const s = await openTool(browser, 'compress');
    await s.upload([{ name: 'first.pdf', mimeType: 'application/pdf', bytes: await makePdf({ pages: 2 }) }]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    await s.page.getByRole('button', { name: /Start Over/i }).click();
    await s.upload([{ name: 'second.pdf', mimeType: 'application/pdf', bytes: await makePdf({ pages: 5 }) }]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(files.map((f) => f.filename)).toEqual(['second_compressed.pdf']);
    expect((await loadPdf(files[0].bytes)).getPageCount()).toBe(5);
    expect(s.pageErrors).toEqual([]);
    await s.close();
  });

  it('the red error of a failed run is cleared when a NEW file is uploaded', async () => {
    const s = await openTool(browser, 'compress');
    await s.upload([{ name: 'broken.pdf', mimeType: 'application/pdf', bytes: new TextEncoder().encode('nope') }]);
    await s.run();
    expect((await s.waitForResult()).status).toBe('error');
    await s.upload([{ name: 'good.pdf', mimeType: 'application/pdf', bytes: await makePdf({ pages: 2 }) }]);
    await s.page.waitForTimeout(500);
    const stale = await s.errorText();
    // the good file still processes fine …
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    await s.close();
    // … but the old "Failed to parse PDF document" message should have been cleared by the new upload
    expect(stale).toBeNull();
  });

  it('replacing the uploaded file before running processes the NEW file', async () => {
    const s = await openTool(browser, 'compress');
    await s.upload([{ name: 'first.pdf', mimeType: 'application/pdf', bytes: await makePdf({ pages: 2 }) }]);
    await s.upload([{ name: 'replacement.pdf', mimeType: 'application/pdf', bytes: await makePdf({ pages: 4 }) }]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(files.map((f) => f.filename)).toEqual(['replacement_compressed.pdf']);
    expect((await loadPdf(files[0].bytes)).getPageCount()).toBe(4);
    await s.close();
  });
});
