import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser } from 'playwright-core';
import { launchBrowser } from '../helpers/browser';
import { makePdf, pageTexts } from '../helpers/fixtures';
import { makeEncryptedPdf, CORRUPT_PDF } from '../unit/organize-a.helpers';
import { openSession, appErrors, pdfUpload, listedFiles, isRunEnabled, startOver } from './organize-a.helpers';

let browser: Browser;
beforeAll(async () => { browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); });

const labelled = (prefix: string, pages: number) => makePdf({ pages, label: (n) => `${prefix}${n}` });

describe('merge tool page', () => {
  it('merges three files in list order and names the download after the first file', async () => {
    const s = await openSession(browser, 'merge');
    await s.upload([
      pdfUpload('alpha.pdf', await labelled('A', 2)),
      pdfUpload('beta.pdf', await labelled('B', 1)),
      pdfUpload('gamma.pdf', await labelled('C', 3)),
    ]);
    expect(await listedFiles(s.page)).toEqual(['alpha.pdf', 'beta.pdf', 'gamma.pdf']);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(files.map((f) => f.filename)).toEqual(['alpha_merged.pdf']);
    expect(await pageTexts(files[0].bytes)).toEqual(['A1', 'A2', 'B1', 'C1', 'C2', 'C3']);
    expect(appErrors(s)).toEqual([]);
    await s.close();
  });

  it('appends files added in a second upload and honours removing one from the middle', async () => {
    const s = await openSession(browser, 'merge');
    await s.upload([pdfUpload('alpha.pdf', await labelled('A', 1)), pdfUpload('beta.pdf', await labelled('B', 1))]);
    await s.upload([pdfUpload('gamma.pdf', await labelled('C', 1))]);
    expect(await listedFiles(s.page)).toEqual(['alpha.pdf', 'beta.pdf', 'gamma.pdf']);
    const betaRow = s.page.locator('div.group', { hasText: 'beta.pdf' });
    await betaRow.hover();
    await betaRow.locator('button[title="Remove file"]').click();
    expect(await listedFiles(s.page)).toEqual(['alpha.pdf', 'gamma.pdf']);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const [file] = await s.download();
    expect(await pageTexts(file.bytes)).toEqual(['A1', 'C1']);
    await s.close();
  });

  it('keeps a non-Latin file name in the download name', async () => {
    const s = await openSession(browser, 'merge');
    await s.upload([pdfUpload('звіт 2024.pdf', await labelled('A', 1)), pdfUpload('b.pdf', await labelled('B', 1))]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const [file] = await s.download();
    expect(file.filename).toBe('звіт 2024_merged.pdf');
    await s.close();
  });

  it('needs at least two files', async () => {
    const s = await openSession(browser, 'merge');
    await s.upload([pdfUpload('alpha.pdf', await labelled('A', 1))]);
    expect(await isRunEnabled(s)).toBe(false);
    expect(await s.page.getByText(/at least 2 files/i).count()).toBe(1);
    await s.close();
  });

  it('names the broken input, and merging works again once it is removed', async () => {
    const s = await openSession(browser, 'merge');
    await s.upload([
      pdfUpload('alpha.pdf', await labelled('A', 1)),
      pdfUpload('broken.pdf', CORRUPT_PDF),
      pdfUpload('gamma.pdf', await labelled('C', 1)),
    ]);
    await s.run();
    const res = await s.waitForResult();
    expect(res.status).toBe('error');
    expect((res as { message: string }).message).toMatch(/broken\.pdf/);
    const row = s.page.locator('div.group', { hasText: 'broken.pdf' });
    await row.hover();
    await row.locator('button[title="Remove file"]').click();
    await s.run();
    await s.page.locator('div[class*="border-success-500"] h3').first().waitFor({ state: 'visible', timeout: 30_000 });
    const [file] = await s.download();
    expect(await pageTexts(file.bytes)).toEqual(['A1', 'C1']);
    await s.close();
  });

  it('Start Over empties the list; the next merge contains only the new files', async () => {
    const s = await openSession(browser, 'merge');
    await s.upload([pdfUpload('alpha.pdf', await labelled('A', 1)), pdfUpload('beta.pdf', await labelled('B', 1))]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    await startOver(s.page);
    expect(await listedFiles(s.page)).toEqual([]);
    await s.upload([pdfUpload('gamma.pdf', await labelled('C', 1)), pdfUpload('delta.pdf', await labelled('D', 1))]);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const [file] = await s.download();
    expect(file.filename).toBe('gamma_merged.pdf');
    expect(await pageTexts(file.bytes)).toEqual(['C1', 'D1']);
    await s.close();
  });

  it('the file list can be reordered (move-up button / drag handle) and the merge follows the list order', async () => {
    const s = await openSession(browser, 'merge');
    await s.upload([pdfUpload('alpha.pdf', await labelled('A', 1)), pdfUpload('beta.pdf', await labelled('B', 1))]);
    expect(await s.page.getByText('Drag to reorder if needed').count()).toBeGreaterThan(0);
    const rows = s.page.locator('div.group').filter({ has: s.page.locator('p.truncate') });
    expect(await rows.nth(1).locator('[title="Drag to reorder"]').count()).toBe(1);

    // 1) any explicit move-up control a fix might add
    const moveUp = rows.nth(1).locator('button[aria-label*="up" i], button[title*="up" i]');
    if (await moveUp.count()) {
      await moveUp.first().click();
    } else {
      // 2) drag the second row (by its grab handle) above the first one
      await rows.nth(1).locator('[title="Drag to reorder"]').dragTo(rows.nth(0), { targetPosition: { x: 40, y: 4 } });
      if ((await listedFiles(s.page))[0] !== 'beta.pdf') {
        // 3) drag the whole row with real mouse events
        const from = await rows.nth(1).boundingBox();
        const to = await rows.nth(0).boundingBox();
        await s.page.mouse.move(from!.x + 60, from!.y + from!.height / 2);
        await s.page.mouse.down();
        await s.page.mouse.move(to!.x + 60, to!.y + 2, { steps: 12 });
        await s.page.mouse.up();
      }
    }
    await s.page.waitForTimeout(300);
    expect(await listedFiles(s.page)).toEqual(['beta.pdf', 'alpha.pdf']);

    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const [file] = await s.download();
    expect(await pageTexts(file.bytes)).toEqual(['B1', 'A1']);
    await s.close();
  });

  it('a password-protected input is named and reported as protected', async () => {
    const s = await openSession(browser, 'merge');
    await s.upload([pdfUpload('alpha.pdf', await labelled('A', 1)), pdfUpload('locked.pdf', await makeEncryptedPdf())]);
    await s.run();
    const res = await s.waitForResult();
    expect(res.status).toBe('error');
    expect((res as { message: string }).message).toMatch(/locked\.pdf/);
    expect((res as { message: string }).message).toMatch(/password|protected|encrypted/i);
    await s.close();
  });
});
