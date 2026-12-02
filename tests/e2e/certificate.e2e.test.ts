import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser } from 'playwright-core';
import { launchBrowser, ToolSession, BASE_URL } from '../helpers/browser';
import { makePdf, loadPdf, pageTexts } from '../helpers/fixtures';
import { makeP12, inspectPdfSignature, verifyCmsWithOpenssl } from '../unit/security-a.shared';

let browser: Browser;
beforeAll(async () => { browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); });

const PDF = 'application/pdf';
const P12 = 'application/x-pkcs12';

async function uploadCertificate(s: ToolSession, bytes: Uint8Array, name = 'audit-signer.p12') {
  await s.page.setInputFiles('input[type="file"][accept=".pfx,.p12"]', { name, mimeType: P12, buffer: Buffer.from(bytes) });
  await s.page.getByText(name, { exact: true }).waitFor({ state: 'visible' });
}

async function fillPassword(s: ToolSession, password: string) {
  await s.page.locator('input[type="password"]').fill(password);
}

async function fillReasonLocation(s: ToolSession, reason?: string, location?: string) {
  if (reason !== undefined) await s.page.getByPlaceholder('e.g.: Document approval').fill(reason);
  if (location !== undefined) await s.page.getByPlaceholder('e.g.: City, Country').fill(location);
}

describe('certificate tool page - what works', () => {
  it('upload PDF + .p12 + password + reason/location -> downloads <name>_certificate-signed.pdf with all pages', async () => {
    const { p12, password } = makeP12();
    const s = await ToolSession.open(browser, 'certificate');
    await s.upload([{ name: 'contract.pdf', mimeType: PDF, bytes: await makePdf({ pages: 2 }) }]);
    await uploadCertificate(s, p12);
    await fillPassword(s, password);
    await fillReasonLocation(s, 'Approval', 'Kyiv');
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(files).toHaveLength(1);
    expect(files[0].filename).toBe('contract_certificate-signed.pdf');
    const doc = await loadPdf(files[0].bytes);
    expect(doc.getPageCount()).toBe(2);
    expect((await pageTexts(files[0].bytes))[0]).toContain('Page 1');
    expect(s.pageErrors).toEqual([]);
    await s.close();
  });

  it('validation: missing certificate / missing password give clear errors', async () => {
    const { p12 } = makeP12();
    const s = await ToolSession.open(browser, 'certificate');
    await s.upload([{ name: 'contract.pdf', mimeType: PDF, bytes: await makePdf({ pages: 1 }) }]);
    await s.run();
    expect(await s.waitForResult(15_000)).toEqual({ status: 'error', message: 'Please upload a certificate file (.pfx or .p12)' });
    await uploadCertificate(s, p12);
    await s.run();
    await s.page.getByText('Please enter the certificate password').waitFor({ state: 'visible', timeout: 15_000 });
    await s.close();
  });

  it('Start Over forgets the certificate and the password', async () => {
    const { p12, password } = makeP12();
    const s = await ToolSession.open(browser, 'certificate');
    await s.upload([{ name: 'contract.pdf', mimeType: PDF, bytes: await makePdf({ pages: 1 }) }]);
    await uploadCertificate(s, p12);
    await fillPassword(s, password);
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    await s.page.getByRole('button', { name: 'Start Over' }).click();
    await s.upload([{ name: 'next.pdf', mimeType: PDF, bytes: await makePdf({ pages: 1 }) }]);
    await expect(s.page.locator('input[type="password"]').inputValue()).resolves.toBe('');
    await expect(s.page.getByText('audit-signer.p12', { exact: true }).count()).resolves.toBe(0);
    await s.close();
  });
});

describe('certificate tool page - the page promises "cryptographic proof", "tamper-evident seal", "X.509"', () => {
  it('the tool page really makes those promises (so the tests below are fair)', async () => {
    const s = await ToolSession.open(browser, 'certificate');
    const text = (await s.page.locator('body').innerText()).toLowerCase();
    expect(text).toContain('x.509');
    expect(text).toMatch(/cryptographic/);
    expect(text).toMatch(/tamper-evident/);
    await s.close();
  });

  it('BUG(critical): the downloaded PDF must carry a real, verifiable PKCS#7 signature made with the uploaded certificate', async () => {
    const { p12, password } = makeP12();
    const s = await ToolSession.open(browser, 'certificate');
    await s.upload([{ name: 'contract.pdf', mimeType: PDF, bytes: await makePdf({ pages: 2 }) }]);
    await uploadCertificate(s, p12);
    await fillPassword(s, password);
    await fillReasonLocation(s, 'Approval', 'Kyiv');
    await s.run();
    expect(await s.waitForResult()).toEqual({ status: 'complete' });
    const [file] = await s.download();
    const info = inspectPdfSignature(file.bytes);
    expect({
      hasSigDict: info.hasSigDict,
      hasByteRange: info.byteRange !== null,
      hasCms: info.cms !== null && info.cms.length > 256,
      sigFields: info.sigFieldCount,
    }).toEqual({ hasSigDict: true, hasByteRange: true, hasCms: true, sigFields: 1 });
    const verdict = verifyCmsWithOpenssl(file.bytes, info);
    expect(verdict.ok, verdict.output).toBe(true);
    await s.close();
  });

  it('BUG(critical): a WRONG certificate password must produce an error, not "Done! Your certificate-signed pdf is ready"', async () => {
    const { p12 } = makeP12();
    const s = await ToolSession.open(browser, 'certificate');
    await s.upload([{ name: 'contract.pdf', mimeType: PDF, bytes: await makePdf({ pages: 1 }) }]);
    await uploadCertificate(s, p12);
    await fillPassword(s, 'this-is-not-the-password');
    await s.run();
    const result = await s.waitForResult(60_000);
    expect(result.status).toBe('error');
    await s.close();
  });

  it('BUG(critical): a text file renamed to .p12 must produce an error, not a PDF stamped "Digitally Signed - Certificate: <file name>"', async () => {
    const s = await ToolSession.open(browser, 'certificate');
    await s.upload([{ name: 'contract.pdf', mimeType: PDF, bytes: await makePdf({ pages: 1 }) }]);
    await uploadCertificate(s, new TextEncoder().encode('not a certificate'), 'Ministry of Justice.p12');
    await fillPassword(s, 'x');
    await s.run();
    const result = await s.waitForResult(60_000);
    let stampedText = '';
    if (result.status === 'complete') {
      const [file] = await s.download();
      stampedText = (await pageTexts(file.bytes))[0];
    }
    expect({ status: result.status, stampedText }).toEqual({ status: 'error', stampedText: '' });
    await s.close();
  });

  it('BUG: Cyrillic reason/location must not fail with "WinAnsi cannot encode"', async () => {
    const { p12, password } = makeP12();
    const s = await ToolSession.open(browser, 'certificate');
    await s.upload([{ name: 'contract.pdf', mimeType: PDF, bytes: await makePdf({ pages: 1 }) }]);
    await uploadCertificate(s, p12);
    await fillPassword(s, password);
    await fillReasonLocation(s, 'Погодження договору', 'Київ');
    await s.run();
    expect(await s.waitForResult(60_000)).toEqual({ status: 'complete' });
    await s.close();
  });
});

// ---------------------------------------------------------------------------
// Added by the adversarial verifier: defect the first audit pass missed.
// ---------------------------------------------------------------------------
describe('certificate tool page - verifier additions (missed defects)', () => {
  // certificateSignPdf.ts:117 stamps `Date: ${new Date().toLocaleDateString()}` with a WinAnsi-only font.
  // In browsers whose UI locale formats dates with non-WinAnsi characters (bg-BG "18.09.2026 г.", ar-EG / fa-IR
  // native digits, ...) the tool fails on EVERY run, even with pure-ASCII input.
  for (const locale of ['bg-BG', 'ar-EG']) {
    it(`BUG: browser locale ${locale} - plain ASCII input must not fail with "WinAnsi cannot encode" (date line)`, async () => {
      const { p12, password } = makeP12();
      const context = await browser.newContext({ locale, acceptDownloads: true, viewport: { width: 1366, height: 900 } });
      const page = await context.newPage();
      try {
        await page.goto(`${BASE_URL}/en/tools/certificate`, { waitUntil: 'networkidle' });
        await page.setInputFiles('#tool-file-input-certificate', { name: 'contract.pdf', mimeType: PDF, buffer: Buffer.from(await makePdf({ pages: 1 })) });
        await page.setInputFiles('input[type="file"][accept=".pfx,.p12"]', { name: 'audit-signer.p12', mimeType: P12, buffer: Buffer.from(p12) });
        await page.locator('input[type="password"]').fill(password);
        await page.locator('button.btn-primary.btn-lg.w-full').last().click();
        const done = page.locator('div[class*="border-success-500"] h3').first();
        const error = page.locator('div[class*="border-error-500"] p[class*="text-error-400"]').first();
        const winner = await Promise.race([
          done.waitFor({ state: 'visible', timeout: 60_000 }).then(() => 'complete'),
          error.waitFor({ state: 'visible', timeout: 60_000 }).then(() => 'error'),
        ]);
        const message = winner === 'error' ? await error.textContent() : '';
        expect({ status: winner, message }).toEqual({ status: 'complete', message: '' });
      } finally {
        await context.close();
      }
    });
  }
});
