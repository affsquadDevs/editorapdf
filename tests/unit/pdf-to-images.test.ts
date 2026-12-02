import { describe, it, expect } from 'vitest';
import { pdfToImages, zipFileName, imageBaseName, type ImageResult } from '@/app/lib/pdf/pdfToImages';
import { makePdf, toFile } from '../helpers/fixtures';

// Rendering needs a <canvas> (covered in tests/e2e/pdf-to-images.e2e.test.ts); the page-selection
// and naming rules run before any canvas is touched, so they are checked here in Node.

const img = (filename: string): ImageResult => ({ dataUrl: 'data:image/png;base64,', filename, pageNumber: 1 });

describe('pdfToImages - strict page selection (no silent clamping)', () => {
  const five = async () => toFile(await makePdf({ pages: 5 }), 'c.pdf');

  it('a range entirely outside the document is an error, not the last page', async () => {
    await expect(pdfToImages(await five(), { format: 'PNG', pageRange: '10-20' })).rejects.toThrow(/outside the document|does not exist/i);
  });

  it('a stray token next to a valid page is an error', async () => {
    await expect(pdfToImages(await five(), { format: 'PNG', pageRange: '2,x9' })).rejects.toThrow(/invalid/i);
  });

  it('garbage and zero are errors', async () => {
    await expect(pdfToImages(await five(), { format: 'PNG', pageRange: 'abc' })).rejects.toThrow(/invalid/i);
    await expect(pdfToImages(await five(), { format: 'PNG', pageRange: '0' })).rejects.toThrow(/invalid page number/i);
  });

  it('a single page past the end is an error', async () => {
    await expect(pdfToImages(await five(), { format: 'PNG', pageRange: '6' })).rejects.toThrow(/page 6 does not exist/i);
  });
});

describe('pdfToImages - output naming', () => {
  it('ZIP is named after the PDF and keeps dots inside the name', () => {
    expect(zipFileName([img('report_page_1.png'), img('report_page_2.png')], 'report')).toBe('report_images.zip');
    expect(zipFileName([img('q3.final_page_1.png')], 'q3.final')).toBe('q3.final_images.zip');
    // derived from the image names when no base name is passed
    expect(zipFileName([img('report_page_1.png'), img('report_page_2.png')])).toBe('report_images.zip');
    expect(zipFileName([img('q3.final_page_1.png')])).toBe('q3.final_images.zip');
    expect(zipFileName([img('x_page_3_page_1.png')])).toBe('x_page_3_images.zip');
  });

  it('imageBaseName strips only the .pdf extension', () => {
    expect(imageBaseName('report.pdf')).toBe('report');
    expect(imageBaseName('q3.final.PDF')).toBe('q3.final');
    expect(imageBaseName('.pdf')).toBe('document');
  });
});
