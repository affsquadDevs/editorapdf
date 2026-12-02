import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser, Page } from 'playwright-core';
import { createHash } from 'node:crypto';
import JSZip from 'jszip';
import sharp from 'sharp';
import { PDFDocument, rgb } from 'pdf-lib';
import { launchBrowser, ToolSession } from '../helpers/browser';
import { makePdf, makeOffsetBoxPdf, makeFormPdf, A4, LETTER } from '../helpers/fixtures';

let browser: Browser;
beforeAll(async () => { browser = await launchBrowser(); });
afterAll(async () => { await browser?.close(); });

const PDF = 'application/pdf';

// ───────────────────────── local helpers ─────────────────────────

/** ToolSession.open waits for "networkidle"; with ad scripts + a busy shared server that can time out. */
async function openTool(): Promise<ToolSession> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await ToolSession.open(browser, 'pdf-to-images');
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr;
}

async function unzip(bytes: Uint8Array) {
  const zip = await JSZip.loadAsync(bytes);
  const entries = Object.values(zip.files).filter((f) => !f.dir);
  return Promise.all(
    entries.map(async (e) => ({ name: e.name, bytes: new Uint8Array(await e.async('uint8array')) })),
  );
}

async function meta(bytes: Uint8Array) {
  const m = await sharp(Buffer.from(bytes)).metadata();
  return { format: m.format, width: m.width!, height: m.height! };
}

/** React-friendly way to move an <input type=range>. */
async function setRange(page: Page, nth: number, value: number) {
  await page.locator('input[type="range"]').nth(nth).evaluate((el, v) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setter.call(el, String(v));
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
}

const rangeInput = (page: Page) => page.locator('input[placeholder^="All pages"]');

async function pickFormat(page: Page, format: 'PNG' | 'JPEG' | 'WebP') {
  await page.getByRole('button', { name: format, exact: true }).click();
}

/** Page filled with a solid colour per page so that the rendered page can be identified by pixels. */
async function makeColourPdf(colours: Array<[number, number, number]>, size: [number, number] = [200, 100]) {
  const doc = await PDFDocument.create();
  for (const [r, g, b] of colours) {
    const page = doc.addPage(size);
    page.drawRectangle({ x: 0, y: 0, width: size[0], height: size[1], color: rgb(r, g, b) });
  }
  return doc.save();
}

async function dominant(bytes: Uint8Array): Promise<'red' | 'green' | 'blue' | 'white' | 'black' | 'other'> {
  const { channels } = await sharp(Buffer.from(bytes)).removeAlpha().stats();
  const [r, g, b] = channels.map((c) => c.mean);
  if (r > 200 && g > 200 && b > 200) return 'white';
  if (r < 50 && g < 50 && b < 50) return 'black';
  if (r > 180 && g < 80 && b < 80) return 'red';
  if (g > 180 && r < 80 && b < 80) return 'green';
  if (b > 180 && r < 80 && g < 80) return 'blue';
  return 'other';
}

// RC4 + standard security handler (V1/R2, 40 bit) - enough to build password-protected fixtures,
// because pdf-lib cannot write encrypted files.
function rc4(key: Uint8Array, data: Uint8Array): Uint8Array {
  const s = new Uint8Array(256);
  for (let i = 0; i < 256; i++) s[i] = i;
  let j = 0;
  for (let i = 0; i < 256; i++) {
    j = (j + s[i] + key[i % key.length]) & 255;
    [s[i], s[j]] = [s[j], s[i]];
  }
  const out = new Uint8Array(data.length);
  let a = 0;
  let b = 0;
  for (let k = 0; k < data.length; k++) {
    a = (a + 1) & 255;
    b = (b + s[a]) & 255;
    [s[a], s[b]] = [s[b], s[a]];
    out[k] = data[k] ^ s[(s[a] + s[b]) & 255];
  }
  return out;
}
const PAD = Uint8Array.from([
  0x28, 0xbf, 0x4e, 0x5e, 0x4e, 0x75, 0x8a, 0x41, 0x64, 0x00, 0x4e, 0x56, 0xff, 0xfa, 0x01, 0x08,
  0x2e, 0x2e, 0x00, 0xb6, 0xd0, 0x68, 0x3e, 0x80, 0x2f, 0x0c, 0xa9, 0xfe, 0x64, 0x53, 0x69, 0x7a,
]);
const padPw = (pw: string) => {
  const raw = Buffer.from(pw, 'latin1');
  const out = new Uint8Array(32);
  out.set(raw.subarray(0, 32));
  out.set(PAD.subarray(0, 32 - Math.min(32, raw.length)), Math.min(32, raw.length));
  return out;
};
const md5 = (...parts: Uint8Array[]) => {
  const h = createHash('md5');
  parts.forEach((p) => h.update(p));
  return new Uint8Array(h.digest());
};
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');

/** Hand-written RC4-40 encrypted PDF. userPassword '' => opens without prompt (owner-restricted file). */
function makeEncryptedPdf(userPassword: string, ownerPassword: string, pages = 2): Uint8Array {
  const id = md5(Buffer.from('editorapdf-fixture'));
  const P = -44;
  const pBytes = new Uint8Array(4);
  new DataView(pBytes.buffer).setInt32(0, P, true);
  const O = rc4(md5(padPw(ownerPassword)).subarray(0, 5), padPw(userPassword));
  const key = md5(padPw(userPassword), O, pBytes, id).subarray(0, 5);
  const U = rc4(key, PAD);
  const objKey = (num: number) =>
    md5(key, Uint8Array.from([num & 255, (num >> 8) & 255, (num >> 16) & 255, 0, 0])).subarray(0, 10);

  const objects: Array<{ num: number; body: Buffer }> = [];
  const fontNum = 3;
  const encNum = 4;
  let next = 5;
  const kids: number[] = [];
  for (let i = 0; i < pages; i++) {
    const pageNum = next++;
    const contentNum = next++;
    kids.push(pageNum);
    const content = Buffer.from(`BT /F1 24 Tf 40 120 Td (Secret page ${i + 1}) Tj ET`, 'latin1');
    const enc = rc4(objKey(contentNum), content);
    objects.push({
      num: pageNum,
      body: Buffer.from(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents ${contentNum} 0 R /Resources << /Font << /F1 ${fontNum} 0 R >> >> >>`,
      ),
    });
    objects.push({
      num: contentNum,
      body: Buffer.concat([
        Buffer.from(`<< /Length ${enc.length} >>\nstream\n`),
        Buffer.from(enc),
        Buffer.from('\nendstream'),
      ]),
    });
  }
  objects.push({ num: 1, body: Buffer.from('<< /Type /Catalog /Pages 2 0 R >>') });
  objects.push({
    num: 2,
    body: Buffer.from(`<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${pages} >>`),
  });
  objects.push({ num: fontNum, body: Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>') });
  objects.push({
    num: encNum,
    body: Buffer.from(`<< /Filter /Standard /V 1 /R 2 /O <${hex(O)}> /U <${hex(U)}> /P ${P} >>`),
  });
  objects.sort((a, b) => a.num - b.num);

  const chunks: Buffer[] = [Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
  const offsets: number[] = [];
  let pos = chunks[0].length;
  for (const o of objects) {
    offsets[o.num] = pos;
    const buf = Buffer.concat([Buffer.from(`${o.num} 0 obj\n`), o.body, Buffer.from('\nendobj\n')]);
    chunks.push(buf);
    pos += buf.length;
  }
  const size = next;
  let xref = `xref\n0 ${size}\n0000000000 65535 f \n`;
  for (let n = 1; n < size; n++) xref += `${String(offsets[n]).padStart(10, '0')} 00000 n \n`;
  xref += `trailer\n<< /Size ${size} /Root 1 0 R /Encrypt ${encNum} 0 R /ID [<${hex(id)}> <${hex(id)}>] >>\nstartxref\n${pos}\n%%EOF\n`;
  chunks.push(Buffer.from(xref));
  return new Uint8Array(Buffer.concat(chunks));
}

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

/**
 * Japanese text in a NON-embedded CID font that uses a predefined CMap (UniJIS-UCS2-H).
 * pdf.js can only decode it when getDocument() is given `cMapUrl` + `cMapPacked`.
 */
function makePredefinedCMapPdf(): Uint8Array {
  const content = 'BT /F1 48 Tf 30 80 Td <65E5672C8A9E65E5672C8A9E> Tj ET';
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

async function convert(s: ToolSession) {
  await s.run();
  return s.waitForResult(120_000);
}

// ───────────────────────── happy paths ─────────────────────────

describe('pdf-to-images: formats, naming, download', () => {
  it('PNG (default): 3-page A4 PDF -> ZIP with one correctly sized PNG per page', async () => {
    const s = await openTool();
    await s.upload([{ name: 'report.pdf', mimeType: PDF, bytes: await makePdf({ pages: 3 }) }]);
    expect(await convert(s)).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(files).toHaveLength(1);
    expect(files[0].filename).toMatch(/\.zip$/);
    const entries = await unzip(files[0].bytes);
    expect(entries.map((e) => e.name).sort()).toEqual(['report_page_1.png', 'report_page_2.png', 'report_page_3.png']);
    for (const e of entries) {
      const m = await meta(e.bytes);
      expect(m.format).toBe('png');
      // default scale 2x of 595.28 x 841.89pt
      expect(Math.abs(m.width - 1190)).toBeLessThanOrEqual(1);
      expect(Math.abs(m.height - 1683)).toBeLessThanOrEqual(1);
      // page background white, text is dark: not an empty / black canvas
      const { channels } = await sharp(Buffer.from(e.bytes)).removeAlpha().stats();
      expect(channels[0].mean).toBeGreaterThan(240);
      expect(channels[0].min).toBeLessThan(60);
    }
    expect(s.pageErrors).toEqual([]);
    await s.close();
  });

  it('ZIP is named after the PDF ("report_images.zip"), not "report_page_images.zip"', async () => {
    const s = await openTool();
    await s.upload([{ name: 'report.pdf', mimeType: PDF, bytes: await makePdf({ pages: 2 }) }]);
    expect(await convert(s)).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(files[0].filename).toBe('report_images.zip');
    await s.close();
  });

  it('ZIP name keeps dots of the source name ("q3.final.pdf" -> "q3.final_images.zip")', async () => {
    const s = await openTool();
    await s.upload([{ name: 'q3.final.pdf', mimeType: PDF, bytes: await makePdf({ pages: 2 }) }]);
    expect(await convert(s)).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(files[0].filename).toBe('q3.final_images.zip');
    await s.close();
  });

  it('single-page PDF downloads one image directly (no ZIP)', async () => {
    const s = await openTool();
    await s.upload([{ name: 'Звіт 2024.pdf', mimeType: PDF, bytes: await makePdf({ pages: 1 }) }]);
    expect(await convert(s)).toEqual({ status: 'complete' });
    const files = await s.download();
    expect(files).toHaveLength(1);
    expect(files[0].filename).toBe('Звіт 2024.png');
    expect((await meta(files[0].bytes)).format).toBe('png');
    await s.close();
  });

  it('JPEG: real JPEG bytes, .jpg names, white (not black) page background, quality slider changes size', async () => {
    const sizes: Record<string, number> = {};
    for (const q of [0.1, 1]) {
      const s = await openTool();
      await s.upload([
        { name: 'doc.pdf', mimeType: PDF, bytes: await makePdf({ pages: 1, lines: Array(30).fill('The quick brown fox jumps over the lazy dog 0123456789') }) },
      ]);
      await pickFormat(s.page, 'JPEG');
      await setRange(s.page, 0, q);
      expect(await convert(s)).toEqual({ status: 'complete' });
      const files = await s.download();
      expect(files[0].filename).toBe('doc.jpg');
      expect((await meta(files[0].bytes)).format).toBe('jpeg');
      const { channels } = await sharp(Buffer.from(files[0].bytes)).stats();
      expect(channels[0].mean).toBeGreaterThan(230); // white paper, not black
      sizes[String(q)] = files[0].bytes.length;
      await s.close();
    }
    expect(sizes['0.1']).toBeLessThan(sizes['1'] * 0.6);
  });

  it('WebP: real WebP bytes and .webp names inside the ZIP', async () => {
    const s = await openTool();
    await s.upload([{ name: 'doc.pdf', mimeType: PDF, bytes: await makePdf({ pages: 2 }) }]);
    await pickFormat(s.page, 'WebP');
    expect(await convert(s)).toEqual({ status: 'complete' });
    const entries = await unzip((await s.download())[0].bytes);
    expect(entries.map((e) => e.name).sort()).toEqual(['doc_page_1.webp', 'doc_page_2.webp']);
    for (const e of entries) expect((await meta(e.bytes)).format).toBe('webp');
    await s.close();
  });

  it('resolution scale slider is honoured (0.5x and 4x)', async () => {
    for (const [scale, w, h] of [[0.5, 306, 396], [4, 2448, 3168]] as const) {
      const s = await openTool();
      await s.upload([{ name: 'letter.pdf', mimeType: PDF, bytes: await makePdf({ pages: 1, size: LETTER }) }]);
      await setRange(s.page, 0, scale); // PNG: the only slider is the scale
      expect(await convert(s)).toEqual({ status: 'complete' });
      const m = await meta((await s.download())[0].bytes);
      expect([m.width, m.height]).toEqual([w, h]);
      await s.close();
    }
  });

  it('a multi-megabyte single image still downloads (4x, noisy page)', async () => {
    const doc = await PDFDocument.create();
    const noise = await sharp({
      create: { width: 1200, height: 1600, channels: 3, noise: { type: 'gaussian', mean: 128, sigma: 60 }, background: { r: 0, g: 0, b: 0 } } as any,
    }).png().toBuffer();
    const page = doc.addPage(A4);
    page.drawImage(await doc.embedPng(noise), { x: 0, y: 0, width: A4[0], height: A4[1] });
    const s = await openTool();
    await s.upload([{ name: 'noisy.pdf', mimeType: PDF, bytes: await doc.save() }]);
    await setRange(s.page, 0, 4);
    expect(await convert(s)).toEqual({ status: 'complete' });
    const files = await s.download(3000);
    expect(files).toHaveLength(1);
    expect(files[0].bytes.length).toBeGreaterThan(3_000_000);
    const m = await meta(files[0].bytes);
    expect(m.width).toBeGreaterThan(2300);
    await s.close();
  });
});

// ───────────────────────── page geometry ─────────────────────────

describe('pdf-to-images: page geometry', () => {
  it('honours /Rotate and mixed page sizes', async () => {
    const bytes = await makePdf({ pages: 3, sizes: [A4, LETTER, [300, 600]], rotations: [90, 0, 270] });
    const s = await openTool();
    await s.upload([{ name: 'mixed.pdf', mimeType: PDF, bytes }]);
    await setRange(s.page, 0, 1);
    expect(await convert(s)).toEqual({ status: 'complete' });
    const entries = await unzip((await s.download())[0].bytes);
    const byName = Object.fromEntries(await Promise.all(entries.map(async (e) => [e.name, await meta(e.bytes)] as const)));
    // page 1: A4 rotated 90 -> landscape
    expect(byName['mixed_page_1.png'].width).toBeGreaterThan(byName['mixed_page_1.png'].height);
    expect(Math.abs(byName['mixed_page_1.png'].width - 842)).toBeLessThanOrEqual(1);
    expect([byName['mixed_page_2.png'].width, byName['mixed_page_2.png'].height]).toEqual([612, 792]);
    expect([byName['mixed_page_3.png'].width, byName['mixed_page_3.png'].height]).toEqual([600, 300]);
    await s.close();
  });

  it('renders the CropBox area for pages whose boxes do not start at 0,0', async () => {
    const s = await openTool();
    await s.upload([{ name: 'offset.pdf', mimeType: PDF, bytes: await makeOffsetBoxPdf() }]);
    await setRange(s.page, 0, 1);
    expect(await convert(s)).toEqual({ status: 'complete' });
    const entries = await unzip((await s.download())[0].bytes);
    expect(entries).toHaveLength(2);
    for (const e of entries) {
      const m = await meta(e.bytes);
      expect([m.width, m.height]).toEqual([500, 700]);
    }
    await s.close();
  });
});

// ───────────────────────── page selection ─────────────────────────

describe('pdf-to-images: "Pages to convert" field', () => {
  const colours: Array<[number, number, number]> = [[1, 0, 0], [0, 1, 0], [0, 0, 1], [0, 0, 0], [1, 1, 1]];
  const names = ['red', 'green', 'blue', 'black', 'white'];

  async function runRange(range: string) {
    const s = await openTool();
    await s.upload([{ name: 'c.pdf', mimeType: PDF, bytes: await makeColourPdf(colours) }]);
    await rangeInput(s.page).waitFor({ state: 'visible' });
    await rangeInput(s.page).fill(range);
    await setRange(s.page, 0, 0.5);
    const result = await convert(s);
    let pages: Array<{ name: string; colour: string }> = [];
    if (result.status === 'complete') {
      const files = await s.download();
      const images = files[0].filename.endsWith('.zip')
        ? await unzip(files[0].bytes)
        : [{ name: files[0].filename, bytes: files[0].bytes }];
      pages = await Promise.all(images.map(async (i) => ({ name: i.name, colour: await dominant(i.bytes) })));
      pages.sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
    }
    await s.close();
    return { result, pages };
  }

  it('"1,3" converts exactly pages 1 and 3', async () => {
    const { result, pages } = await runRange('1,3');
    expect(result.status).toBe('complete');
    expect(pages).toEqual([
      { name: 'c_page_1.png', colour: names[0] },
      { name: 'c_page_3.png', colour: names[2] },
    ]);
  });

  it('tolerates spaces and duplicates: " 2 - 3 , 3, 2 "', async () => {
    const { result, pages } = await runRange(' 2 - 3 , 3, 2 ');
    expect(result.status).toBe('complete');
    expect(pages.map((p) => p.colour)).toEqual(['green', 'blue']);
  });

  it('single selected page', async () => {
    const { result, pages } = await runRange('4');
    expect(result.status).toBe('complete');
    expect(pages.map((p) => p.colour)).toEqual(['black']);
  });

  it('garbage only ("abc") ends in a readable error, not a spinner', async () => {
    const { result } = await runRange('abc');
    expect(result.status).toBe('error');
  });

  it('"0" ends in a readable error', async () => {
    const { result } = await runRange('0');
    expect(result.status).toBe('error');
  });

  it('a fully out-of-range selection ("10-20" of 5 pages) is an error, not the LAST page', async () => {
    const { result, pages } = await runRange('10-20');
    expect(
      result.status,
      `converted ${JSON.stringify(pages)} although pages 10-20 do not exist`,
    ).toBe('error');
  });

  it('a reversed range ("1,5-3") is read as 3-5 (or refused), never silently dropped', async () => {
    const { result, pages } = await runRange('1,5-3');
    // Either treat 5-3 as 3-5, or refuse with an error. Silently returning only page 1 is wrong.
    if (result.status === 'complete') {
      expect(pages.map((p) => p.colour)).toEqual(['red', 'blue', 'black', 'white']);
    } else {
      expect(result.status).toBe('error');
    }
  });

  it('an invalid token next to a valid one ("2,x9") is an error', async () => {
    const { result, pages } = await runRange('2,x9');
    expect(
      result.status,
      `silently converted ${JSON.stringify(pages)} and ignored "x9"`,
    ).toBe('error');
  });
});

// ───────────────────────── content fidelity ─────────────────────────

describe('pdf-to-images: content fidelity', () => {
  it('filled form fields and annotations are visible in the image', async () => {
    const s = await openTool();
    await s.upload([{ name: 'form.pdf', mimeType: PDF, bytes: await makeFormPdf() }]);
    await rangeInput(s.page).waitFor({ state: 'visible' });
    await rangeInput(s.page).fill('1');
    await setRange(s.page, 0, 1);
    expect(await convert(s)).toEqual({ status: 'complete' });
    const png = (await s.download())[0].bytes;
    // text field "Jane Doe" sits at x=50..250, y=600..624 (PDF space) on an A4 page -> top-left space y = 842-624
    const region = await sharp(Buffer.from(png)).removeAlpha().extract({ left: 52, top: Math.round(841.89 - 622), width: 120, height: 20 }).stats();
    expect(region.channels[0].min, 'field value was not rendered').toBeLessThan(100);
    await s.close();
  });

  it('CJK text that relies on a predefined CMap is rendered (self-hosted cmaps)', async () => {
    const s = await openTool();
    await s.upload([{ name: 'jp.pdf', mimeType: PDF, bytes: makePredefinedCMapPdf() }]);
    await setRange(s.page, 0, 1);
    const r = await convert(s);
    expect(r, JSON.stringify(r)).toEqual({ status: 'complete' });
    const png = (await s.download())[0].bytes;
    const { channels } = await sharp(Buffer.from(png)).removeAlpha().stats();
    // 6 large glyphs must leave dark pixels; a pure white page means the text was silently dropped
    expect(channels[0].min, 'page rendered completely blank').toBeLessThan(100);
    await s.close();
  });
});

// ───────────────────────── bad input ─────────────────────────

describe('pdf-to-images: problem files', () => {
  it('corrupt file -> error card (no spinner, no crash)', async () => {
    const s = await openTool();
    await s.upload([{ name: 'broken.pdf', mimeType: PDF, bytes: new TextEncoder().encode('%PDF-1.4 garbage garbage') }]);
    const r = await convert(s);
    expect(r.status).toBe('error');
    expect(s.pageErrors).toEqual([]);
    await s.close();
  });

  it('zero-byte file -> error card', async () => {
    const s = await openTool();
    await s.upload([{ name: 'empty.pdf', mimeType: PDF, bytes: new Uint8Array(0) }]);
    const r = await convert(s);
    expect(r.status).toBe('error');
    await s.close();
  });

  it('password-protected PDF -> error that mentions the password / protection', async () => {
    const s = await openTool();
    await s.upload([{ name: 'locked.pdf', mimeType: PDF, bytes: makeEncryptedPdf('secret', 'owner') }]);
    const r = await convert(s);
    expect(r.status).toBe('error');
    if (r.status === 'error') expect(r.message.toLowerCase()).toMatch(/password|protected|encrypted/);
    await s.close();
  });

  it('owner-restricted PDF (opens without password) converts and shows the page selector', async () => {
    const s = await openTool();
    await s.upload([{ name: 'restricted.pdf', mimeType: PDF, bytes: makeEncryptedPdf('', 'owner', 3) }]);
    // Poll instead of a fixed 1.5 s sleep: a fix that counts pages with pdf.js has to load the worker first,
    // which can take several seconds on a busy machine (verifier change - avoids a flaky regression test).
    const selectorVisible = await rangeInput(s.page)
      .waitFor({ state: 'visible', timeout: 15_000 })
      .then(() => true)
      .catch(() => false);
    await setRange(s.page, 0, 0.5);
    const r = await convert(s);
    expect(r.status).toBe('complete'); // pdf.js opens it fine
    const entries = await unzip((await s.download())[0].bytes);
    expect(entries).toHaveLength(3);
    expect(selectorVisible, '"Pages to convert" input is missing for an openable PDF').toBe(true);
    await s.close();
  });

  it('a page too large for a <canvas> at the chosen scale ends in a readable error, not a 0-byte image', async () => {
    // 36 x 120 inch banner at 4x -> 10368 x 34560 px, above Chrome's canvas limits (32767 px / 268 MP).
    // canvas.toDataURL() then returns "data:," and the tool offers an empty file as a success.
    const s = await openTool();
    await s.upload([{ name: 'banner.pdf', mimeType: PDF, bytes: await makePdf({ pages: 1, size: [2592, 8640] }) }]);
    await setRange(s.page, 0, 4);
    const r = await convert(s);
    if (r.status === 'complete') {
      const files = await s.download(2000);
      expect(files).toHaveLength(1);
      expect(files[0].bytes.length, 'downloaded image is empty (canvas size limit exceeded)').toBeGreaterThan(1000);
      expect((await meta(files[0].bytes)).format).toBe('png');
    } else {
      // an explicit, readable error is an acceptable outcome as well
      expect(r.message.length).toBeGreaterThan(10);
    }
    await s.close();
  });

  it('conversion does not depend on a third-party CDN (self-hosted pdf.js worker)', async () => {
    const s = await openTool();
    // Simulates a corporate proxy / content blocker / flaky network: the app itself is reachable, cdnjs is not.
    await s.context.route(/cdnjs\.cloudflare\.com/, (route) => route.abort());
    await s.upload([{ name: 'doc.pdf', mimeType: PDF, bytes: await makePdf({ pages: 1 }) }]);
    const r = await convert(s);
    expect(r, JSON.stringify(r)).toEqual({ status: 'complete' });
    await s.close();
  });
});

// ───────────────────────── state handling ─────────────────────────

describe('pdf-to-images: state between runs', () => {
  it('Start Over resets format and page selection', async () => {
    const s = await openTool();
    await s.upload([{ name: 'a.pdf', mimeType: PDF, bytes: await makePdf({ pages: 3 }) }]);
    await pickFormat(s.page, 'JPEG');
    await rangeInput(s.page).fill('2');
    expect(await convert(s)).toEqual({ status: 'complete' });
    await s.page.getByRole('button', { name: 'Start Over' }).click();
    await s.upload([{ name: 'b.pdf', mimeType: PDF, bytes: await makePdf({ pages: 2 }) }]);
    await rangeInput(s.page).waitFor({ state: 'visible' });
    expect(await rangeInput(s.page).inputValue()).toBe('');
    expect(await convert(s)).toEqual({ status: 'complete' });
    const files = await s.download();
    const entries = await unzip(files[0].bytes);
    expect(entries.map((e) => e.name).sort()).toEqual(['b_page_1.png', 'b_page_2.png']);
    await s.close();
  });

  it('removing the file clears the page selection + page count for the next PDF', async () => {
    const s = await openTool();
    await s.upload([{ name: 'five.pdf', mimeType: PDF, bytes: await makeColourPdf([[1, 0, 0], [0, 1, 0], [0, 0, 1], [0, 0, 0], [1, 1, 1]]) }]);
    await rangeInput(s.page).waitFor({ state: 'visible' });
    await rangeInput(s.page).fill('4-5');
    await s.page.locator('button[title="Remove file"]').first().click({ force: true });
    await expect.poll(() => s.page.locator('button[title="Remove file"]').count()).toBe(0);
    await s.upload([{ name: 'two.pdf', mimeType: PDF, bytes: await makeColourPdf([[1, 0, 0], [0, 1, 0]]) }]);
    await rangeInput(s.page).waitFor({ state: 'visible' });
    expect(await rangeInput(s.page).inputValue(), 'page selection of the removed file is still applied').toBe('');
    await s.close();
  });
});
