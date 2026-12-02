import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser } from 'playwright-core';
import { launchBrowser, ToolSession } from '../helpers/browser';
import { makePdf, makePdfDoc, makeOutlinePdf, pageTexts } from '../helpers/fixtures';

let browser: Browser;
beforeAll(async () => { browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); });

/* ------------------------------------------------------------------ helpers */

interface ReadOutline { title: string; pageIndex: number | null; items: ReadOutline[] }

async function readOutline(bytes: Uint8Array): Promise<ReadOutline[]> {
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.js');
  const lib = pdfjs.getDocument ? pdfjs : pdfjs.default;
  const doc = await lib.getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
  const conv = async (items: any[]): Promise<ReadOutline[]> => {
    const out: ReadOutline[] = [];
    for (const it of items ?? []) {
      const dest = typeof it.dest === 'string' ? await doc.getDestination(it.dest) : it.dest;
      const pageIndex = Array.isArray(dest) && dest[0] ? await doc.getPageIndex(dest[0]) : null;
      out.push({ title: it.title, pageIndex, items: await conv(it.items) });
    }
    return out;
  };
  const res = await conv(await doc.getOutline());
  await doc.destroy();
  return res;
}

/** A PDF that declares /Encrypt in its trailer (what pdf-lib sees for every password-protected file). */
async function makeEncryptedLookingPdf(): Promise<Uint8Array> {
  const doc = await makePdfDoc({ pages: 2 });
  const plain = Buffer.from(await doc.save({ useObjectStreams: false })).toString('latin1');
  const pad = 'x'.repeat(32);
  const patched = plain.replace(
    /trailer\s*<</,
    `trailer\n<< /Encrypt << /Filter /Standard /V 1 /R 2 /Length 40 /P -44 /O (${pad}) /U (${pad}) >>`,
  );
  if (patched === plain) throw new Error('could not patch trailer');
  return new Uint8Array(Buffer.from(patched, 'latin1'));
}

const pdfUpload = (bytes: Uint8Array, name = 'doc.pdf') => [{ name, mimeType: 'application/pdf', bytes }];

const titleInputs = (s: ToolSession) => s.page.locator('input[placeholder="Bookmark title"]');
const pageInputs = (s: ToolSession) =>
  s.page.locator('div.flex.items-center.gap-2:has(input[placeholder="Bookmark title"]) input[type="number"]');
const addRow = (s: ToolSession) => s.page.getByRole('button', { name: 'Add bookmark', exact: true }).click();

async function waitForEditor(s: ToolSession) {
  await titleInputs(s).first().waitFor({ state: 'visible', timeout: 15_000 });
  await s.page.getByText(/pages in document/).waitFor({ state: 'visible', timeout: 15_000 });
}

async function setRow(s: ToolSession, index: number, title: string, pageNo: number | string) {
  await titleInputs(s).nth(index).fill(title);
  await pageInputs(s).nth(index).fill(String(pageNo));
}

/* -------------------------------------------------------------------- tests */

describe('add-bookmarks tool page', () => {
  it('happy path: three bookmarks -> downloaded PDF has the outline pointing at the right pages', async () => {
    const s = await ToolSession.open(browser, 'add-bookmarks');
    await s.upload(pdfUpload(await makePdf({ pages: 5 }), 'My Report.pdf'));
    await waitForEditor(s);
    expect(await titleInputs(s).count()).toBe(1);
    await setRow(s, 0, 'Introduction', 1);
    await addRow(s);
    await setRow(s, 1, 'Methods', 3);
    await addRow(s);
    await setRow(s, 2, 'Conclusion', 5);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(files).toHaveLength(1);
    expect(files[0].filename).toBe('My Report_bookmarked.pdf');
    expect((await readOutline(files[0].bytes)).map((o) => [o.title, o.pageIndex])).toEqual([
      ['Introduction', 0],
      ['Methods', 2],
      ['Conclusion', 4],
    ]);
    expect(await pageTexts(files[0].bytes)).toEqual(['Page 1', 'Page 2', 'Page 3', 'Page 4', 'Page 5']);
    expect(s.pageErrors).toEqual([]);
    await s.close();
  });

  it('page numbers outside the document are clamped to the last / first page', async () => {
    const s = await ToolSession.open(browser, 'add-bookmarks');
    await s.upload(pdfUpload(await makePdf({ pages: 3 })));
    await waitForEditor(s);
    await setRow(s, 0, 'Too far', 99);
    await addRow(s);
    await setRow(s, 1, 'Zero', 0);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const [file] = await s.download();
    expect((await readOutline(file.bytes)).map((o) => [o.title, o.pageIndex])).toEqual([
      ['Too far', 2],
      ['Zero', 0],
    ]);
    await s.close();
  });

  it('empty title is saved as "Untitled"; removing a row really removes it', async () => {
    const s = await ToolSession.open(browser, 'add-bookmarks');
    await s.upload(pdfUpload(await makePdf({ pages: 3 })));
    await waitForEditor(s);
    await setRow(s, 0, '', 1);
    await addRow(s);
    await setRow(s, 1, 'Delete me', 2);
    await addRow(s);
    await setRow(s, 2, 'Keep', 3);
    await s.page.getByRole('button', { name: 'Remove bookmark' }).nth(1).click();
    expect(await titleInputs(s).count()).toBe(2);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const [file] = await s.download();
    expect((await readOutline(file.bytes)).map((o) => [o.title, o.pageIndex])).toEqual([
      ['Untitled', 0],
      ['Keep', 2],
    ]);
    await s.close();
  });

  it('existing outline is replaced (as the hint in the UI says)', async () => {
    const src = await makeOutlinePdf(
      [{ title: 'Old A', pageIndex: 0, children: [{ title: 'Old A.1', pageIndex: 1 }] }, { title: 'Old B', pageIndex: 2 }],
      { pages: 3 },
    );
    const s = await ToolSession.open(browser, 'add-bookmarks');
    await s.upload(pdfUpload(src));
    await waitForEditor(s);
    await s.page.waitForTimeout(1500); // a fix may pre-fill the editor from the PDF's outline asynchronously
    const preloaded = await titleInputs(s).evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
    await setRow(s, 0, 'Fresh', 2);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const [file] = await s.download();
    const outline = await readOutline(file.bytes);
    if (preloaded.includes('Old A')) {
      // Editor pre-filled with the existing outline ("edit" mode): renaming row 0 must keep the other entries.
      const flatten = (items: ReadOutline[]): string[] => items.flatMap((i) => [i.title, ...flatten(i.items)]);
      const titles = flatten(outline);
      expect(titles).toContain('Fresh');
      expect(titles).toContain('Old B');
      expect(titles).not.toContain('Old A');
    } else {
      // Current behaviour: the list typed in the editor replaces whatever the PDF had (the grey hint says so).
      expect(outline).toEqual([{ title: 'Fresh', pageIndex: 1, items: [] }]);
    }
    await s.close();
  });

  it('BUG: "Create or EDIT bookmarks" – bookmarks already in the uploaded PDF are loaded into the editor', async () => {
    const src = await makeOutlinePdf(
      [{ title: 'Existing chapter', pageIndex: 0 }, { title: 'Existing appendix', pageIndex: 2 }],
      { pages: 3 },
    );
    const s = await ToolSession.open(browser, 'add-bookmarks');
    await s.upload(pdfUpload(src));
    await waitForEditor(s);
    await s.page.waitForTimeout(1500);
    const values = await titleInputs(s).evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
    expect(values).toEqual(['Existing chapter', 'Existing appendix']);
    await s.close();
  });

  it('BUG: Cyrillic bookmark title typed in the UI is readable in the downloaded PDF', async () => {
    const s = await ToolSession.open(browser, 'add-bookmarks', 'uk');
    await s.upload(pdfUpload(await makePdf({ pages: 2 })));
    await s.page.locator('input[type="number"]').first().waitFor({ state: 'visible', timeout: 15_000 });
    const title = s.page.locator('div.flex.items-center.gap-2:has(input[type="number"]) input[type="text"]').first();
    await title.fill('Розділ 1. Вступ');
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const [file] = await s.download();
    expect((await readOutline(file.bytes)).map((o) => o.title)).toEqual(['Розділ 1. Вступ']);
    await s.close();
  });

  it('BUG: a title like "1) Introduction" must not produce a PDF that readers cannot open', async () => {
    const s = await ToolSession.open(browser, 'add-bookmarks');
    await s.upload(pdfUpload(await makePdf({ pages: 2 })));
    await waitForEditor(s);
    await setRow(s, 0, '1) Introduction', 1);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const [file] = await s.download();
    // pdfjs throws "Invalid Root reference" on the current output
    expect(await pageTexts(file.bytes)).toEqual(['Page 1', 'Page 2']);
    expect((await readOutline(file.bytes)).map((o) => o.title)).toEqual(['1) Introduction']);
    await s.close();
  });

  it('Start Over resets the editor; second run does not carry rows from the first', async () => {
    const s = await ToolSession.open(browser, 'add-bookmarks');
    await s.upload(pdfUpload(await makePdf({ pages: 4 })));
    await waitForEditor(s);
    await setRow(s, 0, 'First run', 4);
    await addRow(s);
    await setRow(s, 1, 'First run b', 2);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    await s.page.getByRole('button', { name: 'Start Over' }).click();
    await s.upload(pdfUpload(await makePdf({ pages: 2 }), 'second.pdf'));
    await waitForEditor(s);
    const values = await titleInputs(s).evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
    expect(values).toEqual(['Chapter 1']);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const [file] = await s.download();
    expect(file.filename).toBe('second_bookmarked.pdf');
    expect((await readOutline(file.bytes)).map((o) => [o.title, o.pageIndex])).toEqual([['Chapter 1', 0]]);
    await s.close();
  });

  it('removing the file and uploading a shorter one does not keep page numbers beyond the new document', async () => {
    const s = await ToolSession.open(browser, 'add-bookmarks');
    await s.upload(pdfUpload(await makePdf({ pages: 6 }), 'long.pdf'));
    await waitForEditor(s);
    await setRow(s, 0, 'Deep', 6);
    // replace the file without Start Over
    await s.upload(pdfUpload(await makePdf({ pages: 2 }), 'short.pdf'));
    await s.page.getByText('2 pages in document').waitFor({ state: 'visible', timeout: 15_000 });
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const [file] = await s.download();
    const outline = await readOutline(file.bytes);
    expect(outline).toHaveLength(1);
    expect(outline[0].pageIndex).toBeLessThanOrEqual(1);
    await s.close();
  });

  it('corrupt / non-PDF upload ends in a visible error, not a spinner or a crash', async () => {
    const s = await ToolSession.open(browser, 'add-bookmarks');
    await s.upload([{ name: 'broken.pdf', mimeType: 'application/pdf', bytes: new TextEncoder().encode('%PDF-1.4 garbage') }]);
    await s.page.waitForTimeout(1000);
    await s.run();
    const r = await s.waitForResult(20_000);
    expect(r.status).toBe('error');
    expect(s.pageErrors).toEqual([]);
    await s.close();
  });

  it('BUG: password-protected PDF – the error must say so instead of "Could not read the PDF page count. Please re-upload the file."', async () => {
    const s = await ToolSession.open(browser, 'add-bookmarks');
    await s.upload(pdfUpload(await makeEncryptedLookingPdf(), 'locked.pdf'));
    await s.page.waitForTimeout(1500);
    await s.run();
    const r = await s.waitForResult(20_000);
    expect(r.status).toBe('error');
    if (r.status === 'error') {
      expect(r.message).toMatch(/password|encrypt|protected/i);
      expect(r.message).not.toMatch(/re-upload/i);
      // pdf-lib's raw EncryptedPDFError text is developer-facing ("... use PDFDocument.load(..., { ignoreEncryption: true }) ...")
      // and must not be shown to the user verbatim.
      expect(r.message).not.toMatch(/ignoreEncryption|PDFDocument/);
    }
    await s.close();
  });

  it('BUG: a valid PDF whose File.type is empty (common for drag&drop on some OSes) can still be processed', async () => {
    const s = await ToolSession.open(browser, 'add-bookmarks');
    await s.upload([{ name: 'doc.pdf', mimeType: 'application/octet-stream', bytes: await makePdf({ pages: 2 }) }]);
    await s.page.waitForTimeout(1500);
    await s.run();
    expect(await s.waitForResult(20_000)).toEqual({ status: 'complete' });
    await s.close();
  });
});
