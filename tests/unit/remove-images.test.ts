import { describe, it, expect } from 'vitest';
import { PDFDocument, PDFName, PDFDict, PDFRawStream, PDFRef } from 'pdf-lib';
import { removeImages } from '@/app/lib/pdf/removeImages';
import {
  makePdf,
  makeImagePdf,
  makeFormPdf,
  makeOutlinePdf,
  makeAnnotatedPdf,
  toFile,
  loadPdf,
  pageTexts,
} from '../helpers/fixtures';
import {
  ENC_OWNER_ONLY_B64,
  b64ToBytes,
  makePhotoPdf,
  makeFormXObjectPdf,
  makeSharedResourcesPdf,
  makeInlineImagePdf,
  makeBiEiTextPdf,
  makeImageStampAnnotationPdf,
  makeSMaskJpegPdf,
  makeIndirectContentsArrayPdf,
  imageStreamsInFile,
  pageImages,
  pageContents,
  danglingDoOperators,
  pageFormXObjects,
} from './enhance-a.fixtures';

describe('removeImages - basic promise: images gone, text kept', () => {
  it('drops image XObjects from page resources and their Do operators, keeps text', async () => {
    const input = await makeImagePdf(2, [600, 400]);
    expect((await pageImages(input)).map((p) => p.length)).toEqual([2, 2]);

    const out = await removeImages(toFile(input, 'a.pdf'));
    expect((await pageImages(out)).map((p) => p.length)).toEqual([0, 0]);
    expect(await danglingDoOperators(out)).toEqual([[], []]);
    expect((await pageContents(out)).join('\n')).not.toMatch(/\bDo\b/);
    expect(await pageTexts(out)).toEqual(['Page 1', 'Page 2']);
    expect((await loadPdf(out)).getPageCount()).toBe(2);
  });

  it('leaves a PDF without images untouched (text, forms, bookmarks, annotations)', async () => {
    const plain = await removeImages(toFile(await makePdf({ pages: 3, lines: ['hello world'] }), 'p.pdf'));
    expect(await pageTexts(plain)).toEqual(['Page 1 hello world', 'Page 2 hello world', 'Page 3 hello world']);

    const form = await loadPdf(await removeImages(toFile(await makeFormPdf(), 'f.pdf')));
    expect(form.getForm().getTextField('applicant.name').getText()).toBe('Jane Doe');

    const outline = await loadPdf(await removeImages(toFile(await makeOutlinePdf([{ title: 'One', pageIndex: 0 }]), 'o.pdf')));
    expect(outline.catalog.has(PDFName.of('Outlines'))).toBe(true);

    const annotated = await loadPdf(await removeImages(toFile(await makeAnnotatedPdf(), 'n.pdf')));
    expect(annotated.getPage(0).node.Annots()?.size()).toBe(3);
  });

  it('removes a real inline image (BI … ID … EI) and keeps the text around it', async () => {
    const input = await makeInlineImagePdf(false);
    expect((await pageContents(input))[0]).toMatch(/\bBI\b/);
    const out = await removeImages(toFile(input, 'a.pdf'));
    const content = (await pageContents(out))[0];
    expect(content).not.toMatch(/\bBI\b|\bID\b|\bEI\b/);
    expect(await pageTexts(out)).toEqual(['Before inline After inline']);
  });
});

describe('removeImages - image data must really leave the file', () => {
  it('removed image streams physically leave the file (output shrinks below 10% of the input)', async () => {
    const input = await makePhotoPdf({ pages: 2, px: [1200, 900] });
    const out = await removeImages(toFile(input, 'photos.pdf'));

    const leftovers = await imageStreamsInFile(out);
    expect(leftovers.map((i) => `${i.width}x${i.height} ${i.filter} ${i.bytes} B`), 'image streams still stored in the output').toEqual([]);
    // Two ~1 MP JPEGs were "removed": the text-only result must be tiny compared to the input.
    expect(out.length, `input ${input.length} B -> output ${out.length} B`).toBeLessThan(input.length * 0.1);
  });

  it('soft-mask (SMask) streams of removed images are dropped too', async () => {
    const input = await makeSMaskJpegPdf([400, 300]);
    expect(await imageStreamsInFile(input)).toHaveLength(2); // image + its SMask
    const out = await removeImages(toFile(input, 'smask.pdf'));
    expect(await imageStreamsInFile(out)).toHaveLength(0);
    expect(await pageTexts(out)).toEqual(['Soft mask page']);
  });
});

describe('removeImages - Form XObjects (non-image) must survive', () => {
  it('Form XObjects keep their dictionary (/Subtype /Form, /BBox, /Resources) and their content', async () => {
    const input = await makeFormXObjectPdf(false); // NO images in this file at all
    expect(await pageTexts(input)).toEqual(['DIRECT PAGE TEXT FORM XOBJECT TEXT']);
    const before = (await pageFormXObjects(input))[0];
    expect(before).toHaveLength(1);
    expect(before[0]).toMatchObject({ subtype: '/Form', hasBBox: true, hasResources: true });

    const out = await removeImages(toFile(input, 'form.pdf'));
    const after = (await pageFormXObjects(out))[0];
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ subtype: '/Form', hasBBox: true, hasResources: true });
    expect(await pageTexts(out)).toEqual(['DIRECT PAGE TEXT FORM XOBJECT TEXT']);
  });

  it('image nested inside a Form XObject is removed while the form\'s own text stays', async () => {
    const input = await makeFormXObjectPdf(true);
    expect((await pageImages(input))[0]).toHaveLength(1);

    const out = await removeImages(toFile(input, 'form-img.pdf'));
    expect((await pageImages(out))[0]).toHaveLength(0);
    expect(await pageTexts(out)).toEqual(['DIRECT PAGE TEXT FORM XOBJECT TEXT']);
  });
});

describe('removeImages - shared resource dictionaries (FPDF / TCPDF / many server-side generators)', () => {
  for (const inherited of [false, true]) {
    it(`${inherited ? 'Resources inherited from /Pages' : 'one /Resources object shared by all pages'}: no page keeps "Do" operators pointing at deleted XObjects`, async () => {
      const input = await makeSharedResourcesPdf(inherited);
      expect(await danglingDoOperators(input)).toEqual([[], []]);

      const out = await removeImages(toFile(input, 'shared.pdf'));
      expect((await pageImages(out)).map((p) => p.length)).toEqual([0, 0]);
      // A "/Image-123 Do" whose XObject no longer exists is a broken page: Acrobat shows
      // "An error exists on this page", pdf.js logs a FormatError for it.
      expect(await danglingDoOperators(out)).toEqual([[], []]);
      expect(await pageTexts(out)).toEqual(['Shared resources page 1', 'Shared resources page 2']);
    });
  }
});

describe('removeImages - /Contents given as an indirect reference to an array', () => {
  it('indirect /Contents array: Do operators for the deleted images are stripped', async () => {
    const input = await makeIndirectContentsArrayPdf();
    expect(await pageTexts(input)).toEqual(['Indirect contents page']);
    expect(await danglingDoOperators(input)).toEqual([[]]);

    const out = await removeImages(toFile(input, 'indirect.pdf'));
    expect((await pageImages(out)).map((p) => p.length)).toEqual([0]);
    expect(await danglingDoOperators(out)).toEqual([[]]);
    expect(await pageTexts(out)).toEqual(['Indirect contents page']);
  });
});

describe('removeImages - content-stream text surgery is too naive', () => {
  it('inline image whose binary data contains " EI " is removed cleanly (no binary garbage left)', async () => {
    const input = await makeInlineImagePdf(true);
    const out = await removeImages(toFile(input, 'a.pdf'));
    const content = (await pageContents(out))[0];
    // After a correct removal only printable operators remain.
    expect(content).toMatch(/^[\x09\x0a\x0d\x20-\x7e]*$/);
    expect(content).not.toMatch(/\bEI\b/);
    expect(await pageTexts(out)).toEqual(['Before inline After inline']);
  });

  it('ordinary text containing the words "BI" … "EI" is left untouched', async () => {
    const input = await makeBiEiTextPdf();
    expect(await pageTexts(input)).toEqual(['Power BI report KEEP THIS LINE Dept EI budget']);
    const out = await removeImages(toFile(input, 'a.pdf'));
    expect(await pageTexts(out)).toEqual(['Power BI report KEEP THIS LINE Dept EI budget']);
  });
});

/* ---- added by the verifier ------------------------------------------------------------ */

function latin1Bytes(str: string): Uint8Array {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 0xff;
  return out;
}

describe('removeImages - verifier additions', () => {
  it('kerned text fragments "(BI)" … "(EI)" inside TJ arrays are left untouched', async () => {
    // "MOBILE PLAN" / "RECEIVED" written the way Word/InDesign kern text: [(MO) 20 (BI) 10 (LE PLAN)] TJ
    const doc = await PDFDocument.create();
    const font = await doc.embedFont('Helvetica');
    const page = doc.addPage([400, 300]);
    const key = page.node.newFontDictionary('F1', font.ref).toString();
    const content = latin1Bytes(
      `BT ${key} 14 Tf 20 250 Td [(MO) 20 (BI) 10 (LE PLAN)] TJ 0 -24 Td (SECOND LINE KEEP) Tj 0 -24 Td [(REC) 5 (EI) 5 (VED)] TJ ET\n`,
    );
    const ref = doc.context.register(doc.context.stream(content));
    page.node.set(PDFName.of('Contents'), doc.context.obj([ref]));
    const input = await doc.save();
    expect(await pageTexts(input)).toEqual(['MOBILE PLAN SECOND LINE KEEP RECEIVED']);

    const out = await removeImages(toFile(input, 'kerned.pdf'));
    expect(await pageTexts(out)).toEqual(['MOBILE PLAN SECOND LINE KEEP RECEIVED']);
  });

  it('GUARD for the Form-XObject fix: a form WITHOUT its own /Resources (inherits the page\'s) must not be given an empty /Resources dict', async () => {
    // removeImages.ts lines 110-113 add `/Resources << >>` to such forms. Today that is masked because the whole
    // form dictionary is thrown away; once the dictionary is preserved the empty dict would be written out.
    // Verified: poppler and pdf.js tolerate it (they fall back to the parent resources), but per the spec a form
    // with its own /Resources must find its fonts THERE, so strict viewers may drop the text. The tool has no
    // reason to add the entry at all - forms without image XObjects should simply be left untouched.
    const doc = await PDFDocument.create();
    const font = await doc.embedFont('Helvetica');
    const page = doc.addPage([400, 300]);
    const key = page.node.newFontDictionary('F1', font.ref).toString();
    const form = doc.context.stream(`BT ${key} 16 Tf 20 200 Td (FORM TEXT VIA PAGE RESOURCES) Tj ET`, {
      Type: 'XObject',
      Subtype: 'Form',
      BBox: [0, 0, 400, 300],
    });
    const formRef = doc.context.register(form);
    page.node.newXObject('Fm0', formRef);
    const xoName = [...page.node.Resources()!.lookup(PDFName.of('XObject'), PDFDict).keys()][0].toString();
    const content = doc.context.stream(`BT ${key} 16 Tf 20 250 Td (PAGE TEXT) Tj ET\nq ${xoName} Do Q\n`);
    page.node.set(PDFName.of('Contents'), doc.context.obj([doc.context.register(content)]));
    const input = await doc.save();
    expect(await pageTexts(input)).toEqual(['PAGE TEXT FORM TEXT VIA PAGE RESOURCES']);

    const out = await removeImages(toFile(input, 'inherit.pdf'));
    expect(await pageTexts(out)).toEqual(['PAGE TEXT FORM TEXT VIA PAGE RESOURCES']);
    const outDoc = await PDFDocument.load(out);
    const xo = outDoc.getPage(0).node.Resources()!.lookup(PDFName.of('XObject'), PDFDict);
    const f = xo.lookup(xo.keys()[0]) as PDFRawStream;
    const res = f.dict.lookupMaybe(PDFName.of('Resources'), PDFDict);
    expect(res === undefined || res.keys().length > 0, 'form must not carry an EMPTY /Resources dict').toBe(true);
  });
});

describe('removeImages - images outside page content', () => {
  it('an image painted by an annotation appearance stream (image stamp / pasted signature) is removed', async () => {
    const input = await makeImageStampAnnotationPdf();
    const out = await removeImages(toFile(input, 'stamp.pdf'));
    const doc = await PDFDocument.load(out);
    const annots = doc.getPage(0).node.Annots();
    // Either the AP stream no longer references an image, or the annotation is gone altogether.
    let apImages = 0;
    for (let i = 0; i < (annots?.size() ?? 0); i++) {
      const annot = annots!.lookup(i, PDFDict);
      const ap = annot.lookupMaybe(PDFName.of('AP'), PDFDict);
      const n = ap?.get(PDFName.of('N'));
      const stream = n instanceof PDFRef ? doc.context.lookup(n) : n;
      if (!(stream instanceof PDFRawStream)) continue;
      const xo = stream.dict.lookupMaybe(PDFName.of('Resources'), PDFDict)?.lookupMaybe(PDFName.of('XObject'), PDFDict);
      for (const [, v] of xo?.entries() ?? []) {
        const o = v instanceof PDFRef ? doc.context.lookup(v) : v;
        if (o instanceof PDFRawStream && o.dict.lookup(PDFName.of('Subtype')) === PDFName.of('Image')) apImages++;
      }
    }
    expect(apImages).toBe(0);
    expect(await pageTexts(out)).toEqual(['Stamped page']);
  });
});

describe('removeImages - bad input', () => {
  it('rejects zero-byte and non-PDF input', async () => {
    await expect(removeImages(toFile(new Uint8Array(0), 'empty.pdf'))).rejects.toThrow();
    await expect(removeImages(toFile('plain text', 'note.pdf'))).rejects.toThrow();
  });

  it('encrypted PDF error is a friendly password-protected message, not pdf-lib developer text', async () => {
    let message = '';
    try {
      await removeImages(toFile(b64ToBytes(ENC_OWNER_ONLY_B64), 'restricted.pdf'));
    } catch (e) {
      message = e instanceof Error ? e.message : String(e);
    }
    expect(message).not.toBe('');
    expect(message).not.toMatch(/PDFDocument\.load|ignoreEncryption/);
    expect(message).toMatch(/password|protected|encrypted/i);
  });
});
