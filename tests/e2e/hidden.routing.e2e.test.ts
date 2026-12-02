/**
 * Live-server reachability proof for the "hidden" tool ids + the blog links that point at them.
 * Server: E2E_BASE_URL (default http://localhost:3100).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser } from 'playwright-core';
import { launchBrowser, BASE_URL } from '../helpers/browser';
import { HIDDEN_TOOL_IDS } from '../unit/hidden.helpers';

const BLOG_POSTS_WITH_TOOL_LINKS = [
  'pdf-to-markdown',
  'how-to-convert-pdf-to-csv-online',
  'pdf-metadata-what-is-it-and-how-to-remove',
];

async function status(pathname: string): Promise<number> {
  const res = await fetch(`${BASE_URL}${pathname}`, { redirect: 'follow' });
  return res.status;
}

describe('hidden tools - live routing', () => {
  it('control: a public tool page answers 200', async () => {
    expect(await status('/en/tools/merge')).toBe(200);
  });

  it('every hidden tool id is a hard 404 in every entry form (/en, /uk, un-prefixed) - users cannot reach these tools', async () => {
    const reachable: string[] = [];
    for (const id of HIDDEN_TOOL_IDS) {
      for (const p of [`/en/tools/${id}`, `/uk/tools/${id}`, `/tools/${id}`]) {
        const code = await status(p);
        if (code !== 404) reachable.push(`${p} -> ${code}`);
      }
    }
    expect(reachable).toEqual([]);
  });

  it('the public tools index does not list any hidden tool', async () => {
    const html = await (await fetch(`${BASE_URL}/en/tools`)).text();
    const linked = HIDDEN_TOOL_IDS.filter((id) => new RegExp(`href="/en/tools/${id}"`).test(html));
    expect(linked).toEqual([]);
  });

  for (const slug of BLOG_POSTS_WITH_TOOL_LINKS) {
    for (const locale of ['en', 'de']) {
      it(`BUG: /${locale}/blog/${slug} must not link to a tool page that 404s`, async () => {
        const res = await fetch(`${BASE_URL}/${locale}/blog/${slug}`);
        expect(res.status).toBe(200);
        const html = await res.text();
        const hrefs = [...new Set([...html.matchAll(/href="(\/[a-z]{2}\/tools\/[a-z0-9-]+)"/g)].map((m) => m[1]))];
        expect(hrefs.length).toBeGreaterThan(0);
        const dead: string[] = [];
        for (const href of hrefs) {
          const code = await status(href);
          if (code !== 200) dead.push(`${href} -> ${code}`);
        }
        expect(dead).toEqual([]);
      });
    }
  }
});

describe('hidden tools - what a reader who clicks the blog link sees', () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await launchBrowser();
  });
  afterAll(async () => {
    await browser?.close();
  });

  // Fix-agnostic: passes if the link is retargeted to a real tool, removed, or if an OCR tool is shipped.
  it('BUG: clicking the "OCR tool" link in the PDF-to-Markdown article must not land on "Page not found"', async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(`${BASE_URL}/en/blog/pdf-to-markdown`, { waitUntil: 'networkidle' });
    const link = page.locator('article a[href*="/tools/"], main a[href*="/tools/"]').filter({ hasText: /OCR/i }).first();
    if ((await link.count()) === 0) {
      await context.close();
      return; // link removed - nothing to click
    }
    const href = await link.getAttribute('href');
    await link.scrollIntoViewIfNeeded();
    await link.click();
    await page.waitForURL((u) => u.pathname.includes('/tools/'), { timeout: 30_000 });
    await page.waitForLoadState('networkidle');
    const body = (await page.locator('body').innerText()).replace(/\s+/g, ' ');
    const uploadInputs = await page.locator('input[type="file"][id^="tool-file-input-"]').count();
    await context.close();
    expect({ href, notFound: /Page not found|Tool Not Found/i.test(body), uploadInputs }).toEqual({
      href,
      notFound: false,
      uploadInputs: 1,
    });
  });
});
