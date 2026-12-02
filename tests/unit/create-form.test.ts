/**
 * create-form (HIDDEN tool - /tools/create-form is a 404). Lib-level audit of
 * app/lib/pdf/createForm.ts.
 *
 * Classification: STUB. The tool promises "add interactive form fields" (text fields, checkboxes,
 * dropdowns) but the lib only DRAWS a label and an empty rectangle - no AcroForm field is created,
 * `type`, `name`, `options` and `defaultValue` are never read. ToolView always calls it with
 * `fields: []`, which the lib rejects, so the tool could never succeed even if it were routed
 * (there is also no UI at all to define fields).
 *
 * Because the tool is unreachable and a pure stub, the tests below PASS today: they pin the stub
 * down on real bytes ("STUB PROOF"). The guard that keeps it out of the catalogue lives in
 * tests/unit/hidden.stubs.test.ts.
 */
import { describe, it, expect } from 'vitest';
import { createForm, type FormField } from '@/app/lib/pdf/createForm';
import { makePdf, toFile, loadPdf, pageTexts } from '../helpers/fixtures';

const pdfFile = async (pages = 2) => toFile(await makePdf({ pages }), 'in.pdf');
const textField: FormField = { type: 'text', name: 'full_name', label: 'Full name', pageNumber: 1, position: { x: 0.1, y: 0.3 } };

/** true once createForm really produces AcroForm fields. */
async function createFormDelivers(): Promise<boolean> {
  const out = await createForm(await pdfFile(), { fields: [textField] });
  return (await loadPdf(out)).getForm().getFields().some((f) => f.getName() === 'full_name');
}

describe('createForm - what it does today', () => {
  it('draws the label on the requested page and keeps the original text', async () => {
    const out = await createForm(await pdfFile(), { fields: [textField] });
    const texts = await pageTexts(out);
    expect(texts[0]).toContain('Page 1');
    expect(texts[0]).toContain('Full name');
    expect(texts[1]).not.toContain('Full name');
  });

  it('rejects an empty field list (which is exactly what ToolView passes: `fields: []`)', async () => {
    await expect(createForm(await pdfFile(), { fields: [] })).rejects.toThrow(/at least one form field/i);
  });
});

describe('STUB PROOF - createForm creates no interactive fields', () => {
  it('a "text" field produces NO AcroForm field (only a drawn rectangle)', async () => {
    expect(await createFormDelivers()).toBe(false);
  });

  it('checkbox / dropdown / radio definitions with options and defaults produce NO fields either', async () => {
    const fields: FormField[] = [
      { type: 'checkbox', name: 'agree', label: 'I agree', pageNumber: 1, position: { x: 0.1, y: 0.4 }, defaultValue: true },
      { type: 'dropdown', name: 'country', label: 'Country', pageNumber: 1, position: { x: 0.1, y: 0.5 }, options: ['UA', 'DE'], defaultValue: 'DE' },
      { type: 'radio', name: 'plan', label: 'Plan', pageNumber: 2, position: { x: 0.1, y: 0.3 }, options: ['Free', 'Pro'] },
    ];
    const out = await createForm(await pdfFile(), { fields });
    expect((await loadPdf(out)).getForm().getFields()).toEqual([]);
    // the option labels are not even drawn
    expect((await pageTexts(out)).join(' ')).not.toMatch(/\bUA\b|\bPro\b/);
  });

  it('a field on a page that does not exist is silently skipped and the call still resolves', async () => {
    const out = await createForm(await pdfFile(2), { fields: [{ ...textField, pageNumber: 7 }] });
    expect((await pageTexts(out)).join(' ')).not.toContain('Full name');
  });

  it('a Cyrillic label throws pdf-lib\'s raw WinAnsi error (StandardFonts only)', async () => {
    await expect(createForm(await pdfFile(), { fields: [{ ...textField, label: 'Прізвище' }] })).rejects.toThrow(/WinAnsi cannot encode/);
  });
});
