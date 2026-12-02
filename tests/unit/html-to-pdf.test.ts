/**
 * html-to-pdf — unit tests for app/lib/pdf/htmlToPdf.ts (runs in Node: pdf-lib + File only).
 *
 * Tests whose name starts with "BUG" encode the EXPECTED behaviour and currently fail;
 * they are the regression tests for the fix phase.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { htmlToPdf } from '@/app/lib/pdf/htmlToPdf';
import { toFile, loadPdf, pageTexts } from '../helpers/fixtures';
import { setUnicodeFontLoader, UNICODE_FONT_FILES, type UnicodeFontVariant } from '@/app/lib/pdf/unicodeText';

// The libs fetch /fonts/DejaVuSans*.ttf in the browser; Node tests read them from public/fonts.
const FONT_DIR = path.resolve(__dirname, '../../public/fonts');
beforeAll(() => {
  setUnicodeFontLoader(async (variant: UnicodeFontVariant) =>
    new Uint8Array(fs.readFileSync(path.join(FONT_DIR, UNICODE_FONT_FILES[variant]))),
  );
});
afterAll(() => setUnicodeFontLoader(null));

interface TextItem { str: string; x: number; y: number; size: number; width: number }

/** Text items (with position) of every page, extracted with pdfjs (legacy Node build). */
async function pageItems(bytes: Uint8Array): Promise<TextItem[][]> {
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.js');
  const lib = pdfjs.getDocument ? pdfjs : pdfjs.default;
  const doc = await lib.getDocument({ data: new Uint8Array(bytes), verbosity: 0, useSystemFonts: true }).promise;
  const out: TextItem[][] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const content = await page.getTextContent();
    out.push(
      content.items
        .filter((it: any) => it.str && it.str.trim())
        .map((it: any) => ({
          str: it.str,
          x: it.transform[4],
          y: it.transform[5],
          size: Math.abs(it.transform[3]),
          width: it.width,
        })),
    );
  }
  await doc.destroy();
  return out;
}

const htmlFile = (html: string, name = 'page.html') => toFile(html, name, 'text/html');

const longHtml = (paragraphs: number) =>
  `<html><body>${Array.from({ length: paragraphs }, (_, i) =>
    `<p>Paragraph ${i + 1} lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore et dolore magna aliqua marker${i + 1}end.</p>`,
  ).join('\n')}</body></html>`;

describe('htmlToPdf — working behaviour', () => {
  it('renders the visible text of a small HTML file onto an A4 page', async () => {
    const out = await htmlToPdf(htmlFile('<html><body><h1>Hello World</h1><p>Simple paragraph.</p></body></html>'));
    const doc = await loadPdf(out);
    expect(doc.getPageCount()).toBe(1);
    const { width, height } = doc.getPage(0).getSize();
    expect([Math.round(width), Math.round(height)]).toEqual([595, 842]);
    const text = (await pageTexts(out)).join(' ');
    expect(text).toContain('Hello World');
    expect(text).toContain('Simple paragraph.');
  });

  it('accepts a raw HTML string as well as a File', async () => {
    const out = await htmlToPdf('<p>From string</p>');
    expect((await pageTexts(out)).join(' ')).toContain('From string');
  });

  it('does not print <script> and <style> bodies', async () => {
    const out = await htmlToPdf(
      '<html><head><style>body{color:red}</style><script>var secret = 1;</script></head><body><p>Visible</p></body></html>',
    );
    const text = (await pageTexts(out)).join(' ');
    expect(text).toContain('Visible');
    expect(text).not.toContain('color:red');
    expect(text).not.toContain('secret');
  });

  it('honours pageSize / orientation options of the lib', async () => {
    const out = await htmlToPdf('<p>x</p>', { pageSize: 'Letter', orientation: 'landscape' });
    const { width, height } = (await loadPdf(out)).getPage(0).getSize();
    expect([width, height]).toEqual([792, 612]);
  });

  it('repeated calls do not leak orientation state', async () => {
    await htmlToPdf('<p>x</p>', { orientation: 'landscape' });
    const out = await htmlToPdf('<p>x</p>', { orientation: 'portrait' });
    const { width, height } = (await loadPdf(out)).getPage(0).getSize();
    expect([width, height]).toEqual([595, 842]);
  });
});

describe('htmlToPdf — pagination', () => {
  it('BUG: a long document must continue on page 2+, not leave the added pages blank', async () => {
    const out = await htmlToPdf(htmlFile(longHtml(120)));
    const doc = await loadPdf(out);
    expect(doc.getPageCount()).toBeGreaterThan(1);
    const items = await pageItems(out);
    const emptyPages = items.map((p, i) => (p.length === 0 ? i + 1 : 0)).filter(Boolean);
    expect(emptyPages, `pages without any text: ${emptyPages.join(',')}`).toEqual([]);
  });

  it('BUG: overflow text must not be printed on top of page 1 again (different lines sharing one baseline)', async () => {
    const out = await htmlToPdf(htmlFile(longHtml(120)));
    const items = await pageItems(out);
    const byBaseline = new Map<string, Set<string>>();
    for (const it of items[0]) {
      const key = `${Math.round(it.x)}:${Math.round(it.y)}`;
      if (!byBaseline.has(key)) byBaseline.set(key, new Set());
      byBaseline.get(key)!.add(it.str);
    }
    const collisions = [...byBaseline.values()].filter((s) => s.size > 1);
    expect(collisions.length, `${collisions.length} baselines on page 1 carry 2+ different overlapping lines`).toBe(0);
  });

  it('no text line is drawn outside the vertical page bounds', async () => {
    const out = await htmlToPdf(htmlFile(longHtml(120)));
    const items = await pageItems(out);
    const offPage = items.flat().filter((it) => it.y < 0 || it.y > 842);
    expect(offPage.length).toBe(0);
  });

  it('BUG: the end of a long document must be visible on the last page', async () => {
    const out = await htmlToPdf(htmlFile(longHtml(120)));
    const doc = await loadPdf(out);
    const items = await pageItems(out);
    const last = items[items.length - 1];
    const pageHeight = doc.getPage(doc.getPageCount() - 1).getHeight();
    const hit = last.find((it) => it.str.includes('marker120end'));
    expect(hit, 'last paragraph not found on the last page').toBeTruthy();
    expect(hit!.y).toBeGreaterThan(0);
    expect(hit!.y).toBeLessThan(pageHeight);
  });
});

describe('htmlToPdf — text fidelity', () => {
  it('BUG: Cyrillic HTML must convert (site ships a uk locale) instead of throwing a WinAnsi error', async () => {
    const out = await htmlToPdf(htmlFile('<html><body><p>Привіт, світе! Це тест.</p></body></html>'));
    expect((await loadPdf(out)).getPageCount()).toBeGreaterThan(0);
    expect((await pageTexts(out)).join(' ')).toContain('Привіт');
  });

  it('BUG: CJK / emoji must not abort the conversion', async () => {
    await expect(htmlToPdf(htmlFile('<p>Price list 价格表 ✓ done 🙂</p>'))).resolves.toBeInstanceOf(Uint8Array);
  });

  it('BUG: characters outside WinAnsi that are common in Latin text (→ ≤ Ł ő) must not abort the conversion', async () => {
    await expect(htmlToPdf(htmlFile('<p>Step 1 → Step 2, x ≤ 5, Łódź, Erdős</p>'))).resolves.toBeInstanceOf(Uint8Array);
  });

  it('BUG: HTML entities must be decoded (&amp; &lt; &gt; &nbsp; &copy; &#8364; &quot;)', async () => {
    const out = await htmlToPdf(htmlFile('<p>AT&amp;T 5 &lt; 6 &gt; 4&nbsp;ok &copy; 2024 &#8364;10 &quot;q&quot;</p>'));
    const text = (await pageTexts(out)).join(' ');
    expect(text).not.toMatch(/&amp;|&lt;|&gt;|&nbsp;|&copy;|&#8364;|&quot;/);
    expect(text).toContain('AT&T');
    expect(text).toContain('5 < 6 > 4');
    expect(text).toContain('© 2024');
    expect(text).toContain('€10');
  });

  it('BUG: block elements (h1, p, li, br) must start on their own line instead of one run-on paragraph', async () => {
    const out = await htmlToPdf(
      htmlFile('<html><body><h1>Title</h1><p>First para</p><p>Second para</p><ul><li>Item A</li><li>Item B</li></ul>Line1<br>Line2</body></html>'),
    );
    const items = (await pageItems(out))[0];
    const yOf = (needle: string) => items.find((it) => it.str.includes(needle))?.y;
    const ys = ['Title', 'First para', 'Second para', 'Item A', 'Item B', 'Line2'].map(yOf);
    expect(ys.every((y) => typeof y === 'number')).toBe(true);
    // every block on its own baseline
    expect(new Set(ys.map((y) => Math.round(y as number))).size).toBe(ys.length);
  });

  it('BUG: the <title> of the document must not be printed as body text', async () => {
    const out = await htmlToPdf(htmlFile('<html><head><title>TabTitleOnly</title></head><body><p>Body</p></body></html>'));
    expect((await pageTexts(out)).join(' ')).not.toContain('TabTitleOnly');
  });

  it('BUG: a long unbreakable word (URL) must stay inside the right margin', async () => {
    const url = 'https://example.com/' + 'averyveryverylongpathsegment/'.repeat(8);
    const out = await htmlToPdf(htmlFile(`<p>See ${url} for details</p>`));
    const doc = await loadPdf(out);
    const pageWidth = doc.getPage(0).getWidth();
    const items = (await pageItems(out)).flat();
    const overflow = items.filter((it) => it.x + it.width > pageWidth);
    expect(overflow.map((o) => Math.round(o.x + o.width)), 'text runs ending beyond the page width').toEqual([]);
  });

  it('BUG: HTML comments containing ">" (e.g. IE conditional comments) must not leak into the PDF', async () => {
    const out = await htmlToPdf(htmlFile('<html><body><!--[if lt IE 9]><p>LEAKED-COMMENT</p><![endif]--><!-- a > b HIDDEN-NOTE --><p>Visible</p></body></html>'));
    const text = (await pageTexts(out)).join(' ');
    expect(text).toContain('Visible');
    expect(text).not.toContain('HIDDEN-NOTE');
    expect(text).not.toContain('LEAKED-COMMENT');
    expect(text).not.toContain('-->');
  });

  it('BUG: a Latin-1 / windows-1252 encoded HTML file (declared via <meta charset>) must convert, not die on U+FFFD', async () => {
    const head = '<html><head><meta charset="windows-1252"></head><body><p>caf';
    const tail = ' au lait</p></body></html>';
    const bytes = new Uint8Array([...Buffer.from(head, 'latin1'), 0xe9, ...Buffer.from(tail, 'latin1')]);
    const out = await htmlToPdf(toFile(bytes, 'latin1.html', 'text/html'));
    expect((await pageTexts(out)).join(' ')).toContain('café au lait');
  });

  it('BUG: an HTML file without any text must not be reported as a successful conversion of a blank page', async () => {
    // e.g. a page that only contains an <img> / <canvas>: the tool silently produces an empty PDF
    const html = '<html><body><img src="data:image/png;base64,iVBORw0KGgo=" alt=""></body></html>';
    let pages = 0;
    let threw = false;
    try {
      const out = await htmlToPdf(htmlFile(html));
      pages = (await pageItems(out)).flat().length;
    } catch {
      threw = true;
    }
    expect(threw || pages > 0, 'blank PDF returned without any warning').toBe(true);
  });
});

describe('htmlToPdf — bad input', () => {
  it('BUG (low): a binary non-HTML file (a PDF dropped onto the zone) must be rejected, not printed as text', async () => {
    const bytes = new Uint8Array([...Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n', 'latin1')]);
    await expect(htmlToPdf(toFile(bytes, 'document.pdf', 'application/pdf'))).rejects.toThrow();
  });
});

describe('html-to-pdf — what the UI promises vs. what it wires up', () => {
  const toolView = fs.readFileSync(path.resolve(__dirname, '../../app/components/ToolView.tsx'), 'utf8');
  const toolsMeta = fs.readFileSync(path.resolve(__dirname, '../../app/data/toolsMeta.ts'), 'utf8');

  it('BUG: tool is listed in ToolsPanel but missing from toolsMeta (page is a hard 404 because dynamicParams=false)', () => {
    expect(/'html-to-pdf'\s*:/.test(toolsMeta), "toolsMeta has no 'html-to-pdf' entry").toBe(true);
  });

  it('BUG: steps promise "enter a URL" and "Configure page size & margins" but ToolView hardcodes A4/portrait/20 and has no URL input', () => {
    const en = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../i18n/locales/en.json'), 'utf8'));
    const promisesUrl = /'html-to-pdf':[^\n]*enter a URL/.test(toolView) || /url/i.test(en['tools.view.html-to-pdf.steps.1'] ?? '');
    const promisesSettings = /'html-to-pdf':[^\n]*Configure page size & margins/.test(toolView) ||
      /page size|margin/i.test(en['tools.view.html-to-pdf.steps.2'] ?? '');
    const branch = toolView.slice(toolView.indexOf("} else if (tool.id === 'html-to-pdf') {"));
    const call = branch.slice(0, branch.indexOf("} else if (tool.id === 'word-to-pdf')"));
    const hardcoded = /pageSize:\s*'A4'/.test(call) && /orientation:\s*'portrait'/.test(call);
    // Either stop promising, or wire real state into the call.
    expect(promisesUrl && hardcoded, 'URL input promised but not implemented').toBe(false);
    expect(promisesSettings && hardcoded, 'page size & margin settings promised but hardcoded').toBe(false);
  });
});

// ── added by the convert-d verifier (defect the audit missed, verified) ──
describe('htmlToPdf — inline markup (verifier)', () => {
  it('BUG: inline tags (<b>, <a>, <sub>) must not inject spaces — "manual ," / "H 2 O" / "page 3 )"', async () => {
    const out = await htmlToPdf(htmlFile('<p>Read the <b>manual</b>, then add H<sub>2</sub>O (see <a href="#">page 3</a>).</p>'));
    const text = (await pageTexts(out)).join(' ').replace(/\s+/g, ' ');
    expect(text).toContain('Read the manual, then add H2O (see page 3).');
  });
});
