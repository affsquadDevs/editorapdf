/**
 * fill-sign (HIDDEN tool - /tools/fill-sign is a 404). Lib-level audit of app/lib/pdf/fillSign.ts.
 * HALF STUB: the "sign" half delegates to the real signPdf(); the "fill" half does nothing -
 * `formData` is destructured and never used. ToolView always passes formData: {} and its settings
 * panel literally renders "Draw or type your signature here (stub)".
 */
import { describe, it, expect } from 'vitest';
import { fillSign } from '@/app/lib/pdf/fillSign';
import { makeFormPdf, makePdf, makePng, toFile, loadPdf, A4 } from '../helpers/fixtures';
import { placedImages } from './hidden.helpers';

const pngDataUrl = async (w = 200, h = 80) => `data:image/png;base64,${Buffer.from(await makePng(w, h)).toString('base64')}`;

describe('fillSign - the signature half (real)', () => {
  it('draws the signature image centred on the requested normalised point of the requested page', async () => {
    const out = await fillSign(toFile(await makePdf({ pages: 2 }), 'in.pdf'), {
      signatureData: await pngDataUrl(),
      signaturePage: 2,
      signatureX: 0.25,
      signatureY: 0.75,
    });
    expect(await placedImages(out, 0)).toHaveLength(0);
    const [img] = await placedImages(out, 1);
    expect(img.x + img.width / 2).toBeCloseTo(0.25 * A4[0], 0);
    expect(img.y + img.height / 2).toBeCloseTo(0.25 * A4[1], 0); // y is measured from the top
  });

  it('keeps the form interactive when only signing', async () => {
    const out = await fillSign(toFile(await makeFormPdf(), 'form.pdf'), { signatureData: await pngDataUrl() });
    expect((await loadPdf(out)).getForm().getFields()).toHaveLength(3);
  });

  it('a page number beyond the document rejects', async () => {
    await expect(
      fillSign(toFile(await makePdf({ pages: 1 }), 'in.pdf'), { signatureData: await pngDataUrl(), signaturePage: 5 }),
    ).rejects.toThrow(/exceeds total pages/i);
  });
});

describe('fillSign - defects', () => {
  it('BUG stub/option-ignored: formData is written into the form fields (today it is ignored completely)', async () => {
    const out = await fillSign(toFile(await makeFormPdf(), 'form.pdf'), {
      formData: { 'applicant.name': 'John Smith', 'applicant.country': 'Spain' },
    });
    const form = (await loadPdf(out)).getForm();
    expect(form.getTextField('applicant.name').getText()).toBe('John Smith');
    expect(form.getDropdown('applicant.country').getSelected()).toEqual(['Spain']);
  });

  it('BUG stub/option-ignored: formData AND a signature together - both are applied', async () => {
    const out = await fillSign(toFile(await makeFormPdf(), 'form.pdf'), {
      formData: { 'applicant.name': 'John Smith' },
      signatureData: await pngDataUrl(),
    });
    expect(await placedImages(out, 0)).toHaveLength(1);
    expect((await loadPdf(out)).getForm().getTextField('applicant.name').getText()).toBe('John Smith');
  });

  it('BUG coordinates: signatureX = 0 / signatureY = 0 (top-left corner) is honoured (today `signatureX || 0.5` turns 0 into the page centre)', async () => {
    const out = await fillSign(toFile(await makePdf({ pages: 1 }), 'in.pdf'), {
      signatureData: await pngDataUrl(),
      signatureX: 0,
      signatureY: 0,
    });
    const [img] = await placedImages(out, 0);
    // Verifier note: fix-agnostic - signPdf may legitimately clamp the image so it stays on the page, so we only
    // require "near the top-left corner", never "page centre" (today: centre = 297.64 / 420.9).
    expect(img.x + img.width / 2).toBeLessThan(A4[0] * 0.25);
    expect(img.y + img.height / 2).toBeGreaterThan(A4[1] * 0.75);
  });

  it('BUG misleading success: with nothing to fill and nothing to sign the call rejects instead of returning the untouched PDF as "Filled PDF"', async () => {
    const result = await fillSign(toFile(await makeFormPdf(), 'form.pdf'), {}).then(
      () => 'resolved',
      () => 'rejected',
    );
    expect(result).toBe('rejected');
  });
});
