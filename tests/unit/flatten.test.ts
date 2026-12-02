import { describe, it, expect } from 'vitest';
import { PDFDocument, PDFName, PDFDict, PDFArray, PDFString, PDFHexString, StandardFonts } from 'pdf-lib';
import { flattenPdf } from '@/app/lib/pdf/flattenPdf';
import { makePdf, makePdfDoc, makeFormPdf, makeAnnotatedPdf, makeOutlinePdf, toFile, loadPdf, pageTexts } from '../helpers/fixtures';

function annotSubtypes(doc: PDFDocument, pageIndex: number): string[] {
  const annots = doc.getPage(pageIndex).node.Annots();
  if (!annots) return [];
  const out: string[] = [];
  for (let i = 0; i < annots.size(); i++) {
    const a = annots.lookupMaybe(i, PDFDict);
    const st = a?.get(PDFName.of('Subtype'));
    out.push(st ? String(st).replace('/', '') : '?');
  }
  return out;
}

/** Page with a Stamp + FreeText annotation that both carry a real appearance stream (/AP /N) with text. */
async function makeAppearanceAnnotPdf(): Promise<Uint8Array> {
  const doc = await makePdfDoc({ pages: 1 });
  const ctx = doc.context;
  const page = doc.getPage(0);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const mkAp = (text: string) =>
    ctx.register(
      ctx.stream(`BT /F1 12 Tf 2 5 Td (${text}) Tj ET`, {
        Type: 'XObject',
        Subtype: 'Form',
        BBox: [0, 0, 120, 20],
        Resources: { Font: { F1: font.ref } },
      }),
    );
  const stamp = ctx.obj({ Type: 'Annot', Subtype: 'Stamp', Rect: [300, 600, 420, 620], F: 4, AP: { N: mkAp('STAMPED') } });
  const freeText = ctx.obj({
    Type: 'Annot',
    Subtype: 'FreeText',
    Rect: [300, 500, 420, 520],
    F: 4,
    Contents: PDFString.of('MARGINNOTE'),
    DA: PDFString.of('/F1 12 Tf 0 g'),
    AP: { N: mkAp('MARGINNOTE') },
  });
  const link = ctx.obj({
    Type: 'Annot',
    Subtype: 'Link',
    Rect: [50, 700, 250, 720],
    Border: [0, 0, 0],
    A: { Type: 'Action', S: 'URI', URI: PDFString.of('https://example.com') },
  });
  page.node.set(PDFName.of('Annots'), ctx.obj([ctx.register(stamp), ctx.register(freeText), ctx.register(link)]));
  return doc.save();
}

async function makeFormAndAnnotPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.load(await makeAppearanceAnnotPdf());
  const form = doc.getForm();
  const tf = form.createTextField('who');
  tf.setText('Jane Doe');
  tf.addToPage(doc.getPage(0), { x: 50, y: 400, width: 200, height: 24 });
  return doc.save();
}

describe('flattenPdf - form fields', () => {
  it('removes every AcroForm field - "no editable layers left behind"', async () => {
    const out = await flattenPdf(toFile(await makeFormPdf(), 'form.pdf'));
    const doc = await loadPdf(out);
    expect(doc.getForm().getFields().map((f) => f.getName())).toEqual([]);
  });

  it('no /Widget annotations remain on the page', async () => {
    const out = await flattenPdf(toFile(await makeFormPdf(), 'form.pdf'));
    const doc = await loadPdf(out);
    expect(annotSubtypes(doc, 0).filter((s) => s === 'Widget')).toEqual([]);
    // pdf-lib's form.flatten() deletes the widget objects but leaves their refs in /Annots -
    // the page must not be left with dangling references ('?' = entry that no longer resolves).
    expect(annotSubtypes(doc, 0).filter((s) => s === '?')).toEqual([]);
  });

  it('the filled-in values become part of the page content', async () => {
    const src = await makeFormPdf();
    // sanity: before flattening the value only lives in the widget, not in the page content
    expect((await pageTexts(src))[0]).not.toContain('Jane Doe');
    const out = await flattenPdf(toFile(src, 'form.pdf'));
    const text = (await pageTexts(out))[0];
    expect(text).toContain('Page 1');
    expect(text).toContain('Jane Doe');
    expect(text).toContain('Ukraine');
  });

  it('output differs from a plain load+save of the input', async () => {
    const src = await makeFormPdf();
    const out = await flattenPdf(toFile(src, 'form.pdf'));
    const resaved = await (await PDFDocument.load(src)).save();
    expect(Buffer.from(out).equals(Buffer.from(resaved))).toBe(false);
  });

  it('flattenForms:false leaves the form interactive', async () => {
    const out = await flattenPdf(toFile(await makeFormPdf(), 'form.pdf'), { flattenForms: false, flattenAnnotations: true });
    const doc = await loadPdf(out);
    expect(doc.getForm().getFields()).toHaveLength(3);
    expect(doc.getForm().getTextField('applicant.name').getText()).toBe('Jane Doe');
  });

  it('does not crash on a text field that has a non-Latin value and no appearance stream', async () => {
    const doc = await makePdfDoc({ pages: 1 });
    const form = doc.getForm();
    const tf = form.createTextField('name');
    tf.addToPage(doc.getPage(0), { x: 50, y: 600, width: 200, height: 24 });
    tf.acroField.dict.set(PDFName.of('V'), PDFHexString.fromText('Привіт 你好'));
    for (const w of tf.acroField.getWidgets()) w.dict.delete(PDFName.of('AP'));
    const src = await doc.save({ updateFieldAppearances: false });
    const out = await flattenPdf(toFile(src, 'cyr.pdf'));
    expect((await loadPdf(out)).getPageCount()).toBe(1);
  });
});

describe('flattenPdf - annotations', () => {
  it('annotations with an appearance are burned into the page and removed from /Annots', async () => {
    const src = await makeAppearanceAnnotPdf();
    expect((await pageTexts(src))[0]).not.toContain('STAMPED');
    const out = await flattenPdf(toFile(src, 'annots.pdf'));
    const doc = await loadPdf(out);
    const left = annotSubtypes(doc, 0);
    expect(left).not.toContain('Stamp');
    expect(left).not.toContain('FreeText');
    const text = (await pageTexts(out))[0];
    expect(text).toContain('STAMPED');
    expect(text).toContain('MARGINNOTE');
  });

  it('comments / highlights are no longer live annotations after flattening', async () => {
    const out = await flattenPdf(toFile(await makeAnnotatedPdf(), 'annotated.pdf'));
    const left = annotSubtypes(await loadPdf(out), 0);
    expect(left).not.toContain('Text');
    expect(left).not.toContain('Highlight');
  });

  it('hyperlinks keep working after flattening (Link annotations are not dropped)', async () => {
    const out = await flattenPdf(toFile(await makeAnnotatedPdf(), 'annotated.pdf'));
    expect(annotSubtypes(await loadPdf(out), 0)).toContain('Link');
  });

  it('flattenForms:false + flattenAnnotations:true flattens only the annotations', async () => {
    const out = await flattenPdf(toFile(await makeFormAndAnnotPdf(), 'both.pdf'), { flattenForms: false, flattenAnnotations: true });
    const doc = await loadPdf(out);
    expect(doc.getForm().getFields()).toHaveLength(1);
    const left = annotSubtypes(doc, 0);
    expect(left).toContain('Widget');
    expect(left).not.toContain('Stamp');
    expect((await pageTexts(out))[0]).toContain('STAMPED');
  });

  it('flattenForms:true + flattenAnnotations:false flattens only the form', async () => {
    const out = await flattenPdf(toFile(await makeFormAndAnnotPdf(), 'both.pdf'), { flattenForms: true, flattenAnnotations: false });
    const doc = await loadPdf(out);
    expect(doc.getForm().getFields()).toHaveLength(0);
    const left = annotSubtypes(doc, 0);
    expect(left).toContain('Stamp');
    expect(left).toContain('FreeText');
    expect((await pageTexts(out))[0]).toContain('Jane Doe');
  });
});

describe('flattenPdf - documents with nothing to flatten', () => {
  it('a plain PDF passes through with its pages and text intact', async () => {
    const out = await flattenPdf(toFile(await makePdf({ pages: 3 }), 'plain.pdf'));
    expect((await loadPdf(out)).getPageCount()).toBe(3);
    expect(await pageTexts(out)).toEqual(['Page 1', 'Page 2', 'Page 3']);
  });

  it('keeps bookmarks and document metadata', async () => {
    const src = await makeOutlinePdf([{ title: 'Ch 1', pageIndex: 0 }], { pages: 2, title: 'My Title', author: 'Me' });
    const doc = await loadPdf(await flattenPdf(toFile(src, 'o.pdf')));
    expect(doc.catalog.get(PDFName.of('Outlines'))).toBeDefined();
    expect(doc.getTitle()).toBe('My Title');
    expect(doc.getAuthor()).toBe('Me');
  });

  it('rejects zero-byte and non-PDF input', async () => {
    await expect(flattenPdf(toFile(new Uint8Array(0), 'empty.pdf'))).rejects.toBeInstanceOf(Error);
    await expect(flattenPdf(toFile('nope', 'x.pdf'))).rejects.toBeInstanceOf(Error);
  });
});
