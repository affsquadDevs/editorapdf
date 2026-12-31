import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Browser } from 'playwright-core';
import { BASE_URL, launchBrowser } from '../helpers/browser';

let browser: Browser;
beforeAll(async () => { browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); });

it.each([
  ['en', 'Choose File'],
  ['es', 'Elegir archivo'],
])('keeps the %s Split PDF upload at the same position in a tall mobile viewport', async (locale, uploadText) => {
  const context = await browser.newContext({
    viewport: { width: 412, height: 915 },
    isMobile: true,
    hasTouch: true,
    serviceWorkers: 'block',
  });

  try {
    const url = new URL(`/${locale}/tools/split`, BASE_URL);
    await context.route('**/*', route => (
      new URL(route.request().url()).origin === url.origin ? route.continue() : route.abort()
    ));

    async function measure(height: number) {
      const page = await context.newPage();
      try {
        await page.setViewportSize({ width: 412, height });
        const response = await page.goto(url.href);
        expect(response?.status()).toBe(200);
        const header = await page.getByRole('banner').boundingBox();
        const heading = await page.getByRole('heading', { level: 1 }).boundingBox();
        const upload = await page.getByText(uploadText, { exact: true }).boundingBox();
        if (!header || !heading || !upload) throw new Error('Missing Split PDF controls');

        const headerBottom = header.y + header.height;
        return { headingOffset: heading.y - headerBottom, uploadBottom: upload.y + upload.height };
      } finally {
        await page.close();
      }
    }

    const phone = await measure(915);
    expect(phone.uploadBottom).toBeLessThan(915);
    expect(await measure(3400)).toEqual(phone);
  } finally {
    await context.close();
  }
});
