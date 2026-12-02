/**
 * repair (HIDDEN tool - /tools/repair is a 404). Lib-level audit of app/lib/pdf/repairPdf.ts.
 * REAL (thin) implementation: pdf-lib's tolerant parser + re-save. That genuinely rebuilds a
 * missing/incorrect xref table and trailer; it cannot recover a file that is cut off mid-object.
 */
import { describe, it, expect } from 'vitest';
import { PDFDocument, PDFName } from 'pdf-lib';
import { repairPdf } from '@/app/lib/pdf/repairPdf';
import { makePdf, makeFormPdf, makeOutlinePdf, toFile, loadPdf, pageTexts } from '../helpers/fixtures';
import { encryptedPdf, plainSave } from './hidden.helpers';

const latin1 = (b: Uint8Array) => Buffer.from(b).toString('latin1');

describe('repairPdf - working behaviour', () => {
  it('a healthy PDF round-trips with pages, text, form fields and bookmarks intact', async () => {
    const out = await repairPdf(toFile(await makePdf({ pages: 3 }), 'ok.pdf'));
    expect(await pageTexts(out)).toEqual(['Page 1', 'Page 2', 'Page 3']);
    const form = await loadPdf(await repairPdf(toFile(await makeFormPdf(), 'form.pdf')));
    expect(form.getForm().getFields()).toHaveLength(3);
    const outlined = await loadPdf(await repairPdf(toFile(await makeOutlinePdf([{ title: 'One', pageIndex: 0 }], { pages: 2 }), 'o.pdf')));
    expect(outlined.catalog.has(PDFName.of('Outlines'))).toBe(true);
  });

  it('rebuilds a missing xref table + trailer', async () => {
    const good = await plainSave(await makePdf({ pages: 3 }));
    const cut = good.subarray(0, latin1(good).lastIndexOf('\nxref\n') + 1);
    expect(latin1(cut)).not.toMatch(/trailer|startxref|%%EOF/);
    const out = await repairPdf(toFile(cut, 'cut.pdf'));
    expect(latin1(out)).toMatch(/trailer[\s\S]*startxref\s+\d+\s+%%EOF/);
    expect(await pageTexts(out)).toEqual(['Page 1', 'Page 2', 'Page 3']);
  });

  it('fixes a bogus startxref offset and strips junk before the %PDF header', async () => {
    const good = await plainSave(await makePdf({ pages: 2 }));
    const badXref = new Uint8Array(Buffer.from(latin1(good).replace(/startxref\n\d+/, 'startxref\n999999'), 'latin1'));
    const junk = new Uint8Array(Buffer.concat([Buffer.from('HTTP/1.1 200 OK\r\n\r\n'), Buffer.from(good)]));
    for (const bytes of [badXref, junk]) {
      const out = await repairPdf(toFile(bytes, 'damaged.pdf'));
      expect(latin1(out).startsWith('%PDF-')).toBe(true);
      const startxref = Number(/startxref\s+(\d+)\s+%%EOF\s*$/.exec(latin1(out))![1]);
      expect(latin1(out).slice(startxref, startxref + 4)).toBe('xref');
      expect(await pageTexts(out)).toEqual(['Page 1', 'Page 2']);
    }
  });

  it('does not touch the stored metadata (updateMetadata: false)', async () => {
    const out = await repairPdf(toFile(await makePdf({ pages: 1, title: 'T', producer: 'Orig Producer' }), 'm.pdf'));
    const doc = await PDFDocument.load(out, { updateMetadata: false });
    expect(doc.getProducer()).toBe('Orig Producer');
    expect(doc.getTitle()).toBe('T');
  });

  it('an owner-password (no open password) encrypted PDF stays readable after repair', async () => {
    const out = await repairPdf(toFile(encryptedPdf('', 'Still readable'), 'enc.pdf'));
    expect(await pageTexts(out)).toEqual(['Still readable']);
  });

  it('zero-byte and non-PDF inputs reject with "Failed to repair PDF: ..."', async () => {
    await expect(repairPdf(toFile(new Uint8Array(0), 'empty.pdf'))).rejects.toThrow(/Failed to repair PDF/);
    await expect(repairPdf(toFile('hello world', 'text.pdf'))).rejects.toThrow(/Failed to repair PDF/);
  });
});

describe('repairPdf - defects', () => {
  it('BUG (most common real-world corruption): a download that was cut off mid-file is recovered up to the last intact page instead of failing', async () => {
    // 3 pages, uncompressed. Cut inside the LAST page's content stream: the catalog, the page tree,
    // pages 1-2 and their content are fully present in the remaining bytes.
    const good = await plainSave(await makePdf({ pages: 3 }));
    const cut = good.subarray(0, latin1(good).lastIndexOf('endstream') - 20);
    const result = await repairPdf(toFile(cut, 'truncated.pdf')).then(
      async (bytes) => ({ ok: true as const, texts: await pageTexts(bytes) }),
      (e) => ({ ok: false as const, message: String(e?.message ?? e) }),
    );
    expect(result.ok, result.ok ? '' : result.message).toBe(true);
    if (result.ok) expect(result.texts.slice(0, 2)).toEqual(['Page 1', 'Page 2']);
  });

  it('BUG misleading success: when no page object survived, repair rejects instead of returning a page-less PDF that no viewer opens', async () => {
    const good = await plainSave(await makePdf({ pages: 3 }));
    // cut just before the first /Type /Page object: catalog + page tree survive, every kid is dangling
    const cut = good.subarray(0, latin1(good).indexOf('/Type /Page\n') - 10);
    const result = await repairPdf(toFile(cut, 'no-pages.pdf')).then(
      async (bytes) => ({
        ok: true as const,
        opens: await pageTexts(bytes).then(
          (t) => t.length > 0,
          () => false,
        ),
      }),
      (e) => ({ ok: false as const, message: String(e?.message ?? e) }),
    );
    if (result.ok) expect(result.opens, 'repairPdf resolved, so the output must open and have pages').toBe(true);
  });

  it('BUG message: the failure text for an unrecoverable file is understandable (no "line:89 col:0 offset=907" parser jargon)', async () => {
    const good = await plainSave(await makePdf({ pages: 3 }));
    const half = good.subarray(0, Math.floor(good.length / 2));
    const message = await repairPdf(toFile(half, 'half.pdf')).then(
      () => '',
      (e) => String(e?.message ?? e),
    );
    expect(message).not.toMatch(/line:\d+ col:\d+ offset=\d+/);
  });
});
