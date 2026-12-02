/**
 * Browser-side helpers for the organize-a audit (merge, split, delete-pages, extract-pages).
 * Not a test file - imported by the organize-a e2e tests only.
 */
import type { Browser, Page } from 'playwright-core';
import { ToolSession, type UploadFile } from '../helpers/browser';

/**
 * ToolSession.open waits for "networkidle"; the production page also loads third-party ad scripts,
 * which occasionally stalls that wait on a busy machine. Retry once instead of failing the test.
 */
export async function openSession(browser: Browser, toolId: string): Promise<ToolSession> {
  try {
    return await ToolSession.open(browser, toolId);
  } catch (e) {
    if (!/Timeout/i.test(String(e))) throw e;
    return ToolSession.open(browser, toolId);
  }
}

/**
 * Page errors raised by the app itself. The ad scripts on the page sporadically reject a promise with
 * `undefined` ("Uncaught (in promise) undefined"); that is unrelated to the tool under test.
 */
export function appErrors(s: ToolSession): string[] {
  return s.pageErrors.filter((e) => !/^(Error: )?Uncaught \(in promise\) undefined$/.test(e.trim()) && e.trim() !== 'undefined');
}

export const pdfUpload = (name: string, bytes: Uint8Array): UploadFile => ({ name, mimeType: 'application/pdf', bytes });

/** The numbered page buttons of <PageSelector> (delete-pages / extract-pages). */
export function pageGrid(page: Page) {
  return page.locator('div.grid.grid-cols-5 > button');
}

export async function waitForPageGrid(page: Page, expectedPages: number, timeout = 15_000) {
  await page.waitForFunction(
    (n) => document.querySelectorAll('div.grid.grid-cols-5 > button').length === n,
    expectedPages,
    { timeout },
  );
}

export async function clickPages(page: Page, pages: number[]) {
  for (const p of pages) {
    await pageGrid(page).nth(p - 1).click();
  }
}

/** 1-based page numbers currently highlighted in <PageSelector>. */
export async function selectedPages(page: Page): Promise<number[]> {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll('div.grid.grid-cols-5 > button'))
      .map((b, i) => ((b as HTMLElement).className.includes('border-primary-500 ') || (b as HTMLElement).className.includes('bg-primary-500/30') ? i + 1 : 0))
      .filter((n) => n > 0),
  );
}

/** Adds a range card to <PageRangeSelector> (split) and sets From / To through the dropdowns. */
export async function addSplitRange(page: Page, from: number, to: number) {
  const cards = page.locator('div.space-y-2 > div.p-4.rounded-lg');
  const before = await cards.count();
  await page.getByRole('button', { name: /add another range/i }).click();
  await page.waitForFunction((n) => document.querySelectorAll('div.space-y-2 > div.p-4.rounded-lg').length === n + 1, before);
  const card = cards.nth(before);
  if (from !== 1) {
    await card.locator('div.flex-1').nth(0).locator('div.relative > button').click();
    await card.locator('div.flex-1').nth(0).getByRole('button', { name: new RegExp(`^Page ${from}$`) }).click();
  }
  const currentTo = Number((await card.locator('div.flex-1').nth(1).locator('div.relative > button span').first().textContent()) ?? '0');
  if (currentTo !== to) {
    await card.locator('div.flex-1').nth(1).locator('div.relative > button').click();
    await card.locator('div.flex-1').nth(1).getByRole('button', { name: new RegExp(`^Page ${to}$`) }).click();
  }
  // let the value <-> ranges round trip inside PageRangeSelector settle
  await page.waitForTimeout(150);
}

/** Text of the yellow warning box under the page selector (null when absent). */
export async function rangeWarning(page: Page): Promise<string | null> {
  const box = page.locator('div[class*="bg-warning-500/10"] p').first();
  return (await box.count()) ? box.textContent() : null;
}

/** File names shown in the "N files selected" list, top to bottom. */
export async function listedFiles(page: Page): Promise<string[]> {
  return page.locator('div.group p.truncate').allTextContents();
}

/** State of the run button once React has flushed the selector -> ToolView state round trip. */
export async function isRunEnabled(s: ToolSession): Promise<boolean> {
  await s.page.waitForTimeout(300);
  const btn = s.actionButton();
  if (!(await btn.count())) return false;
  return btn.isEnabled();
}

export async function startOver(page: Page) {
  await page.getByRole('button', { name: /start over/i }).click();
}
