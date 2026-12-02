/**
 * Shared PDF fixtures for the tool tests. Everything is generated in-memory with pdf-lib
 * so the repo carries no binary test files.
 */
import {
  PDFDocument,
  PDFName,
  PDFString,
  PDFHexString,
  PDFArray,
  PDFDict,
  PDFNumber,
  PDFRef,
  StandardFonts,
  rgb,
  degrees,
} from 'pdf-lib';
import sharp from 'sharp';

export const A4: [number, number] = [595.28, 841.89];
export const LETTER: [number, number] = [612, 792];

export interface MakePdfOptions {
  pages?: number;
  /** One size for every page, or one entry per page. */
  size?: [number, number];
  sizes?: Array<[number, number]>;
  /** Text drawn on each page (default: `Page N`). */
  label?: (pageNumber: number) => string;
  /** Extra body lines drawn under the label on every page. */
  lines?: string[];
  /** /Rotate value per page (multiples of 90). */
  rotations?: number[];
  title?: string;
  author?: string;
  subject?: string;
  keywords?: string[];
  creator?: string;
  producer?: string;
}

export async function makePdfDoc(opts: MakePdfOptions = {}): Promise<PDFDocument> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const count = opts.pages ?? 3;
  for (let i = 0; i < count; i++) {
    const size = opts.sizes?.[i] ?? opts.size ?? A4;
    const page = doc.addPage(size);
    const text = opts.label ? opts.label(i + 1) : `Page ${i + 1}`;
    page.drawText(text, { x: 50, y: size[1] - 80, size: 24, font, color: rgb(0, 0, 0) });
    (opts.lines ?? []).forEach((line, idx) => {
      page.drawText(line, { x: 50, y: size[1] - 120 - idx * 18, size: 12, font });
    });
    const rot = opts.rotations?.[i];
    if (rot) page.setRotation(degrees(rot));
  }
  if (opts.title) doc.setTitle(opts.title);
  if (opts.author) doc.setAuthor(opts.author);
  if (opts.subject) doc.setSubject(opts.subject);
  if (opts.keywords) doc.setKeywords(opts.keywords);
  if (opts.creator) doc.setCreator(opts.creator);
  if (opts.producer) doc.setProducer(opts.producer);
  return doc;
}

export async function makePdf(opts: MakePdfOptions = {}): Promise<Uint8Array> {
  return (await makePdfDoc(opts)).save();
}

export interface OutlineItem {
  title: string;
  /** 0-based page index the bookmark points to. */
  pageIndex: number;
  children?: OutlineItem[];
}

/** PDF with a real /Outlines tree (pdf-lib has no high-level API for this). */
export async function makeOutlinePdf(
  items: OutlineItem[],
  opts: MakePdfOptions = {},
): Promise<Uint8Array> {
  const doc = await makePdfDoc(opts);
  const ctx = doc.context;
  const pages = doc.getPages();
  const outlinesRef = ctx.nextRef();

  const build = (list: OutlineItem[], parentRef: PDFRef): { first: PDFRef; last: PDFRef; count: number } => {
    const refs = list.map(() => ctx.nextRef());
    let total = 0;
    list.forEach((item, i) => {
      const dict = ctx.obj({}) as PDFDict;
      dict.set(PDFName.of('Title'), PDFHexString.fromText(item.title));
      dict.set(PDFName.of('Parent'), parentRef);
      const dest = ctx.obj([pages[item.pageIndex].ref, PDFName.of('Fit')]) as PDFArray;
      dict.set(PDFName.of('Dest'), dest);
      if (i > 0) dict.set(PDFName.of('Prev'), refs[i - 1]);
      if (i < list.length - 1) dict.set(PDFName.of('Next'), refs[i + 1]);
      total += 1;
      if (item.children?.length) {
        const kids = build(item.children, refs[i]);
        dict.set(PDFName.of('First'), kids.first);
        dict.set(PDFName.of('Last'), kids.last);
        dict.set(PDFName.of('Count'), PDFNumber.of(kids.count));
        total += kids.count;
      }
      ctx.assign(refs[i], dict);
    });
    return { first: refs[0], last: refs[refs.length - 1], count: total };
  };

  const top = build(items, outlinesRef);
  const outlines = ctx.obj({}) as PDFDict;
  outlines.set(PDFName.of('Type'), PDFName.of('Outlines'));
  outlines.set(PDFName.of('First'), top.first);
  outlines.set(PDFName.of('Last'), top.last);
  outlines.set(PDFName.of('Count'), PDFNumber.of(top.count));
  ctx.assign(outlinesRef, outlines);
  doc.catalog.set(PDFName.of('Outlines'), outlinesRef);
  return doc.save();
}

/** PDF with an AcroForm: text field, checkbox, dropdown. */
export async function makeFormPdf(): Promise<Uint8Array> {
  const doc = await makePdfDoc({ pages: 2 });
  const page = doc.getPage(0);
  const form = doc.getForm();
  const name = form.createTextField('applicant.name');
  name.setText('Jane Doe');
  name.addToPage(page, { x: 50, y: 600, width: 200, height: 24 });
  const agree = form.createCheckBox('applicant.agree');
  agree.addToPage(page, { x: 50, y: 560, width: 16, height: 16 });
  agree.check();
  const country = form.createDropdown('applicant.country');
  country.addOptions(['Ukraine', 'Germany', 'Spain']);
  country.select('Ukraine');
  country.addToPage(page, { x: 50, y: 520, width: 200, height: 24 });
  return doc.save();
}

/** PDF with annotations: a /Link, a /Text note and a /Highlight on page 1. */
export async function makeAnnotatedPdf(): Promise<Uint8Array> {
  const doc = await makePdfDoc({ pages: 2 });
  const ctx = doc.context;
  const page = doc.getPage(0);
  const link = ctx.obj({
    Type: 'Annot',
    Subtype: 'Link',
    Rect: [50, 700, 250, 720],
    Border: [0, 0, 0],
    A: { Type: 'Action', S: 'URI', URI: PDFString.of('https://example.com') },
  });
  const note = ctx.obj({
    Type: 'Annot',
    Subtype: 'Text',
    Rect: [300, 700, 320, 720],
    Contents: PDFString.of('Reviewer comment'),
  });
  const highlight = ctx.obj({
    Type: 'Annot',
    Subtype: 'Highlight',
    Rect: [50, 650, 250, 670],
    QuadPoints: [50, 670, 250, 670, 50, 650, 250, 650],
    C: [1, 1, 0],
  });
  page.node.set(
    PDFName.of('Annots'),
    ctx.obj([ctx.register(link), ctx.register(note), ctx.register(highlight)]),
  );
  return doc.save();
}

/** PDF carrying document-level JavaScript, an embedded file and XMP metadata. */
export async function makeDirtyPdf(): Promise<Uint8Array> {
  const doc = await makePdfDoc({
    pages: 2,
    title: 'Secret Title',
    author: 'Secret Author',
    subject: 'Secret Subject',
    keywords: ['secret', 'keywords'],
    creator: 'Secret Creator',
    producer: 'Secret Producer',
  });
  doc.addJavaScript('startup', 'app.alert("hello");');
  await doc.attach(new TextEncoder().encode('hidden attachment'), 'hidden.txt', {
    mimeType: 'text/plain',
    description: 'hidden',
  });
  const xmp =
    '<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:creator>Secret Author</dc:creator></rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="w"?>';
  const stream = doc.context.stream(xmp, { Type: 'Metadata', Subtype: 'XML' });
  doc.catalog.set(PDFName.of('Metadata'), doc.context.register(stream));
  return doc.save();
}

export async function makePng(width = 120, height = 80, color = { r: 220, g: 30, b: 30 }): Promise<Uint8Array> {
  const buf = await sharp({ create: { width, height, channels: 3, background: color } }).png().toBuffer();
  return new Uint8Array(buf);
}

export async function makeJpeg(width = 120, height = 80, color = { r: 30, g: 30, b: 220 }): Promise<Uint8Array> {
  const buf = await sharp({ create: { width, height, channels: 3, background: color } }).jpeg().toBuffer();
  return new Uint8Array(buf);
}

export async function makeWebp(width = 120, height = 80, color = { r: 30, g: 200, b: 30 }): Promise<Uint8Array> {
  const buf = await sharp({ create: { width, height, channels: 3, background: color } }).webp().toBuffer();
  return new Uint8Array(buf);
}

/** PDF with embedded raster images (one PNG + one JPEG per page). */
export async function makeImagePdf(pages = 2, imageSize: [number, number] = [600, 400]): Promise<Uint8Array> {
  const doc = await makePdfDoc({ pages });
  const png = await doc.embedPng(await makePng(imageSize[0], imageSize[1]));
  const jpg = await doc.embedJpg(await makeJpeg(imageSize[0], imageSize[1]));
  for (const page of doc.getPages()) {
    page.drawImage(png, { x: 50, y: 400, width: 200, height: 133 });
    page.drawImage(jpg, { x: 300, y: 400, width: 200, height: 133 });
  }
  return doc.save();
}

/** Page whose MediaBox does not start at 0,0 and that also has a CropBox. */
export async function makeOffsetBoxPdf(): Promise<Uint8Array> {
  const doc = await makePdfDoc({ pages: 2 });
  for (const page of doc.getPages()) {
    page.setMediaBox(100, 100, 595.28, 841.89);
    page.setCropBox(120, 120, 500, 700);
  }
  return doc.save();
}

/** Simple table laid out with fixed column x-positions (for CSV/Excel extraction). */
export async function makeTablePdf(rows: string[][] = [
  ['Name', 'Qty', 'Price'],
  ['Apple', '3', '1.20'],
  ['Banana', '12', '0.50'],
  ['Cherry', '7', '9.99'],
]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage(A4);
  rows.forEach((row, r) => {
    row.forEach((cell, c) => {
      page.drawText(cell, { x: 60 + c * 160, y: 760 - r * 24, size: 12, font });
    });
  });
  return doc.save();
}

export function toFile(bytes: Uint8Array | ArrayBuffer | string, name: string, type = 'application/pdf'): File {
  return new File([bytes as BlobPart], name, { type });
}

export async function loadPdf(bytes: Uint8Array | ArrayBuffer): Promise<PDFDocument> {
  return PDFDocument.load(bytes);
}

/** Text of every page, extracted with pdfjs (legacy Node build). */
export async function pageTexts(bytes: Uint8Array): Promise<string[]> {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.js');
  const lib = pdfjs.getDocument ? pdfjs : pdfjs.default;
  const doc = await lib.getDocument({ data: new Uint8Array(bytes), verbosity: 0, useSystemFonts: true }).promise;
  const out: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const content = await page.getTextContent();
    out.push(content.items.map((it: any) => it.str).join(' ').replace(/\s+/g, ' ').trim());
  }
  await doc.destroy();
  return out;
}
