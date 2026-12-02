/**
 * validate (HIDDEN tool - /tools/validate is a 404). Lib-level audit of app/lib/pdf/validatePdf.ts.
 * Thin REAL implementation: "does pdf-lib manage to parse it and does it have >= 1 page".
 * pdfVersion is never filled and isEncrypted is hard-coded false. The UI's "validation profile"
 * buttons (PDF/A-1b, PDF/A-2b, PDF/X-4, WCAG 2.1) have no handler and nothing is passed to the lib.
 */
import { describe, it, expect } from 'vitest';
import { validatePdf } from '@/app/lib/pdf/validatePdf';
import { makePdf, toFile } from '../helpers/fixtures';
import { encryptedPdf, plainSave } from './hidden.helpers';

describe('validatePdf - working behaviour', () => {
  it('a healthy PDF is valid and the page count is reported', async () => {
    const res = await validatePdf(toFile(await makePdf({ pages: 3 }), 'ok.pdf'));
    expect(res.valid).toBe(true);
    expect(res.hasErrors).toBe(false);
    expect(res.issues.map((i) => i.message).join(' ')).toMatch(/3 page/);
  });

  it('zero-byte, plain-text and mid-file-truncated inputs are invalid with an error issue (never throws)', async () => {
    const good = await plainSave(await makePdf({ pages: 3 }));
    const inputs: Array<[string, Uint8Array]> = [
      ['empty', new Uint8Array(0)],
      ['text', new TextEncoder().encode('hello world')],
      ['half', good.subarray(0, Math.floor(good.length / 2))],
    ];
    for (const [name, bytes] of inputs) {
      const res = await validatePdf(toFile(bytes, `${name}.pdf`));
      expect(res.valid, name).toBe(false);
      expect(res.hasErrors, name).toBe(true);
      expect(res.issues.some((i) => i.type === 'error'), name).toBe(true);
    }
  });
});

describe('validatePdf - defects', () => {
  it('BUG wrong-output: a file whose xref table, trailer and %%EOF are missing is NOT reported as a valid PDF without any warning', async () => {
    const good = await plainSave(await makePdf({ pages: 3 }));
    const cut = good.subarray(0, Buffer.from(good).toString('latin1').lastIndexOf('\nxref\n') + 1);
    expect(Buffer.from(cut).toString('latin1')).not.toMatch(/trailer|%%EOF|startxref/);
    const res = await validatePdf(toFile(cut, 'no-trailer.pdf'));
    const flagged = !res.valid || res.issues.some((i) => i.type !== 'info');
    expect(flagged).toBe(true);
  });

  it('BUG wrong-output: junk before the %PDF header and a bogus startxref offset produce at least a warning', async () => {
    const good = await plainSave(await makePdf({ pages: 1 }));
    const text = Buffer.from(good).toString('latin1');
    const junk = new Uint8Array(Buffer.concat([Buffer.from('HTTP/1.1 200 OK\r\n\r\n'), Buffer.from(good)]));
    const badXref = new Uint8Array(Buffer.from(text.replace(/startxref\n\d+/, 'startxref\n999999'), 'latin1'));
    for (const [name, bytes] of [['junk-prefix', junk], ['bad-startxref', badXref]] as const) {
      const res = await validatePdf(toFile(bytes, `${name}.pdf`));
      expect(!res.valid || res.issues.some((i) => i.type !== 'info'), name).toBe(true);
    }
  });

  it('BUG wrong-output: isEncrypted is true for an encrypted PDF (hard-coded false; the file is loaded with ignoreEncryption)', async () => {
    const res = await validatePdf(toFile(encryptedPdf('secret'), 'enc.pdf'));
    expect(res.isEncrypted).toBe(true);
  });

  it('BUG wrong-output: pdfVersion is reported (declared in ValidationResult, never set)', async () => {
    const res = await validatePdf(toFile(await makePdf({ pages: 1 }), 'ok.pdf'));
    expect(res.pdfVersion).toBe('1.7');
  });
});
