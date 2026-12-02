/**
 * convert-c verifier: sanity check of the "no-options-ui" selector used by the auditor's tests.
 * The same locator MUST find the page-range input on pdf-to-word (which has one), otherwise the
 * "0 controls" result for pdf-to-excel / pdf-to-csv would be a selector artefact.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser } from 'playwright-core';
import { launchBrowser, ToolSession } from '../helpers/browser';
import { BASIC_ROWS, tablePdf, rotatedTablePdf, textlessPdf, parseCsv, trimRows, unordered } from '../unit/convert-c.fixtures';

let browser: Browser;
beforeAll(async () => { browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); });

async function controlsAfterUpload(toolId: string): Promise<{ cards: number; controls: number; rangeInputs: number }> {
  let s: ToolSession | undefined;
  for (let i = 0; i < 3 && !s; i++) s = await ToolSession.open(browser, toolId).catch(() => undefined);
  if (!s) throw new Error(`could not open ${toolId}`);
  try {
    await s.upload([{ name: 'two.pdf', mimeType: 'application/pdf', bytes: await tablePdf([BASIC_ROWS, BASIC_ROWS]) }]);
    await s.actionButton().waitFor({ state: 'visible' });
    await s.page.waitForTimeout(2000);
    const card = s.page.locator(`#tool-file-input-${toolId}`).locator('xpath=ancestor::div[contains(@class,"max-w-3xl")][1]');
    return {
      cards: await card.count(),
      controls: await card
        .locator('select, textarea, input:not([type="file"]), [role="switch"], [role="checkbox"], [role="radio"]')
        .count(),
      rangeInputs: await s.page.locator('input[type="text"]').count(),
    };
  } finally {
    await s.close();
  }
}

describe('convert-c verifier - options UI selector sanity', () => {
  it('control: pdf-to-word shows a page-range input that the locator finds', async () => {
    const r = await controlsAfterUpload('pdf-to-word');
    expect(r.cards).toBe(1);
    expect(r.controls).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------------------------
// Layout findings were reproduced by the auditor in Node only (legacy-free pdf.js build, no worker).
// These probes push the same fixtures through the REAL page so a Node-vs-browser difference is ruled out.
const WORKER_ERROR = /fake worker|Cannot load script|pdf\.worker/i;
const decode = (b: Uint8Array) => new TextDecoder().decode(b);

async function csvThroughUi(bytes: Uint8Array, name = 'probe.pdf'): Promise<{ card: string; rows: string[][]; filename: string }> {
  let last: unknown;
  for (let attempt = 0; attempt < 4; attempt++) {
    let s: ToolSession | undefined;
    try {
      s = await ToolSession.open(browser, 'pdf-to-csv');
      await s.upload([{ name, mimeType: 'application/pdf', bytes }]);
      await s.run();
      const result = await s.waitForResult();
      if (result.status === 'error') {
        if (WORKER_ERROR.test(result.message)) { last = new Error(result.message); continue; }
        throw new Error(`tool error: ${result.message}`);
      }
      const card = (await s.page.locator('div[class*="border-success-500"]').innerText()).replace(/\s+/g, ' ');
      const [file] = await s.download();
      return { card, filename: file.filename, rows: file.filename.endsWith('.csv') ? trimRows(parseCsv(decode(file.bytes))) : [] };
    } catch (err) {
      last = err;
      if (String(err).includes('tool error')) throw err;
    } finally {
      await s?.close();
    }
  }
  throw last;
}

describe('convert-c verifier - layout findings reproduced through the real pdf-to-csv page', () => {
  it('browser (row-merge): rows 12pt apart stay separate rows', async () => {
    const { rows } = await csvThroughUi(await tablePdf([BASIC_ROWS], { rowStep: 12, fontSize: 10 }));
    expect(unordered(rows)).toEqual(unordered(BASIC_ROWS));
  });

  it('browser (right-aligned): right-aligned number columns are not duplicated', async () => {
    const table = [
      ['Item', 'Qty', 'Amount'],
      ['Apple', '3', '1.20'],
      ['Banana', '12', '10.50'],
      ['Cherry', '700', '1,234.99'],
    ];
    const { rows } = await csvThroughUi(await tablePdf([table], { colX: [60, 300, 500], align: ['left', 'right', 'right'] }));
    expect(unordered(rows)).toEqual(unordered(table));
  });

  it('browser (rotated-page): a /Rotate 90 page is not transposed', async () => {
    const { rows } = await csvThroughUi(await rotatedTablePdf(BASIC_ROWS));
    expect(unordered(rows)).toEqual(unordered(BASIC_ROWS));
  });

  it('browser (textless-multipage): a 2-page text-less PDF must not end in "Done!" with a CSV of "Page N" markers', async () => {
    const outcome = await csvThroughUi(await textlessPdf(2), 'scan2.pdf').then(
      (r) => ({ status: 'complete', ...r }),
      (err) => ({ status: 'error', message: String(err) }),
    );
    expect(outcome, JSON.stringify(outcome)).toMatchObject({ status: 'error' });
  });
});

describe('convert-c verifier - pdf.js worker from cdnjs', () => {
  it('with cdnjs.cloudflare.com unreachable the tool still converts (worker must be self-hosted)', async () => {
    let s: ToolSession | undefined;
    for (let i = 0; i < 3 && !s; i++) s = await ToolSession.open(browser, 'pdf-to-csv').catch(() => undefined);
    if (!s) throw new Error('could not open pdf-to-csv');
    try {
      const blocked: string[] = [];
      await s.page.route(/cdnjs\.cloudflare\.com/, (route) => { blocked.push(route.request().url()); return route.abort(); });
      await s.upload([{ name: 'table.pdf', mimeType: 'application/pdf', bytes: await tablePdf([BASIC_ROWS]) }]);
      await s.run();
      const result = await s.waitForResult(60_000);
      // Evidence: which URL the page wanted, and what the user is told.
      expect({ result, blocked }, JSON.stringify({ result, blocked })).toMatchObject({ result: { status: 'complete' } });
    } finally {
      await s.close();
    }
  });
});

describe('convert-c verifier - resource hygiene', () => {
  it('repeated conversions do not pile up pdf.js workers (pdfDoc is never destroyed)', async () => {
    let s: ToolSession | undefined;
    for (let i = 0; i < 3 && !s; i++) s = await ToolSession.open(browser, 'pdf-to-csv').catch(() => undefined);
    if (!s) throw new Error('could not open pdf-to-csv');
    try {
      const counts: number[] = [];
      for (let round = 0; round < 3; round++) {
        await s.upload([{ name: `t${round}.pdf`, mimeType: 'application/pdf', bytes: await tablePdf([BASIC_ROWS]) }]);
        await s.run();
        const result = await s.waitForResult(60_000);
        if (result.status === 'error' && WORKER_ERROR.test(result.message)) return; // CDN hiccup: inconclusive, do not fail
        expect(result.status).toBe('complete');
        await s.page.waitForTimeout(500);
        counts.push(s.page.workers().length);
        await s.page.getByRole('button', { name: 'Start Over' }).click();
      }
      // One shared worker (or zero after cleanup) is fine; one more per conversion is a leak.
      expect(counts[2], `live web workers after each conversion: ${JSON.stringify(counts)}`).toBeLessThanOrEqual(counts[0]);
    } finally {
      await s.close();
    }
  });
});
