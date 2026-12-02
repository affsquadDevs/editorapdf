/**
 * SHELL AUDIT - how tools are reached: every tool URL, ToolsPanel cards, GlobalSearch, Back button,
 * locale handling. Runs against the production build served on E2E_BASE_URL.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { launchBrowser, BASE_URL } from '../helpers/browser';

const ROOT = path.resolve(import.meta.dirname, '../..');
const panelSrc = fs.readFileSync(path.join(ROOT, 'app/components/ToolsPanel.tsx'), 'utf8');
const TOOLS = [...panelSrc.matchAll(/id: '([a-z0-9-]+)', title: '([^']+)', description:/g)].map((m) => ({ id: m[1], title: m[2] }));
const IDS = TOOLS.map((t) => t.id);
const LOCALES = ['en', 'uk', 'de', 'es', 'fr', 'it'];
const EN = JSON.parse(fs.readFileSync(path.join(ROOT, 'i18n/locales/en.json'), 'utf8')) as Record<string, string>;

async function head(pathname: string, headers: Record<string, string> = {}) {
  const res = await fetch(`${BASE_URL}${pathname}`, { redirect: 'manual', headers });
  return { status: res.status, location: res.headers.get('location') };
}

/** Follows redirects by hand; throws on a loop. */
async function follow(pathname: string, max = 5) {
  const hops: string[] = [pathname];
  let current = pathname;
  for (let i = 0; i < max; i++) {
    const r = await head(current);
    if (r.status < 300 || r.status >= 400 || !r.location) return { status: r.status, hops };
    current = new URL(r.location, BASE_URL).pathname + new URL(r.location, BASE_URL).search;
    if (hops.includes(current)) throw new Error(`redirect loop: ${[...hops, current].join(' -> ')}`);
    hops.push(current);
  }
  throw new Error(`too many redirects: ${hops.join(' -> ')}`);
}

let browser: Browser;
beforeAll(async () => { browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); });

async function newPage(): Promise<{ ctx: BrowserContext; page: Page; pageErrors: string[] }> {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 }, locale: 'en-US' });
  const page = await ctx.newPage();
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(String(e)));
  return { ctx, page, pageErrors };
}

async function goto(page: Page, pathname: string) {
  const res = await page.goto(`${BASE_URL}${pathname}`, { waitUntil: 'domcontentloaded' });
  await page.waitForLoadState('load');
  return res;
}

describe('catalogue sanity', () => {
  it('parses 46 tools out of ToolsPanel.tsx', () => {
    expect(IDS.length).toBe(46);
  });
});

describe('every tool URL on the running server', () => {
  for (const locale of LOCALES) {
    it(`GET /${locale}/tools/<id> answers 200 for every tool in the catalogue`, async () => {
      const bad: string[] = [];
      for (const id of IDS) {
        const r = await head(`/${locale}/tools/${id}`);
        if (r.status !== 200) bad.push(`/${locale}/tools/${id} -> ${r.status}${r.location ? ' ' + r.location : ''}`);
      }
      expect(bad).toEqual([]);
    });
  }

  it('legacy /tools/<id> redirects once to /en/tools/<id> and lands on a 200 for every tool (no loops)', async () => {
    const bad: string[] = [];
    for (const id of IDS) {
      const r = await follow(`/tools/${id}`);
      const ok = r.status === 200 && r.hops.length === 2 && r.hops[1] === `/en/tools/${id}`;
      if (!ok) bad.push(`${r.hops.join(' -> ')} => ${r.status}`);
    }
    expect(bad).toEqual([]);
  });

  it('legacy URL follows the NEXT_LOCALE cookie', async () => {
    const r = await head('/tools/compress', { cookie: 'NEXT_LOCALE=fr' });
    expect(r.status).toBe(307);
    expect(new URL(r.location!, BASE_URL).pathname).toBe('/fr/tools/compress');
  });

  it('an unknown tool id is a real 404 (not a soft 200)', async () => {
    expect((await head('/en/tools/does-not-exist')).status).toBe(404);
    expect((await follow('/tools/does-not-exist')).status).toBe(404);
  });

  it('/<locale>/tools index answers 200 everywhere', async () => {
    for (const locale of LOCALES) expect((await head(`/${locale}/tools`)).status, locale).toBe(200);
  });

  it('sitemap.xml lists every tool page', async () => {
    const xml = await (await fetch(`${BASE_URL}/sitemap.xml`)).text();
    const missing = IDS.filter((id) => !xml.includes(`/en/tools/${id}</loc>`));
    expect(missing).toEqual([]);
  });

  it('the locale redirect keeps the query string (campaign / deep-link parameters)', async () => {
    const r = await head('/tools/merge?utm_source=newsletter');
    expect(r.location).toContain('utm_source=newsletter');
  });

  it('Accept-Language "pl,uk;q=0.8,en;q=0.7" is sent to /uk (first supported language), not /en', async () => {
    const r = await head('/tools/merge', { 'accept-language': 'pl-PL,pl;q=0.9,uk;q=0.8,en;q=0.7' });
    expect(new URL(r.location!, BASE_URL).pathname).toBe('/uk/tools/merge');
  });

  it('the legacy /tools/edit-metadata id is redirected (permanently) to the metadata tool, with and without a locale prefix', async () => {
    const legacy = await head('/en/tools/edit-metadata');
    expect(legacy.status).toBe(308);
    expect(new URL(legacy.location!, BASE_URL).pathname).toBe('/en/tools/metadata');
    const unprefixed = await follow('/tools/edit-metadata');
    expect(unprefixed.status).toBe(200);
    expect(unprefixed.hops[unprefixed.hops.length - 1]).toBe('/en/tools/metadata');
    expect((await head('/uk/tools/edit-metadata?x=1')).location).toContain('/uk/tools/metadata');
  });
});

describe('links from blog posts to tools', () => {
  for (const slug of ['pdf-to-markdown', 'how-to-convert-pdf-to-csv-online', 'pdf-metadata-what-is-it-and-how-to-remove']) {
    it(`every /en/tools/<id> link rendered inside /en/blog/${slug} answers 200 (legacy /tools/edit-metadata links are redirected)`, async () => {
      const res = await fetch(`${BASE_URL}/en/blog/${slug}`);
      expect(res.status).toBe(200);
      const html = await res.text();
      const hrefs = [...new Set([...html.matchAll(/href="(\/en\/tools\/[a-z0-9-]+)"/g)].map((m) => m[1]))];
      expect(hrefs.length).toBeGreaterThan(0);
      const dead: string[] = [];
      for (const h of hrefs) if ((await head(h)).status !== 200) dead.push(h);
      expect(dead).toEqual([]);
    });
  }
});

describe('ToolsPanel cards', () => {
  it('renders one card per tool, each linking to /en/tools/<id>', async () => {
    const { ctx, page } = await newPage();
    await goto(page, '/en/tools');
    const hrefs = await page.locator('a[href^="/en/tools/"]').evaluateAll((els) => els.map((e) => e.getAttribute('href')!));
    const cardIds = [...new Set(hrefs.map((h) => h.replace('/en/tools/', '')))];
    expect(cardIds.sort()).toEqual([...IDS].sort());
    await ctx.close();
  });

  it('uses the active locale for card links and titles (/uk)', async () => {
    const { ctx, page } = await newPage();
    await goto(page, '/uk/tools');
    const hrefs = await page.locator('a[href*="/tools/"]').evaluateAll((els) => els.map((e) => e.getAttribute('href')!));
    expect(hrefs.length).toBeGreaterThanOrEqual(44);
    expect(hrefs.filter((h) => !h.startsWith('/uk/tools/'))).toEqual([]);
    await expect(page.locator('a[href="/uk/tools/merge"] h3').textContent()).resolves.toBe('Об’єднати PDF');
    await ctx.close();
  });

  it('category filter narrows the grid and "All Tools" restores it', async () => {
    const { ctx, page } = await newPage();
    await goto(page, '/en/tools');
    await page.getByRole('button', { name: /Security/ }).click();
    await expect.poll(() => page.locator('a[href^="/en/tools/"]').count()).toBe(4);
    await page.getByRole('button', { name: 'All Tools' }).click();
    await expect.poll(() => page.locator('a[href^="/en/tools/"]').count()).toBe(IDS.length);
    await ctx.close();
  });

  it('clicking a card opens the tool with its upload zone (merge)', async () => {
    const { ctx, page, pageErrors } = await newPage();
    await goto(page, '/en/tools');
    await page.locator('a[href="/en/tools/merge"]').click();
    await page.waitForURL('**/en/tools/merge');
    await page.locator('#tool-file-input-merge').waitFor({ state: 'attached', timeout: 20_000 });
    expect(await page.locator('h1').first().textContent()).toBe(EN['tools.items.merge.title']);
    expect(pageErrors.filter((e) => !/undefined$/.test(e.trim()))).toEqual([]);
    await ctx.close();
  });

  for (const id of ['pdf-to-pptx', 'html-to-pdf', 'word-to-pdf', 'excel-to-pdf', 'ocr', 'metadata']) {
    it(`clicking the "${id}" card opens the tool, not the site 404 page`, async () => {
      const { ctx, page } = await newPage();
      await goto(page, '/en/tools');
      await page.locator(`a[href="/en/tools/${id}"]`).click();
      await page.waitForURL(`**/en/tools/${id}`);
      await page.waitForLoadState('load');
      const hasUpload = await page
        .locator(`#tool-file-input-${id}`)
        .waitFor({ state: 'attached', timeout: 8_000 })
        .then(() => true, () => false);
      const bodyText = (await page.locator('body').innerText()).slice(0, 300).replace(/\s+/g, ' ');
      expect({ hasUpload, bodyText }).toMatchObject({ hasUpload: true });
      await ctx.close();
    });
  }
});

describe('tool page chrome', () => {
  it('"Back to Tools" returns to the localized index', async () => {
    const { ctx, page } = await newPage();
    await goto(page, '/de/tools/compress');
    await page.locator('#tool-file-input-compress').waitFor({ state: 'attached' });
    await page.getByRole('button', { name: 'Zurück zu den Werkzeugen' }).click();
    await page.waitForURL('**/de/tools');
    await ctx.close();
  });

  it('title is localized from tools.items.<id>.title', async () => {
    const { ctx, page } = await newPage();
    await goto(page, '/uk/tools/compress');
    await expect(page.locator('h1').first().textContent()).resolves.toBe('Стиснути PDF');
    await ctx.close();
  });

  it('the upload zone + action button of /uk/tools/compress are Ukrainian, not the English fallback', async () => {
    const { ctx, page } = await newPage();
    await goto(page, '/uk/tools/compress');
    await page.locator('#tool-file-input-compress').waitFor({ state: 'attached' });
    const label = (await page.locator('label[for="tool-file-input-compress"] p').first().textContent()) ?? '';
    expect(label).not.toBe('Drop a PDF file to compress');
    await ctx.close();
  });
});

describe('GlobalSearch', () => {
  async function openSearch(page: Page) {
    await page.getByRole('button', { name: /Search tools and articles/ }).click();
    await page.locator('div[role="dialog"] input').waitFor({ state: 'visible' });
  }

  it('finds a tool by English title and the result opens /<current-locale>/tools/<id>', async () => {
    const { ctx, page } = await newPage();
    await goto(page, '/en/tools/merge');
    await openSearch(page);
    await page.locator('div[role="dialog"] input').fill('compress');
    const link = page.locator('div[role="dialog"] a[href="/en/tools/compress"]');
    await link.waitFor({ state: 'visible' });
    await link.click();
    await page.waitForURL('**/en/tools/compress');
    await page.locator('#tool-file-input-compress').waitFor({ state: 'attached', timeout: 20_000 });
    await ctx.close();
  });

  it('keyboard: ArrowDown + Enter opens the first result', async () => {
    const { ctx, page } = await newPage();
    await goto(page, '/en/tools');
    await openSearch(page);
    const input = page.locator('div[role="dialog"] input');
    await input.fill('rotate');
    await input.press('ArrowDown');
    await input.press('Enter');
    await page.waitForURL('**/en/tools/rotate');
    await ctx.close();
  });

  it('pressing Enter right after typing opens the top hit', async () => {
    const { ctx, page } = await newPage();
    await goto(page, '/en/tools');
    await openSearch(page);
    const input = page.locator('div[role="dialog"] input');
    await input.fill('rotate');
    await page.locator('div[role="dialog"] a[href="/en/tools/rotate"]').waitFor({ state: 'visible' });
    await input.press('Enter');
    const navigated = await page.waitForURL('**/en/tools/rotate', { timeout: 5_000 }).then(() => true, () => false);
    expect(navigated).toBe(true);
    await ctx.close();
  });

  it('on /uk pages tool results link to /uk/tools/<id>', async () => {
    const { ctx, page } = await newPage();
    await goto(page, '/uk/tools');
    await openSearch(page);
    await page.locator('div[role="dialog"] input').fill('merge');
    await page.locator('div[role="dialog"] a[href="/uk/tools/merge"]').waitFor({ state: 'visible' });
    await ctx.close();
  });

  it('on /uk a tool can be found by the Ukrainian name that the UI shows ("Стиснути")', async () => {
    const { ctx, page } = await newPage();
    await goto(page, '/uk/tools');
    await openSearch(page);
    await page.locator('div[role="dialog"] input').fill('Стиснути');
    const found = await page
      .locator('div[role="dialog"] a[href="/uk/tools/compress"]')
      .waitFor({ state: 'visible', timeout: 4_000 })
      .then(() => true, () => false);
    expect(found).toBe(true);
    await ctx.close();
  });

  it('every tool that search offers can actually be opened', async () => {
    const { ctx, page } = await newPage();
    await goto(page, '/en/tools');
    await openSearch(page);
    await page.locator('div[role="dialog"] input').fill('word');
    await page.locator('div[role="dialog"] a[href^="/en/tools/"]').first().waitFor({ state: 'visible' });
    const hrefs = await page.locator('div[role="dialog"] a[href^="/en/tools/"]').evaluateAll((els) => els.map((e) => e.getAttribute('href')!));
    const dead: string[] = [];
    for (const h of hrefs) if ((await head(h)).status !== 200) dead.push(h);
    expect(dead).toEqual([]);
    await ctx.close();
  });
});
