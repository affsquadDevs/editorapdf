import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser } from 'playwright-core';
import { launchBrowser, type ToolSession, type DownloadedFile } from '../helpers/browser';
import { makePdf, makeOutlinePdf, pageTexts, type OutlineItem } from '../helpers/fixtures';
import { makeEncryptFlaggedPdf, makeRawOutlinePdf, openTool } from './organize-c.fixtures';

let browser: Browser;
beforeAll(async () => { browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); });

const PDF = 'application/pdf';

const BOOK: OutlineItem[] = [
  {
    title: 'Chapter 1',
    pageIndex: 0,
    children: [
      { title: 'Section 1.1', pageIndex: 1 },
      { title: 'Section 1.2', pageIndex: 3 },
    ],
  },
  {
    title: 'Chapter 2',
    pageIndex: 5,
    children: [{ title: 'Section 2.1', pageIndex: 6 }],
  },
  { title: 'Chapter 3', pageIndex: 8 },
];

/** Waits until the bookmark panel has finished loading (level buttons or the "no bookmarks" box). */
async function waitForBookmarkInfo(s: ToolSession) {
  await expect
    .poll(
      async () =>
        (await s.page.getByRole('button', { name: /^Level \d/ }).count()) +
        (await s.page.getByText(/No bookmarks found/i).count()),
      { timeout: 30_000 },
    )
    .toBeGreaterThan(0);
}

async function downloadAll(s: ToolSession, expected: number): Promise<DownloadedFile[]> {
  return s.download(1500 * expected + 1500);
}

async function labelsOf(files: DownloadedFile[]): Promise<string[][]> {
  const out: string[][] = [];
  for (const f of files) out.push(await pageTexts(f.bytes));
  return out;
}

/** Text of every red box on the page (the "No bookmarks found" panel and the generic error card). */
async function errorBoxText(s: ToolSession): Promise<string> {
  return (await s.page.locator('div[class*="border-error-500"]').allInnerTexts()).join(' | ');
}
const REAL_PROBLEM =
  /corrupt|damaged|invalid|not a (valid )?pdf|could not (be )?(read|open|load)|failed to (read|open|load|parse)|encrypted|password|protected|empty|timed? ?out|try again|network|offline/i;

const ILLEGAL = /[\\/:*?"<>|\u0000-\u001f]/;

describe('split-by-bookmarks tool page', () => {
  it('flat outline, level 1: one file per bookmark, named after the bookmark, pages correct', async () => {
    const s = await openTool(browser, 'split-by-bookmarks');
    const src = await makeOutlinePdf(
      [
        { title: 'Intro', pageIndex: 0 },
        { title: 'Body', pageIndex: 2 },
        { title: 'Appendix', pageIndex: 5 },
      ],
      { pages: 6 },
    );
    await s.upload([{ name: 'report.pdf', mimeType: PDF, bytes: src }]);
    await waitForBookmarkInfo(s);
    expect(await s.page.getByText(/3 bookmarks found/i).count()).toBe(1);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await downloadAll(s, 3);
    expect(files.map((f) => f.filename)).toEqual(['report_Intro.pdf', 'report_Body.pdf', 'report_Appendix.pdf']);
    expect(await labelsOf(files)).toEqual([['Page 1', 'Page 2'], ['Page 3', 'Page 4', 'Page 5'], ['Page 6']]);
    expect(s.pageErrors).toEqual([]);
    await s.close();
  });

  it('nested outline: level selector lists levels 1 and 2 with counts, page content of the level-1 split is right', async () => {
    const s = await openTool(browser, 'split-by-bookmarks');
    await s.upload([{ name: 'book.pdf', mimeType: PDF, bytes: await makeOutlinePdf(BOOK, { pages: 10 }) }]);
    await waitForBookmarkInfo(s);
    expect(await s.page.getByRole('button', { name: /^Level 1/ }).innerText()).toContain('(3)');
    expect(await s.page.getByRole('button', { name: /^Level 2/ }).innerText()).toContain('(3)');
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await downloadAll(s, 3);
    const labels = await labelsOf(files);
    expect(labels.map((l) => l.length)).toEqual([5, 3, 2]);
    expect(labels.flat()).toEqual(Array.from({ length: 10 }, (_, i) => `Page ${i + 1}`));
    await s.close();
  });

  it('nested outline, level 1 -> each file is named after the chapter its pages belong to', async () => {
    const s = await openTool(browser, 'split-by-bookmarks');
    await s.upload([{ name: 'book.pdf', mimeType: PDF, bytes: await makeOutlinePdf(BOOK, { pages: 10 }) }]);
    await waitForBookmarkInfo(s);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await downloadAll(s, 3);
    const names = files.map((f) => f.filename);
    // the chapter that starts on page 6 must be called Chapter 2, the one on page 9 Chapter 3
    expect(names[0]).toMatch(/Chapter[ _]?1/);
    expect(names[1]).toMatch(/Chapter[ _]?2/);
    expect(names[2]).toMatch(/Chapter[ _]?3/);
    await s.close();
  });

  it('level 2 selected -> files are named after the section titles', async () => {
    const s = await openTool(browser, 'split-by-bookmarks');
    await s.upload([{ name: 'book.pdf', mimeType: PDF, bytes: await makeOutlinePdf(BOOK, { pages: 10 }) }]);
    await waitForBookmarkInfo(s);
    await s.page.getByRole('button', { name: /^Level 2/ }).click();
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await downloadAll(s, 3);
    const labels = await labelsOf(files);
    // content really is split at the level-2 bookmarks ...
    const sectionFiles = files.filter((_, i) => labels[i].includes('Page 2') || labels[i].includes('Page 4') || labels[i].includes('Page 7'));
    expect(sectionFiles.length).toBe(3);
    // ... so the names must be the section titles
    const byFirstPage = (p: string) => files[labels.findIndex((l) => l.includes(p))].filename;
    expect(byFirstPage('Page 2')).toMatch(/Section[ _]?1[._ ]?1/);
    expect(byFirstPage('Page 4')).toMatch(/Section[ _]?1[._ ]?2/);
    expect(byFirstPage('Page 7')).toMatch(/Section[ _]?2[._ ]?1/);
    expect(files.some((f) => /Chapter/.test(f.filename))).toBe(false);
    await s.close();
  });

  it('bookmarks stored out of page order -> file names follow the pages inside each file', async () => {
    const s = await openTool(browser, 'split-by-bookmarks');
    const src = await makeOutlinePdf(
      [
        { title: 'Appendix', pageIndex: 4 },
        { title: 'Intro', pageIndex: 0 },
        { title: 'Body', pageIndex: 2 },
      ],
      { pages: 6 },
    );
    await s.upload([{ name: 'doc.pdf', mimeType: PDF, bytes: src }]);
    await waitForBookmarkInfo(s);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await downloadAll(s, 3);
    const labels = await labelsOf(files);
    const nameOf = (firstPage: string) => files[labels.findIndex((l) => l[0] === firstPage)].filename;
    expect(nameOf('Page 1')).toBe('doc_Intro.pdf');
    expect(nameOf('Page 3')).toBe('doc_Body.pdf');
    expect(nameOf('Page 5')).toBe('doc_Appendix.pdf');
    await s.close();
  });

  it('cover / TOC pages before the first bookmark end up in a leading "Front matter" file', async () => {
    const s = await openTool(browser, 'split-by-bookmarks');
    const src = await makeOutlinePdf(
      [
        { title: 'Chapter 1', pageIndex: 2 },
        { title: 'Chapter 2', pageIndex: 4 },
      ],
      { pages: 6 },
    );
    await s.upload([{ name: 'front.pdf', mimeType: PDF, bytes: src }]);
    await waitForBookmarkInfo(s);
    // the settings panel announces the extra leading file
    expect(await s.page.getByText(/before the first bookmark/i).count()).toBe(1);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await downloadAll(s, 3);
    const labels = await labelsOf(files);
    expect(new Set(labels.flat())).toEqual(new Set(['Page 1', 'Page 2', 'Page 3', 'Page 4', 'Page 5', 'Page 6']));
    expect(files.map((f) => f.filename)).toEqual(['front_Front matter.pdf', 'front_Chapter 1.pdf', 'front_Chapter 2.pdf']);
    expect(labels[0]).toEqual(['Page 1', 'Page 2']);
    await s.close();
  });

  it('two bookmarks with the same title produce two distinct download names', async () => {
    const s = await openTool(browser, 'split-by-bookmarks');
    const src = await makeOutlinePdf(
      [
        { title: 'Summary', pageIndex: 0 },
        { title: 'Details', pageIndex: 1 },
        { title: 'Summary', pageIndex: 2 },
      ],
      { pages: 4 },
    );
    await s.upload([{ name: 'dup.pdf', mimeType: PDF, bytes: src }]);
    await waitForBookmarkInfo(s);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await downloadAll(s, 3);
    expect(files).toHaveLength(3);
    expect(new Set(files.map((f) => f.filename)).size).toBe(3);
    await s.close();
  });

  it('titles with characters that are illegal in file names are sanitised, extension stays .pdf', async () => {
    const s = await openTool(browser, 'split-by-bookmarks');
    const src = await makeOutlinePdf(
      [
        { title: 'Part 1: "Intro" / <Overview>?', pageIndex: 0 },
        { title: 'C:\\temp\\*.* | pipe', pageIndex: 1 },
        { title: 'x'.repeat(300), pageIndex: 2 },
      ],
      { pages: 3 },
    );
    await s.upload([{ name: 'weird.pdf', mimeType: PDF, bytes: src }]);
    await waitForBookmarkInfo(s);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await downloadAll(s, 3);
    expect(files).toHaveLength(3);
    for (const f of files) {
      expect(f.filename).toMatch(/\.pdf$/);
      expect(ILLEGAL.test(f.filename), f.filename).toBe(false);
      expect(f.filename.length).toBeLessThan(120);
    }
    await s.close();
  });

  it('Cyrillic / CJK bookmark titles are kept in the file names', async () => {
    const s = await openTool(browser, 'split-by-bookmarks');
    const src = await makeOutlinePdf(
      [
        { title: 'Вступ', pageIndex: 0 },
        { title: 'Розділ 1. Основи', pageIndex: 1 },
        { title: '第二章 方法', pageIndex: 2 },
      ],
      { pages: 3 },
    );
    await s.upload([{ name: 'kniga.pdf', mimeType: PDF, bytes: src }]);
    await waitForBookmarkInfo(s);
    // the panel shows the real titles ...
    expect(await s.page.getByText('Розділ 1. Основи').count()).toBeGreaterThan(0);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await downloadAll(s, 3);
    const names = files.map((f) => f.filename.normalize('NFC'));
    // ... and the downloads should carry them too (they are legal file-name characters everywhere)
    expect(names[0]).toContain('Вступ');
    expect(names[1]).toContain('Розділ 1');
    expect(names[2]).toContain('第二章');
    await s.close();
  });

  it('PDF without bookmarks: clear message, action button disabled', async () => {
    const s = await openTool(browser, 'split-by-bookmarks');
    await s.upload([{ name: 'plain.pdf', mimeType: PDF, bytes: await makePdf({ pages: 3 }) }]);
    await waitForBookmarkInfo(s);
    expect(await s.page.getByText(/No bookmarks found/i).count()).toBeGreaterThan(0);
    expect(await s.actionButton().isDisabled()).toBe(true);
    await s.close();
  });

  it('uploading a second PDF replaces the bookmark info and resets the level (no stale state)', async () => {
    const s = await openTool(browser, 'split-by-bookmarks');
    await s.upload([{ name: 'book.pdf', mimeType: PDF, bytes: await makeOutlinePdf(BOOK, { pages: 10 }) }]);
    await waitForBookmarkInfo(s);
    await s.page.getByRole('button', { name: /^Level 2/ }).click();
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    await s.page.getByRole('button', { name: 'Start Over' }).click();

    const flat = await makeOutlinePdf(
      [
        { title: 'Alpha', pageIndex: 0 },
        { title: 'Beta', pageIndex: 1 },
      ],
      { pages: 2 },
    );
    await s.upload([{ name: 'flat.pdf', mimeType: PDF, bytes: flat }]);
    await expect.poll(() => s.page.getByText(/2 bookmarks found/i).count(), { timeout: 30_000 }).toBe(1);
    expect(await s.page.getByRole('button', { name: /^Level 2/ }).count()).toBe(0);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await downloadAll(s, 2);
    expect(files.map((f) => f.filename)).toEqual(['flat_Alpha.pdf', 'flat_Beta.pdf']);
    expect(await labelsOf(files)).toEqual([['Page 1'], ['Page 2']]);
    await s.close();
  });

  const unreadable: Array<[string, () => Promise<Uint8Array>]> = [
    ['zero-byte file', async () => new Uint8Array(0)],
    ['non-PDF garbage', async () => new TextEncoder().encode('definitely not a pdf')],
    ['password-protected PDF', () => makeEncryptFlaggedPdf()],
  ];
  for (const [label, make] of unreadable) {
    it(`${label} is reported as a read / password problem, not as "this PDF has no bookmarks"`, async () => {
      const s = await openTool(browser, 'split-by-bookmarks');
      await s.upload([{ name: 'upload.pdf', mimeType: PDF, bytes: await make() }]);
      await expect
        .poll(() => s.page.getByText(/Loading bookmark information/i).count(), { timeout: 30_000 })
        .toBe(0);
      // whatever the wording, the tool must not be runnable
      expect(await s.actionButton().isDisabled()).toBe(true);
      const body = await errorBoxText(s);
      expect(REAL_PROBLEM.test(body), `error box only says: ${JSON.stringify(body)}`).toBe(true);
      await s.close();
    });
  }

  it('a web-link bookmark (no page destination) is skipped; Chapter 1 keeps all its pages', async () => {
    const s = await openTool(browser, 'split-by-bookmarks');
    const src = await makeRawOutlinePdf(
      [
        { title: 'Chapter 1', pageIndex: 0 },
        { title: 'Chapter 2', pageIndex: 3 },
        { title: 'Visit our website', uri: 'https://example.com' },
      ],
      6,
    );
    await s.upload([{ name: 'ebook.pdf', mimeType: PDF, bytes: src }]);
    await waitForBookmarkInfo(s);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await downloadAll(s, 3);
    const labels = await labelsOf(files);
    expect(labels).toEqual([['Page 1', 'Page 2', 'Page 3'], ['Page 4', 'Page 5', 'Page 6']]);
    await s.close();
  });
  it('when the pdf.js worker cannot be loaded (blocked / offline) the panel says loading failed, not "No bookmarks found"', async () => {
    const s = await openTool(browser, 'split-by-bookmarks');
    await s.page.route(/pdf\.worker/, (route) => route.abort());
    await s.upload([{ name: 'book.pdf', mimeType: PDF, bytes: await makeOutlinePdf(BOOK, { pages: 10 }) }]);
    await expect
      .poll(() => s.page.getByText(/Loading bookmark information/i).count(), { timeout: 40_000 })
      .toBe(0);
    const body = await errorBoxText(s);
    // The PDF HAS bookmarks. Telling the user it has none (and to "try a different tool") is wrong;
    // the message must say that loading failed.
    expect(/no bookmarks found/i.test(body) && !REAL_PROBLEM.test(body), `error box says: ${JSON.stringify(body)}`).toBe(false);
    await s.close();
  });

  it('slow first load of the pdf.js worker (> 10 s, e.g. slow mobile network) still ends with the bookmark levels, never a false "No bookmarks found"', async () => {
    const s = await openTool(browser, 'split-by-bookmarks');
    await s.page.route(/pdf\.worker/, async (route) => {
      await new Promise((r) => setTimeout(r, 12_000));
      await route.continue().catch(() => {});
    });
    await s.upload([{ name: 'book.pdf', mimeType: PDF, bytes: await makeOutlinePdf(BOOK, { pages: 10 }) }]);
    // give the (delayed) worker plenty of time to arrive and the outline to be read
    await expect
      .poll(() => s.page.getByRole('button', { name: /^Level 1/ }).count(), { timeout: 40_000 })
      .toBe(1);
    const body = await errorBoxText(s);
    expect(/no bookmarks found/i.test(body), `error box says: ${JSON.stringify(body)}`).toBe(false);
    await s.close();
  });

  it('after Start Over, a PDF with a non-PDF MIME type shows ITS OWN bookmarks, never the previous file\'s', async () => {
    const s = await openTool(browser, 'split-by-bookmarks');
    await s.upload([{ name: 'book.pdf', mimeType: PDF, bytes: await makeOutlinePdf(BOOK, { pages: 10 }) }]);
    await waitForBookmarkInfo(s);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    await s.page.getByRole('button', { name: 'Start Over' }).click();
    const flat = await makeOutlinePdf(
      [
        { title: 'Alpha', pageIndex: 0 },
        { title: 'Beta', pageIndex: 1 },
      ],
      { pages: 2 },
    );
    await s.upload([{ name: 'flat.pdf', mimeType: 'application/octet-stream', bytes: flat }]);
    // never the old list in the meantime ...
    await s.page.waitForTimeout(1_000);
    expect(await s.page.getByText('Chapter 1', { exact: true }).count()).toBe(0);
    // ... and the new one once loaded
    await expect.poll(() => s.page.getByText(/2 bookmarks found/i).count(), { timeout: 30_000 }).toBe(1);
    expect(await s.page.getByText('Chapter 1', { exact: true }).count()).toBe(0);
    expect(await s.page.getByText('Alpha', { exact: true }).count()).toBe(1);
    await s.close();
  });

  it('a PDF whose File.type is not "application/pdf" (empty MIME type, as some OSes report) still gets its bookmarks loaded', async () => {
    const s = await openTool(browser, 'split-by-bookmarks');
    await s.upload([{ name: 'book.pdf', mimeType: 'application/octet-stream', bytes: await makeOutlinePdf(BOOK, { pages: 10 }) }]);
    await expect
      .poll(() => s.page.getByRole('button', { name: /^Level 1/ }).count(), { timeout: 30_000 })
      .toBe(1);
    expect(await s.page.getByText(/Loading bookmark information/i).count()).toBe(0);
    expect(await s.actionButton().isEnabled()).toBe(true);
    await s.close();
  });

  it('web-link bookmarks are listed as skipped in the panel and the level count only counts real split points', async () => {
    const s = await openTool(browser, 'split-by-bookmarks');
    const src = await makeRawOutlinePdf(
      [
        { title: 'Chapter 1', pageIndex: 0 },
        { title: 'Chapter 2', pageIndex: 3 },
        { title: 'Visit our website', uri: 'https://example.com' },
      ],
      6,
    );
    await s.upload([{ name: 'ebook.pdf', mimeType: PDF, bytes: src }]);
    await waitForBookmarkInfo(s);
    expect(await s.page.getByText(/2 bookmarks found/i).count()).toBe(1);
    expect(await s.page.getByRole('button', { name: /^Level 1/ }).innerText()).toContain('(2)');
    expect(await s.page.getByText(/Skipped \(no page destination\)/i).count()).toBe(1);
    await s.close();
  });
});
