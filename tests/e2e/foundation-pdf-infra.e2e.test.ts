import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser, Request } from 'playwright-core';
import { launchBrowser, ToolSession, BASE_URL } from '../helpers/browser';
import { makePdf } from '../helpers/fixtures';

/**
 * Foundation: pdf.js must run entirely from this origin. The worker, CMaps and standard fonts
 * are served from /pdfjs/ (public/, copied by scripts/copy-static-assets.js) - a blocked CDN must
 * not break a single tool.
 */

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
});
afterAll(async () => {
  await browser?.close();
});

const PDF = 'application/pdf';
const decode = (bytes: Uint8Array) => new TextDecoder('utf-8', { fatal: true }).decode(bytes);

/** Minimal uncompressed PDF writer: objects[i] becomes object number i+1; object 1 must be the catalog. */
function buildRawPdf(objects: string[]): Uint8Array {
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefPos = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(out, 'latin1'));
}

/** Japanese text in a non-embedded CID font with a predefined CMap (needs cMapUrl to decode). */
function predefinedCMapPdf(): Uint8Array {
  const content = 'BT /F1 48 Tf 30 80 Td <65E5672C8A9E> Tj ET';
  return buildRawPdf([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 360 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type0 /BaseFont /HeiseiKakuGo-W5 /Encoding /UniJIS-UCS2-H /DescendantFonts [6 0 R] >>',
    '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /HeiseiKakuGo-W5 /CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 2 >> /FontDescriptor 7 0 R /DW 1000 >>',
    '<< /Type /FontDescriptor /FontName /HeiseiKakuGo-W5 /Flags 4 /FontBBox [0 -200 1000 900] /ItalicAngle 0 /Ascent 900 /Descent -200 /CapHeight 700 /StemV 80 >>',
  ]);
}

interface Trace {
  session: ToolSession;
  requests: Request[];
  cdnAttempts: string[];
}

/** Opens the tool with every cdnjs/unpkg request aborted and records all requests of the page. */
async function openIsolated(toolId: string): Promise<Trace> {
  const session = await ToolSession.open(browser, toolId);
  const requests: Request[] = [];
  const cdnAttempts: string[] = [];
  await session.context.route(/cdnjs\.cloudflare\.com|unpkg\.com|cdn\.jsdelivr\.net/, (route) => {
    cdnAttempts.push(route.request().url());
    return route.abort();
  });
  session.page.on('request', (req) => requests.push(req));
  return { session, requests, cdnAttempts };
}

const path = (url: string) => new URL(url).pathname;

describe('pdf.js runs from this origin (worker, CMaps, standard fonts self-hosted)', () => {
  it('pdf-to-text converts with every CDN blocked, and the worker comes from /pdfjs/pdf.worker.min.js', async () => {
    const { session: s, requests, cdnAttempts } = await openIsolated('pdf-to-text');
    await s.upload([{ name: 'report.pdf', mimeType: PDF, bytes: await makePdf({ pages: 3 }) }]);
    await s.run();
    const result = await s.waitForResult(120_000);
    expect(result).toEqual({ status: 'complete' });

    const files = await s.download();
    expect(files).toHaveLength(1);
    expect(files[0].filename).toBe('report.txt');
    const text = decode(files[0].bytes);
    for (const line of ['Page 1', 'Page 2', 'Page 3']) expect(text).toContain(line);

    const workerRequests = requests.filter((r) => path(r.url()) === '/pdfjs/pdf.worker.min.js');
    expect(workerRequests.length, 'worker must be fetched from /pdfjs/pdf.worker.min.js').toBeGreaterThanOrEqual(1);
    expect(new URL(workerRequests[0].url()).origin).toBe(new URL(BASE_URL).origin);
    const workerResponse = await workerRequests[0].response();
    expect(workerResponse?.status()).toBe(200);

    const thirdPartyWorker = requests.filter((r) => /pdf\.worker/.test(r.url()) && new URL(r.url()).origin !== new URL(BASE_URL).origin);
    expect(thirdPartyWorker.map((r) => r.url())).toEqual([]);
    expect(cdnAttempts.filter((u) => /pdf\.worker|pdfjs|cmaps|standard_fonts/.test(u))).toEqual([]);
    expect(s.pageErrors).toEqual([]);
    await s.close();
  });

  it('CJK text in a predefined-CMap font is extracted; the CMap is fetched from /pdfjs/cmaps/', async () => {
    const { session: s, requests } = await openIsolated('pdf-to-text');
    await s.upload([{ name: 'japanese.pdf', mimeType: PDF, bytes: predefinedCMapPdf() }]);
    await s.run();
    expect(await s.waitForResult(120_000)).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(decode(files[0].bytes)).toContain('日本語');

    const cmapRequests = requests.filter((r) => path(r.url()).startsWith('/pdfjs/cmaps/'));
    expect(cmapRequests.length, 'CMap must be fetched from /pdfjs/cmaps/').toBeGreaterThanOrEqual(1);
    expect(cmapRequests.map((r) => path(r.url()))).toContain('/pdfjs/cmaps/UniJIS-UCS2-H.bcmap');
    for (const r of cmapRequests) expect((await r.response())?.status()).toBe(200);
    await s.close();
  });

  it('the self-hosted assets are served by the app (not swallowed by the locale middleware)', async () => {
    const page = await browser.newPage();
    for (const p of ['/pdfjs/pdf.worker.min.js', '/pdfjs/cmaps/UniJIS-UCS2-H.bcmap', '/pdfjs/standard_fonts/FoxitFixed.pfb']) {
      const res = await page.request.get(`${BASE_URL}${p}`, { maxRedirects: 0 });
      expect(res.status(), p).toBe(200);
      expect((await res.body()).length, p).toBeGreaterThan(100);
    }
    const worker = await page.request.get(`${BASE_URL}/pdfjs/pdf.worker.min.js`);
    expect(await worker.text()).toMatch(/pdfjsVersion|pdf\.js|WorkerMessageHandler/);
    await page.close();
  });
});
