/**
 * Playwright driver for the full-page editor (/en/edit). Not a test file.
 * Selectors come from app/components/{UploadArea,Toolbar,EditToolbar,Thumbnails,PdfViewer,
 * AdvancedOverlayLayer,ExportButton,ConfirmDialog}.tsx.
 */
import path from 'node:path';
import type { Browser, BrowserContext, Page, Download, Locator } from 'playwright-core';
import { BASE_URL } from '../helpers/browser';

const PDF_WORKER = path.resolve(import.meta.dirname, '../../node_modules/pdfjs-dist/build/pdf.worker.min.js');

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type ExportResult = { status: 'downloaded'; filename: string; bytes: Uint8Array } | { status: 'failed'; message: string };

export const TOOL_TITLES = {
  select: 'Select and move items',
  text: 'Add or edit text',
  image: 'Add images',
  shape: 'Draw shapes',
  signature: 'Add signature',
} as const;

export class EditorSession {
  readonly consoleErrors: string[] = [];
  readonly pageErrors: string[] = [];
  readonly downloads: Download[] = [];

  private constructor(
    readonly context: BrowserContext,
    readonly page: Page,
  ) {}

  static async open(
    browser: Browser,
    opts: { viewport?: { width: number; height: number }; path?: string; installClock?: boolean; touch?: boolean } = {},
  ): Promise<EditorSession> {
    const context = await browser.newContext({
      acceptDownloads: true,
      viewport: opts.viewport ?? { width: 1366, height: 900 },
      ...(opts.touch ? { hasTouch: true, isMobile: true } : {}),
    });
    // Determinism: the app loads the pdf.js worker from cdnjs and the page pulls ads/analytics.
    // Serve the (identical, same-version) worker from node_modules and drop other third-party traffic.
    await context.route(/^https?:\/\/(?!localhost|127\.0\.0\.1)/, async (route) => {
      const url = route.request().url();
      if (/cdnjs\.cloudflare\.com\/ajax\/libs\/pdf\.js\/.*pdf\.worker(\.min)?\.js/.test(url)) {
        await route.fulfill({ path: PDF_WORKER, contentType: 'application/javascript', headers: { 'access-control-allow-origin': '*' } });
      } else {
        await route.abort();
      }
    });
    const page = await context.newPage();
    const s = new EditorSession(context, page);
    page.on('console', (msg) => {
      if (msg.type() !== 'error') return;
      const t = msg.text();
      // third-party noise of the production page (ads / CSP report-only)
      if (/Content Security Policy|googlesyndication|doubleclick|adtrafficquality|trustpilot|Failed to load resource/i.test(t)) return;
      s.consoleErrors.push(t);
    });
    page.on('pageerror', (err) => s.pageErrors.push(String(err)));
    page.on('download', (d) => s.downloads.push(d));
    if (opts.installClock) await page.clock.install();
    const res = await page.goto(`${BASE_URL}${opts.path ?? '/en/edit'}`, { waitUntil: 'domcontentloaded' });
    if (!res || res.status() >= 400) throw new Error(`GET ${opts.path ?? '/en/edit'} -> HTTP ${res?.status()}`);
    await page.locator('#file-input').waitFor({ state: 'attached', timeout: 30_000 });
    // wait for hydration: the input gets its React onChange only after hydration
    await page.waitForFunction(() => {
      const el = document.querySelector('#file-input') as any;
      return !!el && Object.keys(el).some((k) => k.startsWith('__reactProps'));
    }, null, { timeout: 30_000 });
    return s;
  }

  async upload(bytes: Uint8Array, name = 'doc.pdf', mimeType = 'application/pdf'): Promise<void> {
    await this.page.setInputFiles('#file-input', { name, mimeType, buffer: Buffer.from(bytes) });
  }

  /** Upload and wait until the viewer has rendered the first page and the thumbnails. */
  async load(bytes: Uint8Array, name = 'doc.pdf'): Promise<void> {
    await this.upload(bytes, name);
    await this.canvas().waitFor({ state: 'visible', timeout: 30_000 });
    await this.settle();
  }

  /** Wait until no "Rendering page..." overlay / thumbnail spinner is showing. */
  async settle(): Promise<void> {
    await this.page.waitForFunction(
      () => {
        const canvas = document.querySelector('canvas.pdf-canvas-container') as HTMLCanvasElement | null;
        if (!canvas || canvas.width < 10) return false;
        const rendering = canvas.parentElement?.querySelector('.backdrop-blur-sm');
        return !rendering;
      },
      null,
      { timeout: 30_000 },
    );
    await this.page.waitForTimeout(300);
  }

  uploadError(): Locator {
    return this.page.locator('p.text-error-300');
  }

  canvas(): Locator {
    return this.page.locator('canvas.pdf-canvas-container');
  }

  layer(): Locator {
    return this.page.locator('canvas.pdf-canvas-container + div > div.absolute.inset-0');
  }

  thumbnails(): Locator {
    return this.page.locator('.thumbnail-item');
  }

  overlayItems(): Locator {
    return this.page.locator('.overlay-item');
  }

  async canvasBox(): Promise<Box> {
    const b = await this.canvas().boundingBox();
    if (!b) throw new Error('canvas not visible');
    return b;
  }

  async layerBox(): Promise<Box> {
    const b = await this.layer().boundingBox();
    if (!b) throw new Error('overlay layer not visible');
    return b;
  }

  async tool(name: keyof typeof TOOL_TITLES): Promise<void> {
    await this.page.locator(`button[title="${TOOL_TITLES[name]}"]`).click();
  }

  async shapeType(label: 'Rectangle' | 'Circle' | 'Line' | 'Arrow' | 'Highlight'): Promise<void> {
    await this.tool('shape');
    await this.page.locator(`button[title="${label}"]`).click();
  }

  /** Scroll the viewer so that the normalised point of the visible PAGE (canvas) is on screen, return its client coords. */
  async pagePoint(nx: number, ny: number): Promise<{ x: number; y: number }> {
    await this.page.evaluate(
      ([fx, fy]) => {
        const canvas = document.querySelector('canvas.pdf-canvas-container') as HTMLCanvasElement;
        const scroller = canvas.closest('.overflow-auto') as HTMLElement;
        const c = canvas.getBoundingClientRect();
        const s = scroller.getBoundingClientRect();
        const targetY = c.top + c.height * fy;
        const targetX = c.left + c.width * fx;
        scroller.scrollTop += targetY - (s.top + s.height / 2);
        scroller.scrollLeft += targetX - (s.left + s.width / 2);
      },
      [nx, ny],
    );
    await this.page.waitForTimeout(100);
    const c = await this.canvasBox();
    return { x: c.x + c.width * nx, y: c.y + c.height * ny };
  }

  /** Click on the page where the user sees the normalised point (relative to the rendered canvas). */
  async clickPage(nx: number, ny: number): Promise<void> {
    const p = await this.pagePoint(nx, ny);
    await this.page.mouse.click(p.x, p.y);
  }

  /** Mouse-drag on the page between two normalised points (both must fit in the viewport together). */
  async dragPage(from: [number, number], to: [number, number]): Promise<void> {
    const mid: [number, number] = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2];
    await this.pagePoint(mid[0], mid[1]);
    const c = await this.canvasBox();
    const a = { x: c.x + c.width * from[0], y: c.y + c.height * from[1] };
    const b = { x: c.x + c.width * to[0], y: c.y + c.height * to[1] };
    await this.page.mouse.move(a.x, a.y);
    await this.page.mouse.down();
    await this.page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 });
    await this.page.mouse.move(b.x, b.y, { steps: 4 });
    await this.page.mouse.up();
    await this.page.waitForTimeout(150);
  }

  /** Text tool -> click at the point -> (optionally) open the panel and replace the text. Leaves Select mode on. */
  async addText(nx: number, ny: number, text?: string): Promise<Locator> {
    const before = await this.overlayItems().count();
    await this.tool('text');
    await this.clickPage(nx, ny);
    await this.page.waitForFunction((n) => document.querySelectorAll('.overlay-item').length === n + 1, before, { timeout: 5_000 });
    const item = this.overlayItems().nth(before);
    if (text !== undefined) {
      await this.openPanel(item);
      await this.page.locator('.edit-panel textarea').fill(text);
      await this.closePanel();
    }
    return item;
  }

  async openPanel(item: Locator): Promise<void> {
    await item.scrollIntoViewIfNeeded();
    // centre of the box: the first ~6px at every edge/corner are resize handles
    await item.dblclick();
    await this.page.locator('.edit-panel').waitFor({ state: 'visible', timeout: 5_000 });
  }

  async closePanel(): Promise<void> {
    await this.page.locator('.edit-panel button', { hasText: /^Done$/ }).click();
    await this.page.locator('.edit-panel').waitFor({ state: 'hidden', timeout: 5_000 });
  }

  /** Image tool -> click at the point -> feed the hidden file input. */
  async addImage(nx: number, ny: number, bytes: Uint8Array, name: string, mimeType: string): Promise<Locator> {
    const before = await this.overlayItems().count();
    await this.tool('image');
    const chooser = this.page.waitForEvent('filechooser', { timeout: 10_000 });
    await this.clickPage(nx, ny);
    await (await chooser).setFiles({ name, mimeType, buffer: Buffer.from(bytes) });
    await this.page.waitForFunction((n) => document.querySelectorAll('.overlay-item').length === n + 1, before, { timeout: 10_000 });
    await this.tool('select');
    return this.overlayItems().nth(before);
  }

  /** On phones the page sidebar opens on top of everything; tap the backdrop to close it. */
  async closeMobileSidebar(): Promise<void> {
    const backdrop = this.page.locator('div.fixed.inset-0.bg-black\\/50');
    if (await backdrop.count()) {
      const vp = this.page.viewportSize()!;
      await backdrop.click({ position: { x: vp.width - 20, y: Math.round(vp.height / 2) } });
      await this.page.waitForTimeout(400);
    }
  }

  /** One-finger touch drag through CDP (Playwright's touchscreen can only tap). Needs `touch: true`. */
  async touchDrag(from: { x: number; y: number }, to: { x: number; y: number }, steps = 6): Promise<void> {
    const cdp = await this.context.newCDPSession(this.page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from.x, y: from.y }] });
    for (let i = 1; i <= steps; i++) {
      const x = from.x + ((to.x - from.x) * i) / steps;
      const y = from.y + ((to.y - from.y) * i) / steps;
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] });
      await this.page.waitForTimeout(30);
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await this.page.waitForTimeout(300);
    await cdp.detach();
  }

  /** HTML5 drag of one thumbnail onto another (both must be visible - use a tall viewport). */
  async dragThumbnail(from: number, to: number): Promise<void> {
    const a = await this.thumbnails().nth(from).boundingBox();
    const b = await this.thumbnails().nth(to).boundingBox();
    if (!a || !b) throw new Error('thumbnail not visible');
    await this.page.mouse.move(a.x + a.width / 2, a.y + 20);
    await this.page.mouse.down();
    await this.page.mouse.move(a.x + a.width / 2, a.y + 10, { steps: 3 });
    await this.page.mouse.move(b.x + b.width / 2, b.y + 40, { steps: 8 });
    await this.page.waitForTimeout(200);
    await this.page.mouse.up();
    await this.page.waitForTimeout(600);
  }

  async confirmDialog(buttonText: string | RegExp): Promise<void> {
    await this.page.locator('button', { hasText: buttonText }).last().click();
    await this.page.waitForTimeout(250);
  }

  async rotatePage(): Promise<void> {
    await this.page.locator('button[title="Rotate page 90° clockwise"]').click();
    await this.page.waitForTimeout(300);
    await this.settle();
  }

  async deleteCurrentPage(): Promise<void> {
    await this.page.locator('button[title="Delete page"]').click();
    await this.confirmDialog(/^Delete Page$/);
    await this.settle();
  }

  async zoomIn(times = 1): Promise<void> {
    for (let i = 0; i < times; i++) await this.page.locator('button[title="Zoom in"]').click();
    await this.page.waitForTimeout(300);
    await this.settle();
  }

  undoButton(): Locator {
    return this.page.locator('button[title="Undo (Ctrl+Z)"]');
  }

  redoButton(): Locator {
    return this.page.locator('button[title="Redo (Ctrl+Shift+Z)"]');
  }

  /** Make sure keyboard shortcuts go to the window, not to an input. */
  async blur(): Promise<void> {
    await this.page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
  }

  /** Click "Download PDF" and return the file, or the failure message shown in the status bar. */
  async export(timeout = 60_000): Promise<ExportResult> {
    const before = this.downloads.length;
    await this.page.locator('[data-export-button]').click();
    const start = Date.now();
    while (Date.now() - start < timeout) {
      if (this.downloads.length > before) {
        const d = this.downloads[this.downloads.length - 1];
        const stream = await d.createReadStream();
        const chunks: Buffer[] = [];
        for await (const chunk of stream) chunks.push(chunk as Buffer);
        return { status: 'downloaded', filename: d.suggestedFilename(), bytes: new Uint8Array(Buffer.concat(chunks)) };
      }
      const failed = this.page.locator('span.text-error-400', { hasText: /failed/i });
      if (await failed.count()) return { status: 'failed', message: ((await failed.first().textContent()) ?? '').trim() };
      await this.page.waitForTimeout(100);
    }
    throw new Error('export: neither a download nor a failure message within the timeout');
  }

  /** Export and insist on a download (throws with the UI message otherwise). */
  async exportBytes(): Promise<Uint8Array> {
    const r = await this.export();
    if (r.status !== 'downloaded') throw new Error(`export failed in the UI: "${r.message}" | console: ${this.consoleErrors.slice(-2).join(' | ')}`);
    return r.bytes;
  }

  async close(): Promise<void> {
    await this.context.close();
  }
}
