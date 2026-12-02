/**
 * Small driver shared by the enhance-a e2e tests (compress, optimize-images, remove-images).
 * Not a test file.
 */
import type { Browser, Page } from 'playwright-core';
import { ToolSession, type DownloadedFile } from '../helpers/browser';

export interface RunResult {
  status: 'complete' | 'error';
  message?: string;
  files: DownloadedFile[];
  pageErrors: string[];
  consoleErrors: string[];
  doneText: string;
}

/** The shared test server can be slow when many suites hit it at once: retry the initial navigation. */
export async function openTool(browser: Browser, toolId: string, attempts = 3): Promise<ToolSession> {
  let lastError: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await ToolSession.open(browser, toolId);
    } catch (e) {
      lastError = e;
    }
  }
  throw lastError;
}

export async function runTool(
  browser: Browser,
  toolId: string,
  upload: { name: string; bytes: Uint8Array; mimeType?: string },
  setup?: (page: Page) => Promise<void>,
): Promise<RunResult> {
  const s = await openTool(browser, toolId);
  try {
    await s.upload([{ name: upload.name, mimeType: upload.mimeType ?? 'application/pdf', bytes: upload.bytes }]);
    if (setup) await setup(s.page);
    await s.run();
    const res = await s.waitForResult();
    let files: DownloadedFile[] = [];
    let doneText = '';
    if (res.status === 'complete') {
      doneText = (await s.page.locator('div[class*="border-success-500"]').first().innerText()).replace(/\s+/g, ' ');
      files = await s.download();
    }
    return {
      status: res.status,
      message: res.status === 'error' ? res.message : undefined,
      files,
      pageErrors: [...s.pageErrors],
      consoleErrors: [...s.consoleErrors],
      doneText,
    };
  } finally {
    await s.close();
  }
}

/** React-controlled <input type="range">: set through the native setter so onChange fires. */
export async function setRange(page: Page, value: number): Promise<void> {
  await page.locator('input[type="range"]').first().evaluate((el, v) => {
    const input = el as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setter.call(input, String(v));
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
}

export async function clickButtonWithText(page: Page, text: string | RegExp): Promise<void> {
  await page.getByRole('button', { name: text }).first().click();
}
