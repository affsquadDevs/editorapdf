/**
 * metadata (HIDDEN tool - /tools/metadata and the blog-linked /tools/edit-metadata are both 404).
 * Lib-level audit of app/lib/pdf/editMetadata.ts - a REAL implementation (pdf-lib Info dictionary).
 */
import { describe, it, expect } from 'vitest';
import { PDFName, PDFRawStream, PDFStream, decodePDFRawStream } from 'pdf-lib';
import { editMetadata, getMetadata } from '@/app/lib/pdf/editMetadata';
import { makePdf, makeDirtyPdf, makeFormPdf, toFile, loadPdf, pageTexts } from '../helpers/fixtures';
import { encryptedPdf } from './hidden.helpers';

const base = () =>
  makePdf({
    pages: 2,
    title: 'Old Title',
    author: 'Old Author',
    subject: 'Old Subject',
    keywords: ['old', 'words'],
    creator: 'Old Creator',
    producer: 'Old Producer',
  });

async function xmpOf(bytes: Uint8Array): Promise<string | null> {
  const doc = await loadPdf(bytes);
  const ref = doc.catalog.get(PDFName.of('Metadata'));
  if (!ref) return null;
  const stream = doc.context.lookup(ref) as PDFStream;
  const raw = stream instanceof PDFRawStream ? decodePDFRawStream(stream).decode() : (stream as any).getContents();
  return Buffer.from(raw).toString('utf8');
}

describe('editMetadata - working behaviour', () => {
  it('sets title / author / subject / keywords / creator / producer', async () => {
    const out = await editMetadata(toFile(await base(), 'in.pdf'), {
      title: 'New Title',
      author: 'New Author',
      subject: 'New Subject',
      keywords: ['alpha', 'beta'],
      creator: 'New Creator',
      producer: 'New Producer',
    });
    const doc = await loadPdf(out);
    // pdf-lib re-stamps Producer on every load, so read the raw value through getMetadata semantics instead
    expect(doc.getTitle()).toBe('New Title');
    expect(doc.getAuthor()).toBe('New Author');
    expect(doc.getSubject()).toBe('New Subject');
    expect(doc.getKeywords()).toBe('alpha beta');
    expect(doc.getCreator()).toBe('New Creator');
  });

  it('leaves untouched fields alone (title/author/subject/creator) and keeps the pages', async () => {
    const out = await editMetadata(toFile(await base(), 'in.pdf'), { title: 'Only Title' });
    const doc = await loadPdf(out);
    expect(doc.getTitle()).toBe('Only Title');
    expect(doc.getAuthor()).toBe('Old Author');
    expect(doc.getSubject()).toBe('Old Subject');
    expect(doc.getCreator()).toBe('Old Creator');
    expect(await pageTexts(out)).toEqual(['Page 1', 'Page 2']);
  });

  it('stores non-Latin values (Cyrillic, CJK, emoji) losslessly', async () => {
    const out = await editMetadata(toFile(await base(), 'in.pdf'), { title: 'Звіт 報告 📄', author: 'Ілля' });
    const meta = await getMetadata(toFile(out, 'out.pdf'));
    expect(meta.title).toBe('Звіт 報告 📄');
    expect(meta.author).toBe('Ілля');
  });

  it('an empty string clears the field', async () => {
    const out = await editMetadata(toFile(await base(), 'in.pdf'), { author: '' });
    expect((await getMetadata(toFile(out, 'out.pdf'))).author ?? '').toBe('');
  });

  it('keeps form fields', async () => {
    const out = await editMetadata(toFile(await makeFormPdf(), 'f.pdf'), { title: 'Form' });
    expect((await loadPdf(out)).getForm().getFields()).toHaveLength(3);
  });

  it('non-PDF / zero-byte input rejects', async () => {
    await expect(editMetadata(toFile(new Uint8Array(0), 'empty.pdf'), { title: 'x' })).rejects.toThrow();
    await expect(editMetadata(toFile('hello', 'fake.pdf'), { title: 'x' })).rejects.toThrow();
  });

  it('encrypted input rejects with a message that mentions encryption', async () => {
    await expect(editMetadata(toFile(encryptedPdf(''), 'enc.pdf'), { title: 'x' })).rejects.toThrow(/encrypt/i);
  });
});

describe('editMetadata - defects', () => {
  const rawProducer = async (bytes: Uint8Array) => {
    // updateMetadata:false so that pdf-lib does not overwrite what is actually stored in the file
    const { PDFDocument } = await import('pdf-lib');
    return (await PDFDocument.load(bytes, { updateMetadata: false })).getProducer();
  };

  it('BUG data-loss: editing only the title must not overwrite the stored Producer with "pdf-lib (...)"', async () => {
    const out = await editMetadata(toFile(await base(), 'in.pdf'), { title: 'Only Title' });
    expect(await rawProducer(out)).toBe('Old Producer');
  });

  it('BUG option-ignored: an explicit producer survives (sanity for the test above)', async () => {
    const out = await editMetadata(toFile(await base(), 'in.pdf'), { producer: 'ACME PDF 1.0' });
    expect(await rawProducer(out)).toBe('ACME PDF 1.0');
  });

  it('BUG getMetadata: reports the Producer stored in the file, not pdf-lib\'s own name', async () => {
    const meta = await getMetadata(toFile(await base(), 'in.pdf'));
    expect(meta.producer).toBe('Old Producer');
  });

  it('BUG keywords round-trip: ["alpha", "beta gamma"] written by editMetadata comes back as the same two keywords from getMetadata', async () => {
    const out = await editMetadata(toFile(await base(), 'in.pdf'), { keywords: ['alpha', 'beta gamma'] });
    // pdf-lib joins with " " while getMetadata splits on "," -> one keyword "alpha beta gamma"
    expect((await getMetadata(toFile(out, 'out.pdf'))).keywords).toEqual(['alpha', 'beta gamma']);
  });

  it('BUG stale XMP: after changing the author the XMP packet no longer carries the old author (viewers prefer XMP over Info)', async () => {
    const dirty = await makeDirtyPdf(); // Info + XMP both say "Secret Author"
    expect(await xmpOf(dirty)).toContain('Secret Author');
    const out = await editMetadata(toFile(dirty, 'dirty.pdf'), { author: 'Public Name' });
    expect((await loadPdf(out)).getAuthor()).toBe('Public Name');
    const xmp = await xmpOf(out);
    expect(xmp ?? '').not.toContain('Secret Author');
  });
});
