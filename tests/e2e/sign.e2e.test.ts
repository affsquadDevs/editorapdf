import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser } from 'playwright-core';
import { launchBrowser, ToolSession } from '../helpers/browser';
import { makePdf, makeOffsetBoxPdf, makePng, loadPdf } from '../helpers/fixtures';
import {
  findSignature,
  addedContent,
  viewerNormalized,
  makeEncryptedLookingPdf,
} from '../unit/security-a.shared';

let browser: Browser;
beforeAll(async () => { browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); });

const PDF = 'application/pdf';

async function chooseMode(s: ToolSession, mode: 'Draw' | 'Type' | 'Upload image') {
  await s.page.getByRole('button', { name: mode, exact: true }).click();
}

async function typeName(s: ToolSession, name: string, fontSize?: number) {
  await chooseMode(s, 'Type');
  await s.page.getByPlaceholder('First Last').fill(name);
  if (fontSize) await s.page.locator('input[type="number"]').first().fill(String(fontSize));
}

async function openPositionSelector(s: ToolSession) {
  await s.page.getByRole('button', { name: /Select position in PDF|Page \d+ - Position/ }).click();
}

/** In the open position selector: go to `pageNo`, click at the (fx, fy) fraction of the rendered page. */
async function clickOnPage(s: ToolSession, fx: number, fy: number, pageNo = 1) {
  const pageImg = s.page.locator('img[alt^="Page "]');
  try {
    await pageImg.waitFor({ state: 'visible', timeout: 60_000 });
  } catch (err) {
    const modalText = await s.page.locator('div.fixed.inset-0').last().innerText().catch(() => '<no modal>');
    throw new Error(`position selector never showed the page. Modal text: ${modalText}\nconsole: ${s.consoleErrors.join(' | ')}`);
  }
  for (let p = 2; p <= pageNo; p++) {
    const prevSrc = await pageImg.getAttribute('src');
    await s.page.getByRole('button', { name: 'Next', exact: true }).click();
    // the <img> briefly keeps the previous bitmap with the new alt - wait for the new render
    await s.page.waitForFunction(
      ([alt, prev]) => {
        const el = document.querySelector(`img[alt="${alt}"]`) as HTMLImageElement | null;
        return !!el && el.src !== prev && el.complete && el.naturalWidth > 0;
      },
      [`Page ${p}`, prevSrc] as const,
      { timeout: 60_000 },
    );
  }
  const img = s.page.locator(`img[alt="Page ${pageNo}"]`);
  await s.page.waitForFunction(
    (alt) => {
      const el = document.querySelector(`img[alt="${alt}"]`) as HTMLImageElement | null;
      return !!el && el.complete && el.naturalWidth > 0;
    },
    `Page ${pageNo}`,
  );
  await s.page.waitForTimeout(150);
  const box = (await img.boundingBox())!;
  await s.page.mouse.click(box.x + box.width * fx, box.y + box.height * fy);
  await s.page.locator('img[alt="Signature preview"]').waitFor({ state: 'visible', timeout: 10_000 });
  return box;
}

async function confirmPosition(s: ToolSession) {
  await s.page.getByRole('button', { name: 'Confirm Position' }).click();
  await s.page.getByRole('button', { name: 'Confirm Position' }).waitFor({ state: 'hidden' });
}

async function pickPosition(s: ToolSession, fx: number, fy: number, pageNo = 1) {
  await openPositionSelector(s);
  await clickOnPage(s, fx, fy, pageNo);
  await confirmPosition(s);
}

/** Draw a zig-zag in the signature pad and save it (the position selector then opens by itself). */
async function drawSignature(s: ToolSession) {
  await chooseMode(s, 'Draw');
  await s.page.getByRole('button', { name: 'Draw signature' }).click();
  const canvas = s.page.locator('canvas');
  await canvas.waitFor({ state: 'visible' });
  const b = (await canvas.boundingBox())!;
  await s.page.mouse.move(b.x + 40, b.y + b.height / 2);
  await s.page.mouse.down();
  for (let i = 1; i <= 10; i++) {
    await s.page.mouse.move(b.x + 40 + i * 40, b.y + b.height / 2 + (i % 2 ? -40 : 40), { steps: 4 });
  }
  await s.page.mouse.up();
  await s.page.getByRole('button', { name: 'Save and add to PDF' }).click();
}

async function uploadSignatureImage(s: ToolSession, bytes: Uint8Array, name = 'sig.png', mimeType = 'image/png') {
  await chooseMode(s, 'Upload image');
  await s.page.setInputFiles('input[type="file"][accept^="image/png"]', { name, mimeType, buffer: Buffer.from(bytes) });
  await s.page.locator('img[alt="Signature"]').waitFor({ state: 'visible' });
}

async function runAndDownload(s: ToolSession) {
  await s.run();
  const result = await s.waitForResult();
  expect(result).toEqual({ status: 'complete' });
  const files = await s.download();
  expect(files).toHaveLength(1);
  return files[0];
}

const round2 = (n: number) => +n.toFixed(2);

describe('sign tool page - happy paths', () => {
  it('typed signature: lands on the chosen page at the clicked point; file is named <name>_signed.pdf', async () => {
    const s = await ToolSession.open(browser, 'sign');
    await s.upload([{ name: 'contract.pdf', mimeType: PDF, bytes: await makePdf({ pages: 3 }) }]);
    await typeName(s, 'John Doe');
    await pickPosition(s, 0.3, 0.75, 2);
    await expect(s.page.getByRole('button', { name: /Page 2 - Position \(0\.30, 0\.75\)/ }).count()).resolves.toBe(1);

    const file = await runAndDownload(s);
    expect(file.filename).toBe('contract_signed.pdf');
    // strategy-agnostic (verifier): the signature may be a text run or a rasterised image of the typed name
    const onPages = await Promise.all([0, 1, 2].map(async (i) => (await findSignature(file.bytes, i, 'John Doe')) !== null));
    expect(onPages).toEqual([false, true, false]);
    const box = await findSignature(file.bytes, 1, 'John Doe');
    const seen = await viewerNormalized(file.bytes, 1, box!);
    expect(Math.abs(seen.x - 0.3)).toBeLessThan(0.02);
    expect(Math.abs(seen.y - 0.75)).toBeLessThan(0.02);
    expect(s.pageErrors).toEqual([]);
    await s.close();
  });

  it('drawn signature: pad -> position selector opens automatically -> image placed at the clicked point with the default 200x80pt box', async () => {
    const s = await ToolSession.open(browser, 'sign');
    await s.upload([{ name: 'doc.pdf', mimeType: PDF, bytes: await makePdf({ pages: 2 }) }]);
    await drawSignature(s);
    await clickOnPage(s, 0.6, 0.85, 1); // selector auto-opened
    await confirmPosition(s);

    const file = await runAndDownload(s);
    const box = await findSignature(file.bytes, 0);
    expect(box, 'an image was added to page 1').not.toBeNull();
    const seen = await viewerNormalized(file.bytes, 0, box!);
    expect(Math.abs(seen.x - 0.6)).toBeLessThan(0.01);
    expect(Math.abs(seen.y - 0.85)).toBeLessThan(0.01);
    expect(Math.round(box!.width)).toBe(200); // 800x300 canvas -> 200x75
    expect(Math.round(box!.height)).toBe(75);
    expect((await addedContent(file.bytes, 1)).some((p) => p.kind === 'image')).toBe(false);
    expect((await loadPdf(file.bytes)).getPageCount()).toBe(2);
    expect(s.pageErrors).toEqual([]);
    await s.close();
  });

  it('uploaded PNG signature: placed at the clicked point', async () => {
    const s = await ToolSession.open(browser, 'sign');
    await s.upload([{ name: 'doc.pdf', mimeType: PDF, bytes: await makePdf({ pages: 1 }) }]);
    await uploadSignatureImage(s, await makePng(600, 200));
    await pickPosition(s, 0.5, 0.5);
    const file = await runAndDownload(s);
    const box = await findSignature(file.bytes, 0);
    const seen = await viewerNormalized(file.bytes, 0, box!);
    expect({ x: round2(seen.x), y: round2(seen.y) }).toEqual({ x: 0.5, y: 0.5 });
    expect(Math.round(box!.width)).toBe(200);
    await s.close();
  });

  it('without opening the position selector the signature goes to the centre of page 1', async () => {
    const s = await ToolSession.open(browser, 'sign');
    await s.upload([{ name: 'doc.pdf', mimeType: PDF, bytes: await makePdf({ pages: 2 }) }]);
    await typeName(s, 'Jane Roe');
    const file = await runAndDownload(s);
    const box = await findSignature(file.bytes, 0, 'Jane Roe');
    const seen = await viewerNormalized(file.bytes, 0, box!);
    expect(Math.abs(seen.x - 0.5)).toBeLessThan(0.02);
    expect(Math.abs(seen.y - 0.5)).toBeLessThan(0.02);
    await s.close();
  });

  it('validation: running without a signature shows a clear error, nothing is processed', async () => {
    const s = await ToolSession.open(browser, 'sign');
    await s.upload([{ name: 'doc.pdf', mimeType: PDF, bytes: await makePdf({ pages: 1 }) }]);
    await s.run();
    expect(await s.waitForResult(15_000)).toEqual({ status: 'error', message: 'Please create or upload a signature' });
    await s.close();
  });

  it('Start Over resets the tool to a clean state', async () => {
    const s = await ToolSession.open(browser, 'sign');
    await s.upload([{ name: 'doc.pdf', mimeType: PDF, bytes: await makePdf({ pages: 1 }) }]);
    await typeName(s, 'John Doe');
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    await s.page.getByRole('button', { name: 'Start Over' }).click();
    await s.upload([{ name: 'doc2.pdf', mimeType: PDF, bytes: await makePdf({ pages: 1 }) }]);
    // back in Draw mode, no typed text box
    await expect(s.page.getByPlaceholder('First Last').count()).resolves.toBe(0);
    await s.run();
    expect(await s.waitForResult(15_000)).toEqual({ status: 'error', message: 'Please create or upload a signature' });
    await s.close();
  });

  it('corrupt PDF: shows an error instead of hanging', async () => {
    const s = await ToolSession.open(browser, 'sign');
    await s.upload([{ name: 'broken.pdf', mimeType: PDF, bytes: new TextEncoder().encode('this is not a pdf at all') }]);
    await typeName(s, 'John Doe');
    await s.run();
    const result = await s.waitForResult(30_000);
    expect(result.status).toBe('error');
    await expect(s.actionButton().isEnabled()).resolves.toBe(true); // spinner gone
    await s.close();
  });
});

describe('sign tool page - bugs', () => {
  it('BUG: page with /Rotate 90 - the signature must appear where the user clicked in the preview (and upright)', async () => {
    const s = await ToolSession.open(browser, 'sign');
    await s.upload([{ name: 'rotated.pdf', mimeType: PDF, bytes: await makePdf({ pages: 1, rotations: [90] }) }]);
    await uploadSignatureImage(s, await makePng(600, 200));
    await pickPosition(s, 0.25, 0.2);
    const file = await runAndDownload(s);
    const box = await findSignature(file.bytes, 0);
    const seen = await viewerNormalized(file.bytes, 0, box!);
    expect({ x: round2(seen.x), y: round2(seen.y) }).toEqual({ x: 0.25, y: 0.2 });
    expect(round2(seen.right.x)).toBe(1); // upright on screen
    await s.close();
  });

  it('BUG: page whose MediaBox/CropBox does not start at 0,0 - the signature must appear where the user clicked', async () => {
    const s = await ToolSession.open(browser, 'sign');
    await s.upload([{ name: 'offset.pdf', mimeType: PDF, bytes: await makeOffsetBoxPdf() }]);
    await uploadSignatureImage(s, await makePng(600, 200));
    await pickPosition(s, 0.25, 0.2);
    const file = await runAndDownload(s);
    const box = await findSignature(file.bytes, 0);
    const seen = await viewerNormalized(file.bytes, 0, box!);
    expect({ x: round2(seen.x), y: round2(seen.y) }).toEqual({ x: 0.25, y: 0.2 });
    await s.close();
  });

  it('BUG: typed signature with Cyrillic characters must work (today: "WinAnsi cannot encode")', async () => {
    const s = await ToolSession.open(browser, 'sign');
    await s.upload([{ name: 'dogovir.pdf', mimeType: PDF, bytes: await makePdf({ pages: 1 }) }]);
    await typeName(s, 'Ілля Чукін');
    await s.run();
    const result = await s.waitForResult(30_000);
    expect(result).toEqual({ status: 'complete' });
    await s.close();
  });

  it('BUG: typed signature ignores the box the user resized in the position selector ("Drag to resize" does nothing)', async () => {
    // Verifier rewrite: strategy-agnostic. Sign the same document twice - once with the default box and once
    // after doubling the box with the SE handle - and compare the WIDTH of whatever was added (text run or image).
    // (The original heuristic `height > 40 ? height/80 : height/24` would have failed a correct "rasterise the
    // typed text to a tightly-cropped PNG" fix.)
    async function signTyped(resize: boolean): Promise<{ width: number; factor: number }> {
      const s = await ToolSession.open(browser, 'sign');
      await s.upload([{ name: 'doc.pdf', mimeType: PDF, bytes: await makePdf({ pages: 1 }) }]);
      await typeName(s, 'John Doe');
      await openPositionSelector(s);
      await clickOnPage(s, 0.4, 0.4);
      const preview = s.page.locator('img[alt="Signature preview"]');
      const before = (await preview.boundingBox())!;
      let factor = 1;
      if (resize) {
        // drag the south-east handle: roughly double the box
        const hx = before.x + before.width;
        const hy = before.y + before.height;
        await s.page.mouse.move(hx + 2, hy + 2);
        await s.page.mouse.down();
        await s.page.mouse.move(hx + before.width * 0.5, hy + before.height * 0.5, { steps: 5 });
        await s.page.mouse.move(hx + before.width, hy + before.height, { steps: 10 });
        await s.page.mouse.up();
        await s.page.waitForTimeout(200);
        const after = (await preview.boundingBox())!;
        factor = after.width / before.width;
      }
      await confirmPosition(s);
      const file = await runAndDownload(s);
      const box = await findSignature(file.bytes, 0, 'John Doe');
      expect(box, 'a signature (text run or image) was added').not.toBeNull();
      await s.close();
      return { width: box!.width, factor };
    }

    const base = await signTyped(false);
    const resized = await signTyped(true);
    expect(resized.factor, 'the preview box really grew').toBeGreaterThan(1.6);
    const grew = resized.width / base.width;
    expect(
      round2(grew),
      `preview grew x${resized.factor.toFixed(2)}; output signature width ${base.width.toFixed(1)}pt -> ${resized.width.toFixed(1)}pt`,
    ).toBeGreaterThan(1.5);
  });

  it('BUG: uploaded image smaller than the box is shown filling the 200x80pt box in the preview but is output at 1px=1pt', async () => {
    const s = await ToolSession.open(browser, 'sign');
    await s.upload([{ name: 'doc.pdf', mimeType: PDF, bytes: await makePdf({ pages: 1 }) }]);
    await uploadSignatureImage(s, await makePng(100, 40));
    await openPositionSelector(s);
    const pageBox = await clickOnPage(s, 0.5, 0.5);
    const preview = (await s.page.locator('img[alt="Signature preview"]').boundingBox())!;
    const previewWidthPts = (preview.width / pageBox.width) * 595.28;
    await confirmPosition(s);
    const file = await runAndDownload(s);
    const box = await findSignature(file.bytes, 0);
    expect(Math.round(previewWidthPts / 10) * 10, 'preview width in pt').toBe(200);
    expect(Math.round(box!.width), 'output width in pt must match the preview').toBe(200);
    await s.close();
  });

  it('BUG: stale page/position survives removing the file - signing the next (shorter) PDF fails with "Page number 3 exceeds total pages"', async () => {
    const s = await ToolSession.open(browser, 'sign');
    await s.upload([{ name: 'long.pdf', mimeType: PDF, bytes: await makePdf({ pages: 3 }) }]);
    await typeName(s, 'John Doe');
    await pickPosition(s, 0.5, 0.5, 3);
    // remove the file, upload a one-page document
    await s.page.locator('button[title="Remove file"]').click({ force: true });
    await s.upload([{ name: 'short.pdf', mimeType: PDF, bytes: await makePdf({ pages: 1 }) }]);
    if (await s.page.getByPlaceholder('First Last').count()) {
      await s.page.getByPlaceholder('First Last').fill('John Doe');
    } else {
      await typeName(s, 'John Doe');
    }
    await s.run();
    expect(await s.waitForResult(30_000)).toEqual({ status: 'complete' });
    await s.close();
  });

  it('BUG: stale page/position survives REPLACING the file through the drop zone', async () => {
    const s = await ToolSession.open(browser, 'sign');
    await s.upload([{ name: 'long.pdf', mimeType: PDF, bytes: await makePdf({ pages: 3 }) }]);
    await typeName(s, 'John Doe');
    await pickPosition(s, 0.5, 0.5, 3);
    await s.upload([{ name: 'short.pdf', mimeType: PDF, bytes: await makePdf({ pages: 1 }) }]);
    await s.page.getByText('short.pdf', { exact: true }).waitFor({ state: 'visible' });
    await s.run();
    expect(await s.waitForResult(30_000)).toEqual({ status: 'complete' });
    await s.close();
  });

  it('BUG(low): the typed-signature preview in the settings panel is black text on the dark panel (unreadable)', async () => {
    const s = await ToolSession.open(browser, 'sign');
    await s.upload([{ name: 'doc.pdf', mimeType: PDF, bytes: await makePdf({ pages: 1 }) }]);
    await typeName(s, 'John Doe');
    const preview = s.page.locator('p', { hasText: /^John Doe$/ }).first();
    await preview.waitFor({ state: 'visible' });
    const contrast = await preview.evaluate((node) => {
      const parse = (c: string) => (c.match(/[\d.]+/g) ?? []).map(Number);
      const lum = ([r, g, b]: number[]) => {
        const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
        return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
      };
      const fg = parse(getComputedStyle(node).color);
      let bg = [15, 23, 42];
      for (let e: Element | null = node; e; e = e.parentElement) {
        const c = parse(getComputedStyle(e).backgroundColor);
        if (c.length >= 3 && (c[3] === undefined || c[3] > 0.3)) { bg = c; break; }
      }
      const [l1, l2] = [lum(fg), lum(bg)].sort((a, b) => b - a);
      return (l1 + 0.05) / (l2 + 0.05);
    });
    expect(contrast, 'WCAG contrast ratio of the preview text against its panel').toBeGreaterThan(3);
    await s.close();
  });

  it('BUG: encrypted PDF - the error must be understandable, not pdf-lib developer text about `PDFDocument.load(..., { ignoreEncryption: true })`', async () => {
    const s = await ToolSession.open(browser, 'sign');
    await s.upload([{ name: 'locked.pdf', mimeType: PDF, bytes: await makeEncryptedLookingPdf() }]);
    await typeName(s, 'John Doe');
    await s.run();
    const result = await s.waitForResult(30_000);
    expect(result.status).toBe('error');
    const message = result.status === 'error' ? result.message : '';
    expect(message).toMatch(/encrypted|password/i);
    expect(message).not.toMatch(/PDFDocument\.load|ignoreEncryption/);
    await s.close();
  });
});

// ---------------------------------------------------------------------------
// Added by the adversarial verifier: defects the first audit pass missed.
// ---------------------------------------------------------------------------
describe('sign tool page - verifier additions (missed defects)', () => {
  it('BUG: a phone photo with EXIF orientation is previewed upright but embedded sideways (pdf-lib ignores EXIF)', async () => {
    const sharp = (await import('sharp')).default;
    // 600x200 stored pixels + Orientation=6 => every browser shows it as a 200x600 PORTRAIT image
    const jpeg = new Uint8Array(
      await sharp({ create: { width: 600, height: 200, channels: 3, background: { r: 20, g: 20, b: 20 } } })
        .withMetadata({ orientation: 6 })
        .jpeg()
        .toBuffer(),
    );
    const s = await ToolSession.open(browser, 'sign');
    await s.upload([{ name: 'doc.pdf', mimeType: PDF, bytes: await makePdf({ pages: 1 }) }]);
    await uploadSignatureImage(s, jpeg, 'photo.jpg', 'image/jpeg');
    const shown = await s.page.locator('img[alt="Signature"]').evaluate((el) => {
      const img = el as HTMLImageElement;
      return { w: img.naturalWidth, h: img.naturalHeight };
    });
    expect(shown, 'the browser preview honours EXIF orientation (portrait)').toEqual({ w: 200, h: 600 });
    await pickPosition(s, 0.5, 0.5);
    const file = await runAndDownload(s);
    const box = await findSignature(file.bytes, 0);
    expect(box).not.toBeNull();
    const seen = await viewerNormalized(file.bytes, 0, box!);
    // what the user saw: portrait. The output must be portrait too (either re-encoded upright or drawn rotated).
    const onScreenPortrait = Math.abs(seen.right.x) > 0.5 ? box!.height > box!.width : box!.width > box!.height;
    expect(onScreenPortrait, `output image box ${box!.width.toFixed(0)}x${box!.height.toFixed(0)}pt`).toBe(true);
    await s.close();
  });

  it('BUG(low): the Font Size field cannot be typed into - every keystroke is clamped to 8..72, so typing "12" gives 72', async () => {
    const s = await ToolSession.open(browser, 'sign');
    await s.upload([{ name: 'doc.pdf', mimeType: PDF, bytes: await makePdf({ pages: 1 }) }]);
    await typeName(s, 'John Doe');
    const input = s.page.locator('input[type="number"]').first();
    await input.click();
    await input.press('ControlOrMeta+a');
    await input.pressSequentially('12', { delay: 50 });
    await expect(input.inputValue()).resolves.toBe('12');
    await s.close();
  });

  it('BUG(low): position-selector preview of a long typed name is clipped by the fixed 400x150 canvas (output is not)', async () => {
    const s = await ToolSession.open(browser, 'sign');
    await s.upload([{ name: 'doc.pdf', mimeType: PDF, bytes: await makePdf({ pages: 1 }) }]);
    await typeName(s, 'Alexander Maximilian Johnson-Smith');
    await openPositionSelector(s);
    await clickOnPage(s, 0.5, 0.5);
    const inkTouchesEdge = await s.page.locator('img[alt="Signature preview"]').evaluate(async (el) => {
      const img = el as HTMLImageElement;
      const c = document.createElement('canvas');
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      const ctx = c.getContext('2d')!;
      ctx.drawImage(img, 0, 0);
      const col = (x: number) => ctx.getImageData(x, 0, 1, c.height).data;
      const hasInk = (d: Uint8ClampedArray) => { for (let i = 3; i < d.length; i += 4) if (d[i] > 40) return true; return false; };
      return hasInk(col(0)) || hasInk(col(c.width - 1));
    });
    expect(inkTouchesEdge, 'typed preview must show the whole name').toBe(false);
    await s.close();
  });
});
