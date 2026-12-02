/**
 * Cross-tool checks for the "enhance-c" group: crop, resize, flatten, remove-annotations.
 * Bad-input handling: what does the END USER read when the upload cannot be processed?
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser } from 'playwright-core';
import { PDFDocument } from 'pdf-lib';
import { launchBrowser, ToolSession } from '../helpers/browser';
import { makePdf, makePng } from '../helpers/fixtures';

const TOOLS = ['crop', 'resize', 'flatten', 'remove-annotations'] as const;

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

/** A structurally valid PDF whose trailer carries an /Encrypt dictionary (pdf-lib refuses to load it). */
async function makeEncryptedPdf(): Promise<Uint8Array> {
  const d = await PDFDocument.load(await makePdf({ pages: 1 }));
  const bytes = await d.save({ useObjectStreams: false });
  const s = Buffer.from(bytes).toString('latin1');
  const dictStart = s.indexOf('<<', s.lastIndexOf('trailer'));
  const out =
    s.slice(0, dictStart + 2) +
    ' /Encrypt << /Filter /Standard /V 1 /R 2 /O (aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa) /U (bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb) /P -4 >> ' +
    s.slice(dictStart + 2);
  return new Uint8Array(Buffer.from(out, 'latin1'));
}

async function runAndGetError(toolId: string, file: { name: string; mimeType: string; bytes: Uint8Array }): Promise<string> {
  const s = await openTool(toolId);
  try {
    await s.upload([file]);
    await s.run();
    const result = await s.waitForResult(30_000);
    expect(result.status).toBe('error');
    return result.status === 'error' ? result.message : '';
  } finally {
    await s.close();
  }
}

describe.each(TOOLS)('%s - unusable uploads', (toolId) => {
  it('a password-protected PDF gives a human-readable message (not pdf-lib developer text)', async () => {
    const message = await runAndGetError(toolId, { name: 'encrypted.pdf', mimeType: 'application/pdf', bytes: await makeEncryptedPdf() });
    expect(message).not.toMatch(/PDFDocument\.load|ignoreEncryption/);
    expect(message).toMatch(/password|encrypted|protected/i);
  });

  it('a non-PDF upload gives a human-readable message (not a parser offset dump)', async () => {
    const message = await runAndGetError(toolId, { name: 'photo.png', mimeType: 'image/png', bytes: await makePng() });
    expect(message).not.toMatch(/line:\d+ col:\d+ offset=\d+/);
    expect(message).toMatch(/pdf/i);
  });
});

const ENGLISH_UPLOAD_LABEL: Record<(typeof TOOLS)[number], string> = {
  crop: 'Drop a PDF file to crop',
  resize: 'Drop a PDF file to resize',
  flatten: 'Drop a PDF file to flatten',
  'remove-annotations': 'Drop a PDF to remove annotations',
};
const ENGLISH_ACTION_LABEL: Record<(typeof TOOLS)[number], string> = {
  crop: 'Crop Pages',
  resize: 'Resize Pages',
  flatten: 'Flatten PDF',
  'remove-annotations': 'Remove Annotations',
};

describe.each(TOOLS)('%s - localisation of the tool view (uk)', (toolId) => {
  it('the Ukrainian page does not fall back to the English upload label / action button', async () => {
    let s: ToolSession | null = null;
    let lastErr: unknown;
    for (let attempt = 0; attempt < 4 && !s; attempt++) {
      try { s = await ToolSession.open(browser, toolId, 'uk'); } catch (err) { lastErr = err; }
    }
    if (!s) throw lastErr;
    try {
      const body = (await s.page.locator('body').innerText()) ?? '';
      expect(body).not.toContain(ENGLISH_UPLOAD_LABEL[toolId]);
      await s.upload([{ name: 'doc.pdf', mimeType: 'application/pdf', bytes: await makePdf({ pages: 1 }) }]);
      await s.actionButton().waitFor({ state: 'visible', timeout: 15_000 });
      expect(((await s.actionButton().textContent()) ?? '').trim()).not.toBe(ENGLISH_ACTION_LABEL[toolId]);
    } finally {
      await s.close();
    }
  });
});
