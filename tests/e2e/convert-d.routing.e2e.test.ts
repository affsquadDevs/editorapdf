/**
 * convert-d — routing: the three "X to PDF" cards in the tool catalogue must lead to a working tool page.
 *
 * Root cause of the failures: app/data/toolsMeta.ts has no entries for html-to-pdf / word-to-pdf /
 * excel-to-pdf, while app/[locale]/tools/[toolId]/page.tsx sets dynamicParams=false and builds its
 * static params from toolsMeta -> hard 404 for tools that ToolsPanel + GlobalSearch link to.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser } from 'playwright-core';
import { launchBrowser, BASE_URL } from '../helpers/browser';

const TOOL_IDS = ['html-to-pdf', 'word-to-pdf', 'excel-to-pdf'] as const;
const CARD_TITLES: Record<(typeof TOOL_IDS)[number], string> = {
  'html-to-pdf': 'HTML to PDF',
  'word-to-pdf': 'Word to PDF',
  'excel-to-pdf': 'Excel to PDF',
};

let browser: Browser;
beforeAll(async () => { browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); });

describe('convert-d routing', () => {
  for (const id of TOOL_IDS) {
    it(`BUG: GET /en/tools/${id} must answer 200 (currently 404)`, async () => {
      const res = await fetch(`${BASE_URL}/en/tools/${id}`, { redirect: 'manual' });
      expect(res.status).toBe(200);
    });

    it(`BUG: GET /uk/tools/${id} must answer 200 (currently 404)`, async () => {
      const res = await fetch(`${BASE_URL}/uk/tools/${id}`, { redirect: 'manual' });
      expect(res.status).toBe(200);
    });

    it(`BUG: clicking the "${CARD_TITLES[id]}" card on /en/tools must open the tool (upload zone), not a 404 page`, async () => {
      const context = await browser.newContext({ viewport: { width: 1366, height: 900 } });
      const page = await context.newPage();
      await page.goto(`${BASE_URL}/en/tools`, { waitUntil: 'networkidle' });
      const card = page.locator(`a[href="/en/tools/${id}"]`).first();
      expect(await card.count(), 'catalogue shows a card linking to the tool').toBeGreaterThan(0);
      await card.click();
      // Client-side navigation can take several seconds on a busy server: wait for the outcome itself
      // (the tool's upload input OR the 404 screen) instead of a fixed delay, otherwise the assertion
      // may run while the catalogue is still on screen.
      await page.waitForURL(`**/en/tools/${id}`, { timeout: 30_000 }).catch(() => {});
      await Promise.race([
        page.locator(`#tool-file-input-${id}`).waitFor({ state: 'attached', timeout: 30_000 }),
        page.getByText(/page not found|tool not found/i).first().waitFor({ state: 'visible', timeout: 30_000 }),
      ]).catch(() => {});
      const hasUpload = await page.locator(`#tool-file-input-${id}`).count();
      const bodyText = (await page.locator('body').innerText()).slice(0, 400).replace(/\s+/g, ' ');
      await context.close();
      expect(hasUpload, `page after click shows: "${bodyText}"`).toBe(1);
    });
  }

  it('control: a tool that IS in toolsMeta (merge) answers 200', async () => {
    const res = await fetch(`${BASE_URL}/en/tools/merge`, { redirect: 'manual' });
    expect(res.status).toBe(200);
  });
});
