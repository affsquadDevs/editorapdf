/**
 * Headless-Chrome driver for the real tool pages (/en/tools/<toolId>).
 * Uses the system Chrome through playwright-core, so no browser download is needed.
 *
 * The server under test is taken from E2E_BASE_URL (default http://localhost:3100).
 */
import { chromium, type Browser, type BrowserContext, type Page, type Download } from 'playwright-core';

export const BASE_URL = process.env.E2E_BASE_URL ?? 'http://localhost:3100';

export interface UploadFile {
  name: string;
  mimeType: string;
  bytes: Uint8Array;
}

export interface DownloadedFile {
  filename: string;
  bytes: Uint8Array;
}

export async function launchBrowser(): Promise<Browser> {
  return chromium.launch({ channel: 'chrome', headless: true });
}

export class ToolSession {
  readonly consoleErrors: string[] = [];
  readonly pageErrors: string[] = [];
  private readonly downloads: Download[] = [];

  private constructor(
    readonly context: BrowserContext,
    readonly page: Page,
    readonly toolId: string,
  ) {}

  static async open(browser: Browser, toolId: string, locale = 'en'): Promise<ToolSession> {
    const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1366, height: 900 } });
    const page = await context.newPage();
    const session = new ToolSession(context, page, toolId);
    page.on('console', (msg) => {
      if (msg.type() === 'error') session.consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => session.pageErrors.push(String(err)));
    page.on('download', (d) => session.downloads.push(d));
    const res = await page.goto(`${BASE_URL}/${locale}/tools/${toolId}`, { waitUntil: 'networkidle' });
    if (!res || res.status() >= 400) {
      throw new Error(`GET /${locale}/tools/${toolId} -> HTTP ${res?.status()}`);
    }
    return session;
  }

  /** Main upload input of the tool (the big drop zone). */
  async upload(files: UploadFile[]): Promise<void> {
    await this.page.setInputFiles(
      `#tool-file-input-${this.toolId}`,
      files.map((f) => ({ name: f.name, mimeType: f.mimeType, buffer: Buffer.from(f.bytes) })),
    );
  }

  /** The full-width primary button that runs the tool. */
  actionButton() {
    return this.page.locator('button.btn-primary.btn-lg.w-full').last();
  }

  async run(): Promise<void> {
    const btn = this.actionButton();
    await btn.waitFor({ state: 'visible', timeout: 15_000 });
    await btn.click();
  }

  /** Resolves 'complete' when the green "Done!" card shows, or 'error' with the message. */
  async waitForResult(timeout = 120_000): Promise<{ status: 'complete' } | { status: 'error'; message: string }> {
    const done = this.page.locator('div[class*="border-success-500"] h3').first();
    const error = this.page.locator('div[class*="border-error-500"] p[class*="text-error-400"]').first();
    const winner = await Promise.race([
      done.waitFor({ state: 'visible', timeout }).then(() => 'complete' as const),
      error.waitFor({ state: 'visible', timeout }).then(() => 'error' as const),
    ]);
    if (winner === 'complete') return { status: 'complete' };
    return { status: 'error', message: (await error.textContent()) ?? '' };
  }

  async errorText(): Promise<string | null> {
    const error = this.page.locator('div[class*="border-error-500"] p[class*="text-error-400"]').first();
    return (await error.count()) ? error.textContent() : null;
  }

  /** Clicks the Download button on the "Done!" card and returns every file the page saved. */
  async download(settleMs = 1500): Promise<DownloadedFile[]> {
    const before = this.downloads.length;
    const btn = this.page.locator('div[class*="border-success-500"] button.btn-primary').first();
    await btn.click();
    const start = Date.now();
    while (this.downloads.length === before && Date.now() - start < 30_000) {
      await this.page.waitForTimeout(100);
    }
    await this.page.waitForTimeout(settleMs); // multi-file tools fire several downloads
    return this.collect(before);
  }

  /** Files downloaded since index `from` (use for tools that download outside the Done card). */
  async collect(from = 0): Promise<DownloadedFile[]> {
    const out: DownloadedFile[] = [];
    for (const d of this.downloads.slice(from)) {
      const stream = await d.createReadStream();
      const chunks: Buffer[] = [];
      for await (const chunk of stream) chunks.push(chunk as Buffer);
      out.push({ filename: d.suggestedFilename(), bytes: new Uint8Array(Buffer.concat(chunks)) });
    }
    return out;
  }

  async close(): Promise<void> {
    await this.context.close();
  }
}
