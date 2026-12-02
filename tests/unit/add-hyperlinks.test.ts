import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { PDFArray, PDFDict, PDFName, PDFNumber, PDFString, PDFHexString } from 'pdf-lib';
import { addHyperlinks, normalizeUrl, toPdfUri, isValidLinkUrl, type Hyperlink } from '@/app/lib/pdf/addHyperlinks';
import { setUnicodeFontLoader, UNICODE_FONT_FILES, type UnicodeFontVariant } from '@/app/lib/pdf/unicodeText';
import {
  makePdf,
  makeAnnotatedPdf,
  makeFormPdf,
  makeOffsetBoxPdf,
  makeOutlinePdf,
  toFile,
  loadPdf,
  pageTexts,
  A4,
} from '../helpers/fixtures';

/* ------------------------------------------------------------------ helpers */

// The browser fetches /fonts/DejaVuSans*.ttf for non-WinAnsi labels; Node reads them from public/fonts.
const FONT_DIR = path.resolve(__dirname, '..', '..', 'public', 'fonts');
beforeAll(() => {
  setUnicodeFontLoader(async (variant: UnicodeFontVariant) =>
    new Uint8Array(fs.readFileSync(path.join(FONT_DIR, UNICODE_FONT_FILES[variant]))),
  );
});
afterAll(() => setUnicodeFontLoader(null));

async function openWithPdfjs(bytes: Uint8Array) {
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.js');
  const lib = pdfjs.getDocument ? pdfjs : pdfjs.default;
  return lib.getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
}

interface VisualLink {
  url: string | undefined;
  /** Rect as the reader shows it: top-left origin, fractions of the *displayed* page (what HyperlinkPreview uses). */
  rect: { x: number; y: number; w: number; h: number };
}

/** Link annotations of a page, with their rectangles converted to normalized *visual* coordinates by pdfjs. */
async function visualLinks(bytes: Uint8Array, pageNumber: number): Promise<VisualLink[]> {
  const doc = await openWithPdfjs(bytes);
  const page = await doc.getPage(pageNumber);
  const viewport = page.getViewport({ scale: 1 });
  const annots = (await page.getAnnotations()).filter((a: any) => a.subtype === 'Link');
  const out: VisualLink[] = annots.map((a: any) => {
    const [vx1, vy1, vx2, vy2] = viewport.convertToViewportRectangle(a.rect);
    const left = Math.min(vx1, vx2);
    const top = Math.min(vy1, vy2);
    return {
      url: a.url ?? a.unsafeUrl,
      rect: {
        x: left / viewport.width,
        y: top / viewport.height,
        w: Math.abs(vx2 - vx1) / viewport.width,
        h: Math.abs(vy2 - vy1) / viewport.height,
      },
    };
  });
  await doc.destroy();
  return out;
}

/** Text items of a page with their position in normalized visual coordinates. */
async function visualTextItems(bytes: Uint8Array, pageNumber: number) {
  const doc = await openWithPdfjs(bytes);
  const page = await doc.getPage(pageNumber);
  const viewport = page.getViewport({ scale: 1 });
  const content = await page.getTextContent();
  const items = content.items
    .filter((it: any) => it.str && it.str.trim())
    .map((it: any) => {
      const [vx, vy] = viewport.convertToViewportPoint(it.transform[4], it.transform[5]);
      return { str: it.str as string, x: vx / viewport.width, y: vy / viewport.height };
    });
  await doc.destroy();
  return items as Array<{ str: string; x: number; y: number }>;
}

function expectRectClose(actual: VisualLink['rect'], expected: VisualLink['rect'], tol = 0.005) {
  expect(Math.abs(actual.x - expected.x), `x ${actual.x} vs ${expected.x}`).toBeLessThan(tol);
  expect(Math.abs(actual.y - expected.y), `y ${actual.y} vs ${expected.y}`).toBeLessThan(tol);
  expect(Math.abs(actual.w - expected.w), `w ${actual.w} vs ${expected.w}`).toBeLessThan(tol);
  expect(Math.abs(actual.h - expected.h), `h ${actual.h} vs ${expected.h}`).toBeLessThan(tol);
}

const RECT = { x: 0.1, y: 0.2, w: 0.3, h: 0.05 };
const link = (over: Partial<Hyperlink> = {}): Hyperlink => ({
  url: 'https://example.com',
  pageNumber: 1,
  rect: RECT,
  ...over,
});

/* -------------------------------------------------------------------- tests */

describe('normalizeUrl', () => {
  it.each([
    ['https://example.com', 'https://example.com'],
    ['  https://example.com/a?b=1#c  ', 'https://example.com/a?b=1#c'],
    ['HTTP://EXAMPLE.COM', 'HTTP://EXAMPLE.COM'],
    ['mailto:jane@example.com', 'mailto:jane@example.com'],
    ['example.com', 'https://example.com'],
    ['www.example.co.uk/path/x.html', 'https://www.example.co.uk/path/x.html'],
    ['', ''],
    ['   ', ''],
  ])('%j -> %j', (input, expected) => {
    expect(normalizeUrl(input)).toBe(expected);
  });

  it('bare domains followed by a query, fragment or port are also upgraded to https://', () => {
    expect(normalizeUrl('example.com?utm=1')).toBe('https://example.com?utm=1');
    expect(normalizeUrl('example.com#pricing')).toBe('https://example.com#pricing');
    expect(normalizeUrl('example.com:8080/admin')).toBe('https://example.com:8080/admin');
  });
});

describe('addHyperlinks – annotation dictionary', () => {
  it('writes a valid /Link annotation with /A /URI, zero border and the expected /Rect on an A4 page', async () => {
    const out = await addHyperlinks(toFile(await makePdf({ pages: 2 }), 'doc.pdf'), { hyperlinks: [link()] });
    const doc = await loadPdf(out);
    const annots = doc.getPage(0).node.Annots()!;
    expect(annots.size()).toBe(1);
    const a = annots.lookup(0, PDFDict);
    expect(a.lookup(PDFName.of('Type'))).toBe(PDFName.of('Annot'));
    expect(a.lookup(PDFName.of('Subtype'))).toBe(PDFName.of('Link'));
    const border = a.lookup(PDFName.of('Border'), PDFArray);
    expect(border.asArray().map((n) => (n as PDFNumber).asNumber())).toEqual([0, 0, 0]);
    const action = a.lookup(PDFName.of('A'), PDFDict);
    expect(action.lookup(PDFName.of('S'))).toBe(PDFName.of('URI'));
    const uri = action.lookup(PDFName.of('URI')) as PDFString | PDFHexString;
    // a fix may normalise through the URL parser (adds the trailing slash) - both spellings are the same URL
    expect(uri.decodeText()).toMatch(/^https:\/\/example\.com\/?$/);
    const rect = a.lookup(PDFName.of('Rect'), PDFArray).asArray().map((n) => (n as PDFNumber).asNumber());
    const [W, H] = A4;
    expect(rect[0]).toBeCloseTo(0.1 * W, 2);
    expect(rect[1]).toBeCloseTo(H - 0.25 * H, 2);
    expect(rect[2]).toBeCloseTo(0.4 * W, 2);
    expect(rect[3]).toBeCloseTo(H - 0.2 * H, 2);
    // page 2 untouched
    expect(doc.getPage(1).node.Annots()?.size() ?? 0).toBe(0);
  });

  it('pdfjs sees the link at the requested visual position with the right URL', async () => {
    const out = await addHyperlinks(toFile(await makePdf({ pages: 1 }), 'doc.pdf'), { hyperlinks: [link()] });
    const links = await visualLinks(out, 1);
    expect(links).toHaveLength(1);
    expect(links[0].url).toBe('https://example.com/');
    expectRectClose(links[0].rect, RECT);
  });

  it('bare domain is upgraded, mailto is kept', async () => {
    const out = await addHyperlinks(toFile(await makePdf({ pages: 1 }), 'doc.pdf'), {
      hyperlinks: [link({ url: 'example.org/docs' }), link({ url: 'mailto:jane@example.com', rect: { ...RECT, y: 0.5 } })],
    });
    const links = await visualLinks(out, 1);
    expect(links.map((l) => l.url)).toEqual(['https://example.org/docs', 'mailto:jane@example.com']);
  });

  it('several links on several pages, mixed page sizes', async () => {
    const src = await makePdf({ pages: 3, sizes: [A4, [300, 300], [1000, 400]] });
    const out = await addHyperlinks(toFile(src, 'doc.pdf'), {
      hyperlinks: [
        link({ url: 'https://a.example', pageNumber: 1 }),
        link({ url: 'https://b.example', pageNumber: 2 }),
        link({ url: 'https://c.example', pageNumber: 3 }),
        link({ url: 'https://d.example', pageNumber: 3, rect: { x: 0.6, y: 0.7, w: 0.2, h: 0.1 } }),
      ],
    });
    expect((await visualLinks(out, 1)).map((l) => l.url)).toEqual(['https://a.example/']);
    const p2 = await visualLinks(out, 2);
    expectRectClose(p2[0].rect, RECT);
    const p3 = await visualLinks(out, 3);
    expect(p3.map((l) => l.url)).toEqual(['https://c.example/', 'https://d.example/']);
    expectRectClose(p3[1].rect, { x: 0.6, y: 0.7, w: 0.2, h: 0.1 });
  });

  it('keeps existing annotations, form fields, outlines and page text', async () => {
    const ann = await addHyperlinks(toFile(await makeAnnotatedPdf(), 'ann.pdf'), { hyperlinks: [link()] });
    const annDoc = await loadPdf(ann);
    expect(annDoc.getPage(0).node.Annots()!.size()).toBe(4);
    const urls = (await visualLinks(ann, 1)).map((l) => l.url);
    expect(urls).toContain('https://example.com/');

    const form = await addHyperlinks(toFile(await makeFormPdf(), 'form.pdf'), { hyperlinks: [link()] });
    expect((await loadPdf(form)).getForm().getTextField('applicant.name').getText()).toBe('Jane Doe');

    const outl = await addHyperlinks(
      toFile(await makeOutlinePdf([{ title: 'Keep me', pageIndex: 0 }], { pages: 2 }), 'o.pdf'),
      { hyperlinks: [link()] },
    );
    const d = await openWithPdfjs(outl);
    expect((await d.getOutline()).map((o: any) => o.title)).toEqual(['Keep me']);
    await d.destroy();

    const txt = await addHyperlinks(toFile(await makePdf({ pages: 2, label: (n) => `Body ${n}` }), 't.pdf'), {
      hyperlinks: [link()],
    });
    expect(await pageTexts(txt)).toEqual(['Body 1', 'Body 2']);
  });

  it('rect is clamped into the page (negative / oversized / tiny values)', async () => {
    const out = await addHyperlinks(toFile(await makePdf({ pages: 1 }), 'doc.pdf'), {
      hyperlinks: [
        link({ rect: { x: -1, y: -1, w: 5, h: 5 } }),
        link({ rect: { x: 0.99, y: 0.99, w: 0, h: 0 } }),
      ],
    });
    const links = await visualLinks(out, 1);
    expectRectClose(links[0].rect, { x: 0, y: 0, w: 1, h: 1 });
    expectRectClose(links[1].rect, { x: 0.98, y: 0.98, w: 0.02, h: 0.02 });
  });
});

describe('addHyperlinks – validation', () => {
  it('rejects an empty list', async () => {
    await expect(addHyperlinks(toFile(await makePdf(), 'doc.pdf'), { hyperlinks: [] })).rejects.toThrow(/at least one/i);
  });

  it.each(['javascript:alert(1)', 'file:///etc/passwd', 'ftp://example.com', 'data:text/html,x', 'not a url'])(
    'rejects unsupported scheme %j',
    async (url) => {
      await expect(addHyperlinks(toFile(await makePdf(), 'doc.pdf'), { hyperlinks: [link({ url })] })).rejects.toThrow(
        /Unsupported URL scheme|URL is required/,
      );
    },
  );

  it('rejects an empty URL', async () => {
    await expect(addHyperlinks(toFile(await makePdf(), 'doc.pdf'), { hyperlinks: [link({ url: '  ' })] })).rejects.toThrow(
      /URL is required/,
    );
  });

  it('a scheme with no host ("https://" – the default value of every newly added row) is rejected', async () => {
    await expect(
      addHyperlinks(toFile(await makePdf(), 'doc.pdf'), { hyperlinks: [link({ url: 'https://' })] }),
    ).rejects.toThrow();
  });

  it.each([0, -3, 4])('rejects out-of-range page %i', async (pageNumber) => {
    await expect(
      addHyperlinks(toFile(await makePdf({ pages: 3 }), 'doc.pdf'), { hyperlinks: [link({ pageNumber })] }),
    ).rejects.toThrow(/Invalid page number/);
  });

  it('zero-byte / non-PDF input rejects', async () => {
    await expect(addHyperlinks(toFile(new Uint8Array(0), 'e.pdf'), { hyperlinks: [link()] })).rejects.toThrow();
    await expect(addHyperlinks(toFile('plain text', 'e.pdf'), { hyperlinks: [link()] })).rejects.toThrow();
  });
});

describe('addHyperlinks – URI encoding', () => {
  it('non-ASCII URL (Cyrillic path) survives – stored percent-encoded', async () => {
    const url = 'https://uk.wikipedia.org/wiki/Україна';
    const out = await addHyperlinks(toFile(await makePdf({ pages: 1 }), 'doc.pdf'), { hyperlinks: [link({ url })] });
    const links = await visualLinks(out, 1);
    expect(links).toHaveLength(1);
    expect(decodeURI(links[0].url ?? '')).toBe(url);
  });

  it('URL containing an unbalanced ")" does not corrupt the PDF', async () => {
    const url = 'https://example.com/a)b';
    const out = await addHyperlinks(toFile(await makePdf({ pages: 2 }), 'doc.pdf'), { hyperlinks: [link({ url })] });
    expect(await pageTexts(out)).toEqual(['Page 1', 'Page 2']);
    const links = await visualLinks(out, 1);
    expect(links[0].url).toBe(url);
  });

  it('URL with balanced parentheses (Wikipedia style) works', async () => {
    const url = 'https://en.wikipedia.org/wiki/PDF_(disambiguation)';
    const out = await addHyperlinks(toFile(await makePdf({ pages: 1 }), 'doc.pdf'), { hyperlinks: [link({ url })] });
    expect((await visualLinks(out, 1))[0].url).toBe(url);
  });

  it('spaces inside a URL are percent-encoded in the stored /URI (PDF URIs are 7-bit ASCII per RFC 3986)', async () => {
    const out = await addHyperlinks(toFile(await makePdf({ pages: 1 }), 'doc.pdf'), {
      hyperlinks: [link({ url: 'https://example.com/my report.pdf' })],
    });
    const doc = await loadPdf(out);
    const a = doc.getPage(0).node.Annots()!.lookup(0, PDFDict);
    const uri = (a.lookup(PDFName.of('A'), PDFDict).lookup(PDFName.of('URI')) as PDFString).decodeText();
    expect(uri).toBe('https://example.com/my%20report.pdf');
  });
});

describe('addHyperlinks – visible label', () => {
  it('draws the label inside the link rectangle; without a label no text is added', async () => {
    const src = await makePdf({ pages: 1 });
    const withLabel = await addHyperlinks(toFile(src, 'doc.pdf'), { hyperlinks: [link({ label: 'Click here' })] });
    const items = await visualTextItems(withLabel, 1);
    const label = items.find((i) => i.str.includes('Click here'));
    expect(label, 'label text must be on the page').toBeTruthy();
    expect(label!.x).toBeGreaterThanOrEqual(RECT.x);
    expect(label!.x).toBeLessThanOrEqual(RECT.x + RECT.w);
    expect(label!.y).toBeGreaterThanOrEqual(RECT.y);
    expect(label!.y).toBeLessThanOrEqual(RECT.y + RECT.h);

    const noLabel = await addHyperlinks(toFile(src, 'doc.pdf'), { hyperlinks: [link({ label: '   ' })] });
    expect(await pageTexts(noLabel)).toEqual(['Page 1']);
  });

  it('Cyrillic label is drawn with the embedded Unicode font (no WinAnsi failure)', async () => {
    const out = await addHyperlinks(toFile(await makePdf({ pages: 1 }), 'doc.pdf'), {
      hyperlinks: [link({ label: 'Натисніть тут' })],
    });
    // How the label is rendered (embedded Unicode font, rasterised in the browser, ...) is up to the fix;
    // what must never happen is that the whole run throws and the user gets no link at all.
    const links = await visualLinks(out, 1);
    expect(links).toHaveLength(1);
    expect(links[0].url).toBe('https://example.com/');
  });

  it('emoji / CJK label does not make the tool fail', async () => {
    const out = await addHyperlinks(toFile(await makePdf({ pages: 1 }), 'doc.pdf'), {
      hyperlinks: [link({ label: '公式サイト 🔗' })],
    });
    expect(await visualLinks(out, 1)).toHaveLength(1);
  });

  it('a long label stays inside the link rectangle', async () => {
    const rect = { x: 0.08, y: 0.88, w: 0.42, h: 0.07 }; // the UI default box
    const label = Array.from({ length: 60 }, (_, i) => `word${i}`).join(' ');
    const out = await addHyperlinks(toFile(await makePdf({ pages: 1 }), 'doc.pdf'), {
      hyperlinks: [link({ rect, label })],
    });
    const items = (await visualTextItems(out, 1)).filter((i) => i.str.includes('word'));
    expect(items.length).toBeGreaterThan(0);
    for (const it of items) {
      expect(it.y, `"${it.str}" baseline at y=${it.y.toFixed(3)} is outside the box`).toBeLessThanOrEqual(rect.y + rect.h + 0.002);
    }
  });
});

describe('addHyperlinks – page geometry (what the preview shows is what the reader gets)', () => {
  it.each([90, 180, 270])('page with /Rotate %i – link lands where the user placed it in the preview', async (rot) => {
    const src = await makePdf({ pages: 1, rotations: [rot] });
    const out = await addHyperlinks(toFile(src, 'rot.pdf'), { hyperlinks: [link()] });
    const links = await visualLinks(out, 1);
    expect(links).toHaveLength(1);
    expectRectClose(links[0].rect, RECT);
  });

  it.each([90, 180, 270])('page with /Rotate %i – label is drawn inside the visual link box', async (rot) => {
    const src = await makePdf({ pages: 1, rotations: [rot] });
    const out = await addHyperlinks(toFile(src, 'rot.pdf'), { hyperlinks: [link({ label: 'Click here' })] });
    const label = (await visualTextItems(out, 1)).find((i) => i.str.includes('Click here'));
    expect(label).toBeTruthy();
    expect(label!.x).toBeGreaterThanOrEqual(RECT.x - 0.01);
    expect(label!.x).toBeLessThanOrEqual(RECT.x + RECT.w + 0.01);
    expect(label!.y).toBeGreaterThanOrEqual(RECT.y - 0.01);
    expect(label!.y).toBeLessThanOrEqual(RECT.y + RECT.h + 0.01);
  });

  it('MediaBox/CropBox not starting at 0,0 – link lands where the user placed it in the preview', async () => {
    const out = await addHyperlinks(toFile(await makeOffsetBoxPdf(), 'offset.pdf'), { hyperlinks: [link()] });
    const links = await visualLinks(out, 1);
    expect(links).toHaveLength(1);
    expectRectClose(links[0].rect, RECT);
  });
});
