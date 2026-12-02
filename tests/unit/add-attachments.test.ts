import { describe, it, expect } from 'vitest';
import { PDFArray, PDFDict, PDFName, PDFRawStream, PDFStream, PDFString, PDFHexString, decodePDFRawStream } from 'pdf-lib';
import { addAttachments } from '@/app/lib/pdf/addAttachments';
import { makePdf, makeDirtyPdf, makeFormPdf, makePng, toFile, loadPdf, pageTexts } from '../helpers/fixtures';

/* ------------------------------------------------------------------ helpers */

/** Attachments as a real reader (pdfjs) lists them: filename -> bytes. */
async function readAttachmentsWithPdfjs(bytes: Uint8Array): Promise<Record<string, Uint8Array>> {
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.js');
  const lib = pdfjs.getDocument ? pdfjs : pdfjs.default;
  const doc = await lib.getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
  const raw = (await doc.getAttachments()) ?? {};
  const out: Record<string, Uint8Array> = {};
  for (const key of Object.keys(raw)) out[raw[key].filename ?? key] = new Uint8Array(raw[key].content);
  await doc.destroy();
  return out;
}

interface EmbeddedEntry {
  name: string;
  bytes: Uint8Array;
  subtype?: string;
}

/** Walks catalog /Names /EmbeddedFiles with pdf-lib (flat /Names arrays and /Kids). */
async function readEmbeddedFilesWithPdfLib(bytes: Uint8Array): Promise<EmbeddedEntry[]> {
  const doc = await loadPdf(bytes);
  const names = doc.catalog.lookupMaybe(PDFName.of('Names'), PDFDict);
  const ef = names?.lookupMaybe(PDFName.of('EmbeddedFiles'), PDFDict);
  if (!ef) return [];
  const out: EmbeddedEntry[] = [];
  const visit = (node: PDFDict) => {
    const arr = node.lookupMaybe(PDFName.of('Names'), PDFArray);
    if (arr) {
      for (let i = 0; i + 1 < arr.size(); i += 2) {
        const key = arr.lookup(i) as PDFString | PDFHexString;
        const spec = arr.lookup(i + 1, PDFDict);
        const efDict = spec.lookup(PDFName.of('EF'), PDFDict);
        const stream = efDict.lookup(PDFName.of('F'), PDFStream) as PDFRawStream;
        const subtype = stream.dict.lookupMaybe(PDFName.of('Subtype'), PDFName)?.decodeText();
        out.push({ name: key.decodeText(), bytes: decodePDFRawStream(stream).decode(), subtype });
      }
    }
    const kids = node.lookupMaybe(PDFName.of('Kids'), PDFArray);
    if (kids) for (let i = 0; i < kids.size(); i++) visit(kids.lookup(i, PDFDict));
  };
  visit(ef);
  return out;
}

const text = (s: string) => new TextEncoder().encode(s);

/* -------------------------------------------------------------------- tests */

describe('test helpers self-check (reference implementation with pdf-lib attach())', () => {
  it('the readers used below see attachments written by PDFDocument.attach, incl. unicode names, MIME types and 1 MB payloads', async () => {
    const doc = await loadPdf(await makePdf({ pages: 1 }));
    const big = new Uint8Array(1024 * 1024).map((_, i) => (i * 7) & 0xff);
    await doc.attach(text('a,b'), 'data.csv', { mimeType: 'text/csv' });
    await doc.attach(text('дані'), 'Звіт 2024.txt', { mimeType: 'text/plain' });
    await doc.attach(big, 'blob.bin', { mimeType: 'application/octet-stream' });
    const bytes = await doc.save();
    const viaPdfjs = await readAttachmentsWithPdfjs(bytes);
    expect(Object.keys(viaPdfjs).sort()).toEqual(['blob.bin', 'data.csv', 'Звіт 2024.txt'].sort());
    expect(Buffer.from(viaPdfjs['blob.bin']).equals(Buffer.from(big))).toBe(true);
    const viaLib = await readEmbeddedFilesWithPdfLib(bytes);
    expect(viaLib.find((e) => e.name === 'data.csv')?.subtype).toBe('text/csv');
  });
});

describe('addAttachments', () => {
  it('rejects when no attachment is given', async () => {
    await expect(addAttachments(toFile(await makePdf(), 'doc.pdf'), { attachments: [] })).rejects.toThrow(
      /at least one attachment/i,
    );
  });

  it('a single attachment is embedded and its bytes round-trip', async () => {
    const payload = text('id,name\n1,Alice\n2,Bob\n');
    const out = await addAttachments(toFile(await makePdf({ pages: 2 }), 'report.pdf'), {
      attachments: [toFile(payload, 'data.csv', 'text/csv')],
    });
    const viaPdfjs = await readAttachmentsWithPdfjs(out);
    expect(Object.keys(viaPdfjs)).toEqual(['data.csv']);
    expect(Buffer.from(viaPdfjs['data.csv']).equals(Buffer.from(payload))).toBe(true);
  });

  it('several files of different types are embedded under /Names /EmbeddedFiles with their MIME type', async () => {
    const png = await makePng(40, 30);
    const csv = text('a,b\n1,2\n');
    const json = text('{"ok":true}');
    const out = await addAttachments(toFile(await makePdf({ pages: 1 }), 'report.pdf'), {
      attachments: [
        toFile(png, 'chart.png', 'image/png'),
        toFile(csv, 'data.csv', 'text/csv'),
        toFile(json, 'meta.json', 'application/json'),
      ],
    });
    const entries = await readEmbeddedFilesWithPdfLib(out);
    expect(entries.map((e) => e.name).sort()).toEqual(['chart.png', 'data.csv', 'meta.json']);
    const byName = Object.fromEntries(entries.map((e) => [e.name, e]));
    expect(Buffer.from(byName['chart.png'].bytes).equals(Buffer.from(png))).toBe(true);
    expect(Buffer.from(byName['data.csv'].bytes).equals(Buffer.from(csv))).toBe(true);
    expect(Buffer.from(byName['meta.json'].bytes).equals(Buffer.from(json))).toBe(true);
    expect(byName['chart.png'].subtype).toBe('image/png');
    expect(byName['data.csv'].subtype).toBe('text/csv');
  });

  it('output differs from a plain re-save (the tool is not a no-op)', async () => {
    const src = await makePdf({ pages: 1 });
    const out = await addAttachments(toFile(src, 'doc.pdf'), {
      attachments: [toFile(text('x'.repeat(5000)), 'notes.txt', 'text/plain')],
    });
    const doc = await loadPdf(out);
    expect(doc.catalog.lookupMaybe(PDFName.of('Names'), PDFDict)).toBeTruthy();
  });

  it('two attachments with the same file name are both kept and both visible to a reader', async () => {
    const out = await addAttachments(toFile(await makePdf({ pages: 1 }), 'doc.pdf'), {
      attachments: [toFile(text('first'), 'notes.txt', 'text/plain'), toFile(text('second'), 'notes.txt', 'text/plain')],
    });
    const entries = await readEmbeddedFilesWithPdfLib(out);
    expect(entries).toHaveLength(2);
    expect(entries.map((e) => new TextDecoder().decode(e.bytes)).sort()).toEqual(['first', 'second']);
    // a name tree with two identical keys shows only one file in readers -> names must be made unique
    const viaPdfjs = await readAttachmentsWithPdfjs(out);
    expect(Object.values(viaPdfjs).map((b) => new TextDecoder().decode(b)).sort()).toEqual(['first', 'second']);
  });

  it('non-ASCII file name survives', async () => {
    const out = await addAttachments(toFile(await makePdf({ pages: 1 }), 'doc.pdf'), {
      attachments: [toFile(text('дані'), 'Звіт 2024.txt', 'text/plain')],
    });
    const viaPdfjs = await readAttachmentsWithPdfjs(out);
    expect(Object.keys(viaPdfjs)).toEqual(['Звіт 2024.txt']);
  });

  it('attachments already in the PDF are kept when new ones are added', async () => {
    const out = await addAttachments(toFile(await makeDirtyPdf(), 'dirty.pdf'), {
      attachments: [toFile(text('new'), 'new.txt', 'text/plain')],
    });
    const viaPdfjs = await readAttachmentsWithPdfjs(out);
    expect(Object.keys(viaPdfjs).sort()).toEqual(['hidden.txt', 'new.txt']);
  });

  it('a 5 MB binary attachment round-trips byte-for-byte', async () => {
    const big = new Uint8Array(5 * 1024 * 1024);
    for (let i = 0; i < big.length; i++) big[i] = (i * 31 + (i >> 8)) & 0xff;
    const out = await addAttachments(toFile(await makePdf({ pages: 1 }), 'doc.pdf'), {
      attachments: [toFile(big, 'blob.bin', 'application/octet-stream')],
    });
    const viaPdfjs = await readAttachmentsWithPdfjs(out);
    expect(viaPdfjs['blob.bin']?.length).toBe(big.length);
    expect(Buffer.from(viaPdfjs['blob.bin']).equals(Buffer.from(big))).toBe(true);
  });

  it('visible pages, text and form fields are untouched', async () => {
    const out = await addAttachments(toFile(await makePdf({ pages: 2, label: (n) => `Body ${n}` }), 'doc.pdf'), {
      attachments: [toFile(text('x'), 'x.txt', 'text/plain')],
    });
    expect(await pageTexts(out)).toEqual(['Body 1', 'Body 2']);
    const form = await addAttachments(toFile(await makeFormPdf(), 'form.pdf'), {
      attachments: [toFile(text('x'), 'x.txt', 'text/plain')],
    });
    expect((await loadPdf(form)).getForm().getTextField('applicant.name').getText()).toBe('Jane Doe');
  });

  it('zero-byte / non-PDF main file rejects', async () => {
    const att = [toFile(text('x'), 'x.txt', 'text/plain')];
    await expect(addAttachments(toFile(new Uint8Array(0), 'e.pdf'), { attachments: att })).rejects.toThrow();
    await expect(addAttachments(toFile('plain', 'e.pdf'), { attachments: att })).rejects.toThrow();
  });
});
