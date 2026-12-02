/**
 * convert-d (html-to-pdf, word-to-pdf, excel-to-pdf) — shared E2E plumbing. NOT a test file.
 *
 * Problem: the three tools are listed in ToolsPanel but are missing from app/data/toolsMeta.ts,
 * and app/[locale]/tools/[toolId]/page.tsx uses dynamicParams=false, so /en/tools/<id> is a hard
 * 404 (see convert-d.routing.e2e.test.ts — that is the regression test for the routing bug).
 *
 * To still exercise the REAL production ToolView for these tools today, `openTool` falls back to a
 * shim when the page 404s: it answers the document request with the HTML of /en/tools/merge in
 * which only the `toolId` route param inside the RSC flight data is rewritten. The client bundle
 * is identical for every tool id, so React re-renders the genuine ToolView for the requested tool
 * (at the cost of hydration-mismatch errors #418/#423/#425, which `realErrors` filters out).
 * As soon as the routing bug is fixed the shim is never used.
 */
import type { Browser } from 'playwright-core';
import { BASE_URL, ToolSession } from '../helpers/browser';

export const HYDRATION_NOISE = /Minified React error #(418|423|425)|hydrat/i;

export async function toolPageStatus(toolId: string, locale = 'en'): Promise<number> {
  const res = await fetch(`${BASE_URL}/${locale}/tools/${toolId}`, { redirect: 'manual' });
  return res.status;
}

/** The shared server is busy while many auditors run; `networkidle` occasionally times out. */
async function openWithRetry(browser: Browser, toolId: string, locale: string, attempts = 3): Promise<ToolSession> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await ToolSession.open(browser, toolId, locale);
    } catch (err) {
      lastErr = err;
      if (!/Timeout/i.test(String(err))) throw err;
    }
  }
  throw lastErr;
}

/** 'complete' or the error text shown to the user — makes assertion output self-explanatory. */
export function outcome(result: { status: 'complete' } | { status: 'error'; message: string }): string {
  return result.status === 'complete' ? 'complete' : `error: ${result.message}`;
}

export interface OpenedTool {
  session: ToolSession;
  /** true when the real page was a 404 and the merge-page shim had to be used */
  shimmed: boolean;
}

export async function openTool(browser: Browser, toolId: string, locale = 'en'): Promise<OpenedTool> {
  const status = await toolPageStatus(toolId, locale);
  if (status < 400) {
    return { session: await openWithRetry(browser, toolId, locale), shimmed: false };
  }
  const donor = await (await fetch(`${BASE_URL}/${locale}/tools/merge`)).text();
  const html = donor
    .split('\\"toolId\\",\\"merge\\"').join(`\\"toolId\\",\\"${toolId}\\"`)
    .split('\\\\\\"toolId\\\\\\":\\\\\\"merge\\\\\\"').join(`\\\\\\"toolId\\\\\\":\\\\\\"${toolId}\\\\\\"`);
  const shimBrowser = {
    newContext: async (opts: any) => {
      const ctx = await browser.newContext(opts);
      await ctx.route(`**/${locale}/tools/${toolId}`, async (route) => {
        if (route.request().resourceType() !== 'document') return route.continue();
        await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html });
      });
      return ctx;
    },
  } as unknown as Browser;
  const session = await openWithRetry(shimBrowser, toolId, locale);
  await session.page.locator(`#tool-file-input-${toolId}`).waitFor({ state: 'attached', timeout: 20_000 });
  return { session, shimmed: true };
}

/** Runtime exceptions of the page minus the hydration noise the shim causes. */
export function realErrors(session: ToolSession): string[] {
  return session.pageErrors.filter((e) => !HYDRATION_NOISE.test(e));
}

export interface TextItem { str: string; x: number; y: number; size: number; width: number }

/** Positioned text items per page (pdfjs legacy build, Node side). */
export async function pageItems(bytes: Uint8Array): Promise<TextItem[][]> {
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.js');
  const lib = pdfjs.getDocument ? pdfjs : pdfjs.default;
  const doc = await lib.getDocument({ data: new Uint8Array(bytes), verbosity: 0, useSystemFonts: true }).promise;
  const out: TextItem[][] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const content = await page.getTextContent();
    out.push(
      content.items
        .filter((it: any) => it.str && it.str.trim())
        .map((it: any) => ({ str: it.str, x: it.transform[4], y: it.transform[5], size: Math.abs(it.transform[3]), width: it.width })),
    );
  }
  await doc.destroy();
  return out;
}
