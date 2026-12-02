import { describe, it, expect } from 'vitest';
import { PDFDocument, PDFName, PDFDict, PDFString, PDFHexString, PDFRef, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import { removeAnnotations } from '@/app/lib/pdf/removeAnnotations';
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

/** Every string stored anywhere in the file (decoded), to prove comment text is really gone. */
function allStringsInFile(doc: PDFDocument): string[] {
  const out: string[] = [];
  const visit = (obj: unknown, depth = 0) => {
    if (depth > 6 || !obj) return;
    if (obj instanceof PDFString || obj instanceof PDFHexString) out.push(obj.decodeText());
    else if (obj instanceof PDFDict) for (const [, v] of obj.entries()) visit(v, depth + 1);
    else if (typeof (obj as any).asArray === 'function') for (const v of (obj as any).asArray()) visit(v, depth + 1);
    else if ((obj as any).dict instanceof PDFDict) visit((obj as any).dict, depth + 1);
  };
  for (const [, obj] of doc.context.enumerateIndirectObjects()) visit(obj);
  return out;
}

const MARKUP = ['Text', 'Highlight', 'Underline', 'StrikeOut', 'Squiggly', 'FreeText', 'Ink', 'Stamp', 'Square', 'Circle', 'Line', 'Polygon', 'PolyLine', 'Caret', 'Popup'];

/** Page 1: one annotation of every markup type (+ popup + reply). Page 2: highlight + link. */
async function makeEveryAnnotationPdf(): Promise<Uint8Array> {
  const doc = await makePdfDoc({ pages: 2 });
  const ctx = doc.context;
  const p1 = doc.getPage(0);
  const p2 = doc.getPage(1);
  const mk = (subtype: string, extra: Record<string, unknown> = {}) =>
    ctx.register(ctx.obj({ Type: 'Annot', Subtype: subtype, Rect: [100, 100, 200, 120], Contents: PDFString.of(`SECRET-${subtype}`), ...extra }));

  const textRef = mk('Text');
  const popupRef = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Popup', Rect: [300, 300, 500, 400], Parent: textRef }));
  (ctx.lookup(textRef, PDFDict)).set(PDFName.of('Popup'), popupRef);
  const replyRef = mk('Text', { IRT: textRef, Contents: PDFString.of('SECRET-reply') });

  const refs: PDFRef[] = [
    textRef,
    popupRef,
    replyRef,
    mk('Highlight', { QuadPoints: [100, 120, 200, 120, 100, 100, 200, 100] }),
    mk('Underline', { QuadPoints: [100, 120, 200, 120, 100, 100, 200, 100] }),
    mk('StrikeOut', { QuadPoints: [100, 120, 200, 120, 100, 100, 200, 100] }),
    mk('Squiggly', { QuadPoints: [100, 120, 200, 120, 100, 100, 200, 100] }),
    mk('FreeText', { DA: PDFString.of('/Helv 12 Tf 0 g') }),
    mk('Ink', { InkList: [[100, 100, 150, 120, 200, 100]] }),
    mk('Stamp', { Name: 'Approved' }),
    mk('Square'),
    mk('Circle'),
    mk('Line', { L: [100, 100, 200, 120] }),
    mk('Polygon', { Vertices: [100, 100, 200, 100, 150, 120] }),
    mk('PolyLine', { Vertices: [100, 100, 200, 100, 150, 120] }),
    mk('Caret'),
    ctx.register(
      ctx.obj({
        Type: 'Annot',
        Subtype: 'Link',
        Rect: [50, 700, 250, 720],
        Border: [0, 0, 0],
        A: { Type: 'Action', S: 'URI', URI: PDFString.of('https://example.com/keep-me') },
      }),
    ),
  ];
  p1.node.set(PDFName.of('Annots'), ctx.obj(refs));
  p2.node.set(
    PDFName.of('Annots'),
    ctx.obj([
      mk('Highlight', { Contents: PDFString.of('SECRET-page2') }),
      ctx.register(
        ctx.obj({
          Type: 'Annot',
          Subtype: 'Link',
          Rect: [50, 700, 250, 720],
          A: { Type: 'Action', S: 'URI', URI: PDFString.of('https://example.com/page2') },
        }),
      ),
    ]),
  );
  return doc.save();
}

describe('removeAnnotations - the core promise', () => {
  it('comment and highlight annotations are removed from makeAnnotatedPdf', async () => {
    const out = await removeAnnotations(toFile(await makeAnnotatedPdf(), 'annotated.pdf'));
    const left = annotSubtypes(await loadPdf(out), 0);
    expect(left).not.toContain('Text');
    expect(left).not.toContain('Highlight');
  });

  it('every markup annotation type is removed on every page', async () => {
    const out = await removeAnnotations(toFile(await makeEveryAnnotationPdf(), 'all.pdf'));
    const doc = await loadPdf(out);
    for (let p = 0; p < doc.getPageCount(); p++) {
      const left = annotSubtypes(doc, p).filter((s) => MARKUP.includes(s) || s === '?');
      expect({ page: p + 1, left }).toEqual({ page: p + 1, left: [] });
    }
  });

  it('the comment text is really gone from the file (no orphaned annotation objects left behind)', async () => {
    const out = await removeAnnotations(toFile(await makeEveryAnnotationPdf(), 'all.pdf'));
    const strings = allStringsInFile(await loadPdf(out)).filter((s) => s.startsWith('SECRET-'));
    expect(strings).toEqual([]);
  });

  it('"Reviewer comment" from makeAnnotatedPdf cannot be recovered from the output', async () => {
    const out = await removeAnnotations(toFile(await makeAnnotatedPdf(), 'annotated.pdf'));
    expect(allStringsInFile(await loadPdf(out))).not.toContain('Reviewer comment');
    // also check the raw, uncompressed serialisation
    const raw = await (await loadPdf(out)).save({ useObjectStreams: false });
    expect(Buffer.from(raw).toString('latin1')).not.toContain('Reviewer comment');
  });

  it('output differs from a plain load+save of the input', async () => {
    const src = await makeAnnotatedPdf();
    const out = await removeAnnotations(toFile(src, 'annotated.pdf'));
    const resaved = await (await PDFDocument.load(src)).save();
    expect(Buffer.from(out).equals(Buffer.from(resaved))).toBe(false);
  });
});

describe('removeAnnotations - things that must survive', () => {
  it('page content, page count and text are untouched', async () => {
    const out = await removeAnnotations(toFile(await makeEveryAnnotationPdf(), 'all.pdf'));
    expect((await loadPdf(out)).getPageCount()).toBe(2);
    expect(await pageTexts(out)).toEqual(['Page 1', 'Page 2']);
  });

  it('hyperlinks survive (the tool promises to strip comments / highlights / notes, not links)', async () => {
    const out = await removeAnnotations(toFile(await makeEveryAnnotationPdf(), 'all.pdf'));
    const doc = await loadPdf(out);
    expect(annotSubtypes(doc, 0)).toContain('Link');
    expect(annotSubtypes(doc, 1)).toContain('Link');
    expect(allStringsInFile(doc)).toContain('https://example.com/keep-me');
  });

  it('form fields survive and stay consistent (widgets on the page <-> AcroForm fields)', async () => {
    const out = await removeAnnotations(toFile(await makeFormPdf(), 'form.pdf'));
    const doc = await loadPdf(out);
    const form = doc.getForm();
    expect(form.getFields().map((f) => f.getName()).sort()).toEqual(['applicant.agree', 'applicant.country', 'applicant.name']);
    expect(form.getTextField('applicant.name').getText()).toBe('Jane Doe');
    expect(annotSubtypes(doc, 0).filter((s) => s === 'Widget')).toHaveLength(3);
  });

  it('bookmarks and metadata survive', async () => {
    const src = await makeOutlinePdf([{ title: 'Ch 1', pageIndex: 0 }], { pages: 2, title: 'My Title' });
    const doc = await loadPdf(await removeAnnotations(toFile(src, 'o.pdf')));
    expect(doc.catalog.get(PDFName.of('Outlines'))).toBeDefined();
    expect(doc.getTitle()).toBe('My Title');
  });

  it('a PDF without annotations passes through', async () => {
    const out = await removeAnnotations(toFile(await makePdf({ pages: 3 }), 'plain.pdf'));
    expect(await pageTexts(out)).toEqual(['Page 1', 'Page 2', 'Page 3']);
  });
});

describe('removeAnnotations - odd structures', () => {
  it('handles /Annots stored as an indirect reference', async () => {
    const doc = await makePdfDoc({ pages: 1 });
    const ctx = doc.context;
    const note = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Text', Rect: [10, 10, 30, 30], Contents: PDFString.of('SECRET-indirect') }));
    const arrRef = ctx.register(ctx.obj([note]));
    doc.getPage(0).node.set(PDFName.of('Annots'), arrRef);
    const out = await removeAnnotations(toFile(await doc.save(), 'indirect.pdf'));
    const res = await loadPdf(out);
    expect(annotSubtypes(res, 0)).toEqual([]);
    expect(allStringsInFile(res)).not.toContain('SECRET-indirect');
  });

  it('rejects zero-byte and non-PDF input', async () => {
    await expect(removeAnnotations(toFile(new Uint8Array(0), 'empty.pdf'))).rejects.toBeInstanceOf(Error);
    await expect(removeAnnotations(toFile('nope', 'x.pdf'))).rejects.toBeInstanceOf(Error);
  });
});
