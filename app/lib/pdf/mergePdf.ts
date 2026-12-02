import { isPdfToolError, loadPdfLib, PdfToolError, toPdfBytes, toPdfToolError } from './pdfErrors';
import { mergeDocuments } from './pageOps';

/**
 * A merge input that cannot be used, with the name of that file. `code` / `message` are the
 * friendly PdfToolError ones, so the UI can localise the sentence and prefix `fileName` itself.
 */
export class MergeInputError extends PdfToolError {
  readonly fileName: string;

  constructor(fileName: string, inner: PdfToolError) {
    super(inner.code, `${fileName}: ${inner.message}`, { cause: inner.cause ?? inner });
    this.fileName = fileName;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/**
 * Find the input that cannot be loaded and rethrow its friendly error prefixed with the file name.
 * Only runs on the error path, so the happy path parses every file exactly once.
 */
async function throwForOffendingFile(files: File[], sources: Uint8Array[], cause: unknown): Promise<never> {
  for (let i = 0; i < sources.length; i++) {
    try {
      await loadPdfLib(sources[i], { updateMetadata: false });
    } catch (err) {
      throw new MergeInputError(files[i].name, toPdfToolError(err, 'PDF_CORRUPT'));
    }
  }
  // Every input loads on its own, so the failure happened while combining them.
  if (isPdfToolError(cause)) throw cause;
  throw new PdfToolError('PDF_CORRUPT', 'The PDF files could not be combined. One of them may be damaged.', { cause });
}

/**
 * Merge multiple PDF files into a single PDF document, in the order given.
 *
 * Built on mergeDocuments(): the first file is the target and every further file is appended with
 * its internal links, named destinations, form fields, bookmarks, attachments and hidden layers
 * intact (no second copy of linked pages, no dead table-of-contents links).
 * @param files Array of PDF files to merge
 * @returns Uint8Array of the merged PDF
 */
export async function mergePdf(files: File[]): Promise<Uint8Array> {
  if (files.length < 2) {
    throw new Error('At least 2 PDF files are required to merge');
  }

  const sources: Uint8Array[] = [];
  for (const file of files) {
    sources.push(await toPdfBytes(file));
  }

  let merged;
  try {
    merged = await mergeDocuments(sources);
  } catch (err) {
    return throwForOffendingFile(files, sources, err);
  }

  return merged.save();
}

/**
 * Download merged PDF file
 * @param pdfBytes The PDF bytes to download
 * @param filename Optional filename (defaults to 'merged.pdf')
 */
export function downloadMergedPdf(pdfBytes: Uint8Array, filename: string = 'merged.pdf'): void {
  try {
    // @ts-ignore - Uint8Array is compatible with Blob constructor
    const blob = new Blob([pdfBytes as BlobPart], { type: 'application/pdf' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    // Clean up after a short delay
    setTimeout(() => {
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    }, 100);
  } catch (error) {
    console.error('Error downloading PDF:', error);
    throw error;
  }
}
