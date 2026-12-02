/**
 * Unit tests for app/lib/pdf/sanitizePdf.ts (tool id: remove-hidden-data, "Sanitize PDF").
 *
 * The settings card promises that ALL of these are removed:
 *   Metadata · JavaScript & Actions · Embedded Files & Attachments · Comments & Annotations ·
 *   Form Field Data · Hidden Layers · Cross-references & Links
 * and that "The PDF content (text, images, pages) will remain unchanged".
 *
 * Every assertion inspects the SAVED BYTES (all indirect objects, decoded strings and decoded
 * streams), not just the high-level pdf-lib getters.
 */
import { describe, it, expect } from 'vitest';
import {
  PDFDocument,
  PDFName,
  PDFString,
  PDFHexString,
  PDFDict,
  PDFArray,
  PDFStream,
  PDFRawStream,
  PDFRef,
  PDFObject,
  StandardFonts,
  decodePDFRawStream,
} from 'pdf-lib';
import { sanitizePdf } from '@/app/lib/pdf/sanitizePdf';
import {
  makePdf,
  makePdfDoc,
  makeDirtyPdf,
  makeFormPdf,
  makeAnnotatedPdf,
  makeOutlinePdf,
  makeImagePdf,
  toFile,
  loadPdf,
  pageTexts,
} from '../helpers/fixtures';

// ---------------------------------------------------------------------------------------------
// Byte-level inspection helpers
// ---------------------------------------------------------------------------------------------

interface Inventory {
  /** every dictionary key used anywhere in the file, e.g. "JS", "AA", "Annots" */
  keys: Set<string>;
  /** every name value used anywhere, e.g. "Widget", "JavaScript", "FileAttachment" */
  names: Set<string>;
  /** every decoded string + every decoded stream body, concatenated */
  text: string;
}

function streamBytes(stream: PDFStream): Uint8Array {
  try {
    return stream instanceof PDFRawStream ? decodePDFRawStream(stream).decode() : (stream as any).getContents();
  } catch {
    return (stream as any).contents ?? new Uint8Array();
  }
}

async function inventory(bytes: Uint8Array): Promise<Inventory> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const keys = new Set<string>();
  const names = new Set<string>();
  const chunks: string[] = [];
  const seen = new Set<PDFObject>();

  const walk = (obj: PDFObject | undefined): void => {
    if (!obj || seen.has(obj)) return;
    seen.add(obj);
    if (obj instanceof PDFRef) return; // indirect objects are enumerated below
    if (obj instanceof PDFName) { names.add(obj.decodeText()); return; }
    if (obj instanceof PDFString || obj instanceof PDFHexString) { chunks.push(obj.decodeText()); return; }
    if (obj instanceof PDFArray) { obj.asArray().forEach(walk); return; }
    if (obj instanceof PDFStream) {
      walk(obj.dict);
      const body = streamBytes(obj);
      chunks.push(Buffer.from(body).toString('latin1'));
      return;
    }
    if (obj instanceof PDFDict) {
      for (const [k, v] of obj.entries()) { keys.add(k.decodeText()); walk(v); }
    }
  };

  for (const [, obj] of doc.context.enumerateIndirectObjects()) walk(obj);
  walk(doc.context.trailerInfo.Info as any);
  // also look at the raw file, in case something sits outside the object graph
  chunks.push(Buffer.from(bytes).toString('latin1'));
  return { keys, names, text: chunks.join('\n') };
}

/** ASCII needle, or its hex / UTF-16BE-hex spelling inside content streams and hex strings. */
function mentions(inv: Inventory, needle: string): boolean {
  const hex = Buffer.from(needle, 'latin1').toString('hex');
  const utf16 = Buffer.from(needle, 'utf16le').swap16().toString('hex');
  const t = inv.text;
  const lower = t.toLowerCase();
  return t.includes(needle) || lower.includes(hex) || lower.includes(utf16);
}

// ---------------------------------------------------------------------------------------------
// Fixture: a PDF that carries one specimen of everything the tool claims to remove
// ---------------------------------------------------------------------------------------------
async function makeVeryDirtyPdf(): Promise<Uint8Array> {
  const doc = await makePdfDoc({
    pages: 2,
    title: 'Secret Title',
    author: 'Secret Author',
    subject: 'Secret Subject',
    keywords: ['secretkeyword'],
    creator: 'Secret Creator',
    producer: 'Secret Producer',
    lines: ['Visible body line'],
  });
  const ctx = doc.context;
  const page = doc.getPage(0);

  // --- document level: JavaScript name tree, OpenAction, catalog AA, attachment, XMP ---
  doc.addJavaScript('startup', 'app.alert("DOCJS-SECRET");');
  await doc.attach(new TextEncoder().encode('ATTACHMENT-SECRET'), 'hidden.txt', { mimeType: 'text/plain' });
  doc.catalog.set(PDFName.of('OpenAction'), ctx.obj({ Type: 'Action', S: 'JavaScript', JS: PDFString.of('app.alert("OPENACTION-SECRET")') }));
  doc.catalog.set(PDFName.of('AA'), ctx.obj({ WC: { Type: 'Action', S: 'JavaScript', JS: PDFString.of('app.alert("CATALOGAA-SECRET")') } }));
  const xmp = '<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><dc:creator>XMP-SECRET-AUTHOR</dc:creator></x:xmpmeta><?xpacket end="w"?>';
  doc.catalog.set(PDFName.of('Metadata'), ctx.register(ctx.stream(xmp, { Type: 'Metadata', Subtype: 'XML' })));

  // --- page level: /AA, page /Metadata, /PieceInfo ---
  page.node.set(PDFName.of('AA'), ctx.obj({ O: { Type: 'Action', S: 'JavaScript', JS: PDFString.of('app.alert("PAGEAA-SECRET")') } }));
  page.node.set(PDFName.of('Metadata'), ctx.register(ctx.stream('<x:xmpmeta>PAGEXMP-SECRET</x:xmpmeta>', { Type: 'Metadata', Subtype: 'XML' })));
  page.node.set(PDFName.of('PieceInfo'), ctx.obj({ AcmeEditor: { LastModified: PDFString.of('D:20200101000000Z'), Private: PDFString.of('PIECEINFO-SECRET') } }));

  // --- annotations: comment, highlight, URI link, JavaScript link, file attachment ---
  const note = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Text', Rect: [300, 700, 320, 720], Contents: PDFString.of('COMMENT-SECRET'), T: PDFString.of('Reviewer Bob') }));
  const highlight = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Highlight', Rect: [50, 650, 250, 670], QuadPoints: [50, 670, 250, 670, 50, 650, 250, 650], C: [1, 1, 0] }));
  const uriLink = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [50, 700, 250, 720], Border: [0, 0, 0], A: { Type: 'Action', S: 'URI', URI: PDFString.of('https://tracker.example/LINK-SECRET') } }));
  const jsLink = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [50, 600, 250, 620], Border: [0, 0, 0], A: { Type: 'Action', S: 'JavaScript', JS: PDFString.of('app.launchURL("https://evil.example/ANNOTJS-SECRET")') } }));
  const embedded = ctx.register(ctx.stream('ANNOT-ATTACHMENT-SECRET', { Type: 'EmbeddedFile' }));
  const fileAnnot = ctx.register(ctx.obj({
    Type: 'Annot', Subtype: 'FileAttachment', Rect: [400, 700, 420, 720],
    FS: { Type: 'Filespec', F: PDFString.of('payroll.xlsx'), EF: { F: embedded } },
  }));
  page.node.set(PDFName.of('Annots'), ctx.obj([note, highlight, uriLink, jsLink, fileAnnot]));

  // --- form field with a value (added after the manual /Annots so pdf-lib appends the widget) ---
  const form = doc.getForm();
  const field = form.createTextField('applicant.name');
  field.setText('FORMVALUE-SECRET');
  field.addToPage(page, { x: 50, y: 540, width: 200, height: 24 });

  // --- hidden optional-content layer (OFF by default) with its own text ---
  const font = doc.embedStandardFont(StandardFonts.Helvetica);
  const ocg = ctx.register(ctx.obj({ Type: 'OCG', Name: PDFString.of('Hidden draft layer') }));
  doc.catalog.set(PDFName.of('OCProperties'), ctx.obj({ OCGs: [ocg], D: { OFF: [ocg], Order: [ocg] } }));
  const resources = page.node.Resources()!;
  resources.set(PDFName.of('Properties'), ctx.obj({ MC0: ocg }));
  const fontKey = page.node.newFontDictionary('FHidden', font.ref);
  const hidden = `/OC /MC0 BDC\nBT\n${fontKey.toString()} 12 Tf\n1 0 0 1 50 300 Tm\n(HIDDENLAYER-SECRET) Tj\nET\nEMC\n`;
  page.node.addContentStream(ctx.register(ctx.stream(hidden)));

  return doc.save();
}

const sanitize = async (bytes: Uint8Array) => sanitizePdf(toFile(bytes, 'dirty.pdf'));

// ---------------------------------------------------------------------------------------------

describe('sanitizePdf - fixture sanity', () => {
  it('the dirty fixture really contains every specimen', async () => {
    const inv = await inventory(await makeVeryDirtyPdf());
    for (const s of ['Secret Author', 'DOCJS-SECRET', 'ATTACHMENT-SECRET', 'OPENACTION-SECRET', 'CATALOGAA-SECRET', 'XMP-SECRET-AUTHOR',
      'PAGEAA-SECRET', 'PAGEXMP-SECRET', 'PIECEINFO-SECRET', 'COMMENT-SECRET', 'LINK-SECRET', 'ANNOTJS-SECRET', 'ANNOT-ATTACHMENT-SECRET',
      'FORMVALUE-SECRET', 'HIDDENLAYER-SECRET']) {
      expect(mentions(inv, s), s).toBe(true);
    }
  });
});

describe('sanitizePdf - what it gets right', () => {
  it('keeps pages, sizes, rotation and visible text', async () => {
    const input = await makePdf({ pages: 3, sizes: [[595.28, 841.89], [612, 792], [300, 400]], rotations: [0, 90, 180], lines: ['Body text'] });
    const out = await sanitize(input);
    const doc = await loadPdf(out);
    expect(doc.getPageCount()).toBe(3);
    expect(doc.getPages().map((p) => p.getSize())).toEqual([
      { width: 595.28, height: 841.89 }, { width: 612, height: 792 }, { width: 300, height: 400 },
    ]);
    expect(doc.getPages().map((p) => p.getRotation().angle)).toEqual([0, 90, 180]);
    expect(await pageTexts(out)).toEqual(['Page 1 Body text', 'Page 2 Body text', 'Page 3 Body text']);
  });

  it('keeps embedded images', async () => {
    const out = await sanitize(await makeImagePdf(1));
    const doc = await loadPdf(out);
    const xobj = doc.getPage(0).node.Resources()!.lookup(PDFName.of('XObject'), PDFDict);
    expect(xobj.keys().length).toBe(2);
  });

  it('removes Info-dictionary metadata (title, author, subject, keywords, creator, producer)', async () => {
    const out = await sanitize(await makeDirtyPdf());
    const inv = await inventory(out);
    for (const s of ['Secret Title', 'Secret Author', 'Secret Subject', 'secret', 'Secret Creator', 'Secret Producer']) {
      expect(mentions(inv, s), s).toBe(false);
    }
    const doc = await PDFDocument.load(out, { updateMetadata: false });
    expect(doc.getTitle() ?? '').toBe('');
    expect(doc.getAuthor() ?? '').toBe('');
  });

  it('does not leak the original creation / modification dates', async () => {
    const src = await makePdfDoc({ pages: 1 });
    src.setCreationDate(new Date('2001-02-03T04:05:06Z'));
    src.setModificationDate(new Date('2002-03-04T05:06:07Z'));
    const out = await sanitize(await src.save());
    const inv = await inventory(out);
    expect(inv.text).not.toContain('D:20010203');
    expect(inv.text).not.toContain('D:20020304');
  });

  it('removes catalog-level XMP, document JavaScript, OpenAction, catalog /AA and the EmbeddedFiles name tree', async () => {
    const out = await sanitize(await makeVeryDirtyPdf());
    const inv = await inventory(out);
    for (const s of ['XMP-SECRET-AUTHOR', 'DOCJS-SECRET', 'OPENACTION-SECRET', 'CATALOGAA-SECRET']) {
      expect(mentions(inv, s), s).toBe(false);
    }
    expect(mentions(inv, 'ATTACHMENT-SECRET') && !mentions(inv, 'ANNOT-ATTACHMENT-SECRET')).toBe(false);
    expect(inv.keys.has('OpenAction')).toBe(false);
    expect(inv.keys.has('EmbeddedFiles')).toBe(false);
    expect(inv.keys.has('Names')).toBe(false);
  });

  it('rejects zero-byte / non-PDF input with an error', async () => {
    await expect(sanitizePdf(toFile(new Uint8Array(0), 'empty.pdf'))).rejects.toThrow();
    await expect(sanitizePdf(toFile('plain text', 'note.pdf'))).rejects.toThrow();
  });
});

describe('sanitizePdf - promised removals that do NOT happen (copyPages drags them along)', () => {
  it('BUG sanitize-annotations-kept: "Comments & Annotations" - review comments and highlights must be gone', async () => {
    const out = await sanitize(await makeAnnotatedPdf());
    const inv = await inventory(out);
    expect(mentions(inv, 'Reviewer comment')).toBe(false);
    expect(inv.names.has('Highlight')).toBe(false);
    expect(inv.names.has('Text')).toBe(false);
  });

  it('BUG sanitize-annotations-kept: comment text + reviewer name survive in the very dirty PDF', async () => {
    const inv = await inventory(await sanitize(await makeVeryDirtyPdf()));
    expect(mentions(inv, 'COMMENT-SECRET')).toBe(false);
    expect(mentions(inv, 'Reviewer Bob')).toBe(false);
  });

  it('BUG sanitize-links-kept: "Cross-references & Links" - URI link annotations must be gone', async () => {
    const out = await sanitize(await makeAnnotatedPdf());
    const inv = await inventory(out);
    expect(mentions(inv, 'https://example.com')).toBe(false);
    expect(inv.names.has('Link')).toBe(false);
    expect(inv.keys.has('URI')).toBe(false);
  });

  it('BUG sanitize-js-actions-kept: "JavaScript & Actions" - annotation-level JavaScript actions must be gone', async () => {
    const inv = await inventory(await sanitize(await makeVeryDirtyPdf()));
    expect(mentions(inv, 'ANNOTJS-SECRET')).toBe(false);
  });

  it('BUG sanitize-js-actions-kept: "JavaScript & Actions" - page /AA (open/close) JavaScript must be gone', async () => {
    const inv = await inventory(await sanitize(await makeVeryDirtyPdf()));
    expect(mentions(inv, 'PAGEAA-SECRET')).toBe(false);
    expect(inv.keys.has('AA')).toBe(false);
    expect(inv.keys.has('JS')).toBe(false);
    expect(inv.names.has('JavaScript')).toBe(false);
  });

  it('BUG sanitize-attachment-annot-kept: "Embedded Files & Attachments" - FileAttachment annotations keep their embedded file', async () => {
    const inv = await inventory(await sanitize(await makeVeryDirtyPdf()));
    expect(mentions(inv, 'ANNOT-ATTACHMENT-SECRET')).toBe(false);
    expect(mentions(inv, 'payroll.xlsx')).toBe(false);
    expect(inv.names.has('FileAttachment')).toBe(false);
    expect(inv.keys.has('EF')).toBe(false);
  });

  it('BUG sanitize-form-data-kept: "Form Field Data" - field names and values must be gone (or flattened)', async () => {
    const out = await sanitize(await makeFormPdf());
    const inv = await inventory(out);
    expect(mentions(inv, 'applicant')).toBe(false); // /T partial field name
    // NOTE (verifier): we deliberately do NOT assert that the literal value 'Jane Doe' is absent from the
    // file. The UI promises "The PDF content (text, images, pages) will remain unchanged", so the accepted
    // fix is to FLATTEN the form: the filled-in value stays as static page content (it is what the user
    // sees), while the field structure (/T names, /V values, /FT, widgets) must be gone. With
    // form.flatten() the value legitimately survives as a hex string inside the flattened appearance
    // XObject, so a "value must not be mentioned anywhere" assertion could never pass with that fix.
    const noFieldDictHoldsValue = await (async () => {
      const doc = await PDFDocument.load(out, { updateMetadata: false });
      for (const [, obj] of doc.context.enumerateIndirectObjects()) {
        if (obj instanceof PDFDict && (obj.has(PDFName.of('V')) || obj.has(PDFName.of('DV')))) return false;
      }
      return true;
    })();
    expect(noFieldDictHoldsValue).toBe(true);
    expect(inv.names.has('Widget')).toBe(false);
    expect(inv.keys.has('FT')).toBe(false);
    expect(inv.keys.has('V')).toBe(false);
  });

  it('BUG sanitize-form-data-kept: output is a half-broken form (widgets without an /AcroForm) instead of a flattened page', async () => {
    const out = await sanitize(await makeFormPdf());
    const doc = await loadPdf(out);
    const hasAcroForm = doc.catalog.has(PDFName.of('AcroForm'));
    const widgets = (doc.getPage(0).node.Annots()?.asArray() ?? [])
      .map((a) => doc.context.lookup(a) as PDFDict)
      .filter((d) => d.get(PDFName.of('Subtype')) === PDFName.of('Widget'));
    // either a working form (AcroForm + widgets) or a flat page (neither); never orphan widgets
    expect({ hasAcroForm, widgets: widgets.length }).toEqual({ hasAcroForm: false, widgets: 0 });
  });

  it('BUG sanitize-hidden-layer-kept: "Hidden Layers" - content of an OFF layer must be removed from the content streams', async () => {
    const out = await sanitize(await makeVeryDirtyPdf());
    const inv = await inventory(out);
    expect(mentions(inv, 'HIDDENLAYER-SECRET')).toBe(false);
  });

  it('BUG sanitize-hidden-layer-revealed: dropping /OCProperties while keeping the /OC-marked content makes the hidden layer VISIBLE', async () => {
    const out = await sanitize(await makeVeryDirtyPdf());
    const doc = await loadPdf(out);
    const inv = await inventory(out);
    const layerContentStillThere = mentions(inv, 'HIDDENLAYER-SECRET');
    const hasOcProperties = doc.catalog.has(PDFName.of('OCProperties'));
    // If the marked content is kept, the OFF state must be kept too; otherwise viewers show it.
    expect(layerContentStillThere && !hasOcProperties).toBe(false);
  });

  it('BUG sanitize-page-private-data-kept: page-level /Metadata and /PieceInfo (application private data) must be gone', async () => {
    const inv = await inventory(await sanitize(await makeVeryDirtyPdf()));
    expect(mentions(inv, 'PAGEXMP-SECRET')).toBe(false);
    expect(mentions(inv, 'PIECEINFO-SECRET')).toBe(false);
    expect(inv.keys.has('PieceInfo')).toBe(false);
  });
});

describe('sanitizePdf - private data attached to images', () => {
  it('BUG sanitize-page-private-data-kept: XMP /Metadata hanging off an image XObject (camera / author / edit history) must be gone', async () => {
    const doc = await PDFDocument.load(await makeImagePdf(1), { updateMetadata: false });
    const ctx = doc.context;
    const xobjects = doc.getPage(0).node.Resources()!.lookup(PDFName.of('XObject'), PDFDict);
    const firstImage = xobjects.lookup(xobjects.keys()[0], PDFStream);
    firstImage.dict.set(
      PDFName.of('Metadata'),
      ctx.register(ctx.stream('<x:xmpmeta><exif:GPSLatitude>IMAGEXMP-SECRET</exif:GPSLatitude></x:xmpmeta>', { Type: 'Metadata', Subtype: 'XML' })),
    );
    const input = await doc.save();
    expect(mentions(await inventory(input), 'IMAGEXMP-SECRET')).toBe(true);
    const inv = await inventory(await sanitize(input));
    expect(mentions(inv, 'IMAGEXMP-SECRET')).toBe(false);
  });
});

describe('sanitizePdf - guard for the form-flatten fix (added by the verifier)', () => {
  it('a filled field with a non-WinAnsi (Cyrillic) value and no appearance stream must not make the sanitizer fail', async () => {
    // pdf-lib form.flatten() throws here: with the default options it regenerates the missing appearance with
    // Helvetica -> 'WinAnsi cannot encode "\u041f"'; with { updateFieldAppearances: false } -> 'Unexpected N type'.
    // A fix that calls flatten() without try/catch + fallback turns a working file into an error card for every
    // Ukrainian/Cyrillic form. Passes today (nothing is flattened); must keep passing after the fix.
    const src = await PDFDocument.create();
    const page = src.addPage([595.28, 841.89]);
    src.getForm().createTextField('name').addToPage(page, { x: 50, y: 540, width: 200, height: 24 });
    const doc = await PDFDocument.load(await src.save());
    const field = doc.getForm().getTextField('name');
    field.acroField.dict.set(PDFName.of('V'), PDFHexString.fromText('\u041f\u0440\u0438\u0432\u0456\u0442'));
    field.acroField.getWidgets().forEach((w) => w.dict.delete(PDFName.of('AP')));
    const input = await doc.save({ updateFieldAppearances: false });

    const out = await sanitize(input);
    expect((await loadPdf(out)).getPageCount()).toBe(1);
  });
});

describe('sanitizePdf - metadata inside embedded JPEGs (added by the verifier)', () => {
  it('BUG sanitize-jpeg-exif-kept: EXIF (camera owner, GPS position) inside a DCT image stream must be stripped', async () => {
    // pdf-lib (and this site's own images-to-pdf tool) embeds JPEG files byte-for-byte, so the EXIF APP1 segment of a
    // phone photo - artist/owner name, GPS coordinates, capture time - travels inside the image XObject. The tool
    // promises to remove "Metadata" and "all hidden data ... for safe sharing"; copyPages copies the stream verbatim.
    const sharp = (await import('sharp')).default;
    const jpeg = await sharp({ create: { width: 64, height: 64, channels: 3, background: { r: 200, g: 30, b: 30 } } })
      .jpeg()
      .withExif({ IFD0: { Artist: 'EXIF-SECRET-ARTIST' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '50/1 27/1 0/1' } })
      .toBuffer();
    const doc = await PDFDocument.create();
    const img = await doc.embedJpg(jpeg);
    doc.addPage([300, 300]).drawImage(img, { x: 10, y: 10, width: 100, height: 100 });
    const input = await doc.save();
    expect(Buffer.from(input).toString('latin1')).toContain('EXIF-SECRET-ARTIST'); // fixture sanity

    const out = await sanitize(input);
    const outDoc = await loadPdf(out);
    const xobj = outDoc.getPage(0).node.Resources()!.lookup(PDFName.of('XObject'), PDFDict);
    expect(xobj.keys().length).toBe(1); // the picture itself must stay
    const raw = Buffer.from(out).toString('latin1');
    expect(raw.includes('EXIF-SECRET-ARTIST'), 'EXIF Artist tag still inside the image stream').toBe(false);
    expect(raw.includes('Exif\0\0'), 'an EXIF APP1 segment is still inside the image stream').toBe(false);
  });
});

describe('sanitizePdf - content that should survive', () => {
  it('BUG sanitize-drops-bookmarks: the outline (bookmarks) is visible navigation content, not hidden data, and must be kept', async () => {
    const input = await makeOutlinePdf([{ title: 'Chapter 1', pageIndex: 0 }, { title: 'Chapter 2', pageIndex: 1 }], { pages: 2 });
    const out = await sanitize(input);
    const doc = await loadPdf(out);
    expect(doc.catalog.has(PDFName.of('Outlines'))).toBe(true);
  });
});
