/**
 * pdf-statistics (HIDDEN tool - /tools/pdf-statistics is a 404). Lib-level audit of
 * app/lib/pdf/pdfStatistics.ts. HALF real (pages, size, words, chars) / HALF hard-coded
 * (imageCount, pdfVersion, hasMetadata, isEncrypted). The settings panel promises:
 * Page Count, Word Count, Character Count, Image Count, Font List, File Size Breakdown,
 * Color Profile, PDF Version.
 */
import { describe, it, expect } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { getPdfStatistics } from '@/app/lib/pdf/pdfStatistics';
import { makePdf, makeImagePdf, toFile } from '../helpers/fixtures';
import { encryptedPdf } from './hidden.helpers';

describe('getPdfStatistics - working behaviour', () => {
  it('page count, file size, word and character counts', async () => {
    const bytes = await makePdf({ pages: 2, lines: ['The quick brown fox', 'jumps over the lazy dog'] });
    const stats = await getPdfStatistics(toFile(bytes, 'in.pdf'));
    expect(stats.pageCount).toBe(2);
    expect(stats.fileSize).toBe(bytes.length);
    // per page: "Page N" (2 words) + 4 + 5 words
    expect(stats.wordCount).toBe(22);
    expect(stats.characterCount).toBe(2 * ('Page 1'.length + 'The quick brown fox'.length + 'jumps over the lazy dog'.length));
  });

  it('a PDF without text has 0 words / 0 characters', async () => {
    const doc = await PDFDocument.create();
    doc.addPage();
    const stats = await getPdfStatistics(toFile(await doc.save(), 'blank.pdf'));
    expect(stats).toMatchObject({ pageCount: 1, wordCount: 0, characterCount: 0 });
  });

  it('non-PDF input rejects', async () => {
    await expect(getPdfStatistics(toFile('nope', 'x.pdf'))).rejects.toThrow();
  });
});

describe('getPdfStatistics - defects (hard-coded values reported as facts)', () => {
  it('BUG wrong-output: imageCount counts the embedded images (always 0 today)', async () => {
    const stats = await getPdfStatistics(toFile(await makeImagePdf(2), 'img.pdf'));
    expect(stats.imageCount).toBeGreaterThanOrEqual(2);
  });

  it('BUG wrong-output: pdfVersion comes from the file header (always "1.4" today; pdf-lib writes %PDF-1.7)', async () => {
    const bytes = await makePdf({ pages: 1 });
    expect(Buffer.from(bytes.subarray(0, 8)).toString('latin1')).toBe('%PDF-1.7');
    const stats = await getPdfStatistics(toFile(bytes, 'in.pdf'));
    expect(stats.pdfVersion).toBe('1.7');
  });

  it('BUG wrong-output: fonts lists real font names (e.g. Helvetica), not pdfjs loader ids like "g_d0_f1"', async () => {
    const stats = await getPdfStatistics(toFile(await makePdf({ pages: 1 }), 'in.pdf'));
    expect(stats.fonts.join(',')).toMatch(/Helvetica/i);
    expect(stats.fonts.join(',')).not.toMatch(/g_d\d+_f\d+/);
  });

  it('BUG wrong-output: hasMetadata is false for a PDF without any Info entries (always true today)', async () => {
    const doc = await PDFDocument.create({ updateMetadata: false });
    doc.addPage();
    const bytes = await doc.save();
    const stats = await getPdfStatistics(toFile(bytes, 'bare.pdf'));
    expect(stats.hasMetadata).toBe(false);
  });

  it('BUG wrong-output: isEncrypted is true for an encrypted PDF (always false today)', async () => {
    const stats = await getPdfStatistics(toFile(encryptedPdf(''), 'enc.pdf'));
    expect(stats.pageCount).toBe(1);
    expect(stats.isEncrypted).toBe(true);
  });
});
