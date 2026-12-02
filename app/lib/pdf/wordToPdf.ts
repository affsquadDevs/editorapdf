import {
  parseHtmlToBlocks,
  renderFlowToPdf,
  flowHasContent,
  ConvertToPdfError,
  type FlowOrientation,
  type FlowPageSize,
} from './htmlFlowLayout';

export interface WordToPdfOptions {
  pageSize?: FlowPageSize;
  orientation?: FlowOrientation;
}

export interface WordToPdfReport {
  bytes: Uint8Array;
  pageCount: number;
  /** Distinct characters no available font could draw (replaced with "?"). */
  missingCharacters: string[];
  /** Pictures in formats pdf-lib cannot embed (EMF/WMF/TIFF...) that were left out. */
  skippedImages: number;
}

/**
 * Check if file is a valid DOCX file (ZIP archive with specific signature)
 */
function isValidDocx(arrayBuffer: ArrayBuffer): boolean {
  const bytes = new Uint8Array(arrayBuffer);
  // DOCX files start with ZIP signature: PK\x03\x04 (most common) or PK\x05\x06 (empty archive)
  // Also check for PK\x07\x08 (spanned archive) and PK\x30\x30 (data descriptor)
  if (bytes.length < 4) return false;

  // Standard ZIP signatures
  const isZip = bytes[0] === 0x50 && bytes[1] === 0x4B; // "PK"
  if (!isZip) return false;

  // Check for various ZIP local file header signatures
  const zipSignatures = [
    [0x03, 0x04], // Local file header
    [0x05, 0x06], // Empty archive
    [0x07, 0x08], // Spanned archive
    [0x30, 0x30], // Data descriptor
  ];

  return zipSignatures.some(sig => bytes[2] === sig[0] && bytes[3] === sig[1]);
}

/**
 * Check if file is an old DOC format (OLE2 compound document)
 */
function isOldDocFormat(arrayBuffer: ArrayBuffer): boolean {
  const bytes = new Uint8Array(arrayBuffer);
  // Old DOC files start with OLE2 signature: D0 CF 11 E0 A1 B1 1A E1
  if (bytes.length < 8) return false;
  return bytes[0] === 0xD0 && bytes[1] === 0xCF &&
         bytes[2] === 0x11 && bytes[3] === 0xE0 &&
         bytes[4] === 0xA1 && bytes[5] === 0xB1 &&
         bytes[6] === 0x1A && bytes[7] === 0xE1;
}

/**
 * Convert Word (DOCX) to PDF: mammoth turns the document into HTML (headings, paragraphs, lists,
 * tables, bold/italic/underline, links, pictures as data: URIs) and ./htmlFlowLayout paginates it.
 * Only DOCX is supported - mammoth cannot read the legacy binary .doc format at all.
 */
export async function wordToPdfWithReport(file: File, options: WordToPdfOptions = {}): Promise<WordToPdfReport> {
  const { pageSize = 'A4', orientation = 'portrait' } = options;

  // Drag & drop ignores the input's accept list, so a .doc still arrives here and gets a clear answer.
  const fileName = file.name.toLowerCase();
  const isDocx = fileName.endsWith('.docx');
  const isDoc = fileName.endsWith('.doc');
  if (!isDocx && !isDoc) {
    throw new ConvertToPdfError('DOCX_UNSUPPORTED_FORMAT', 'Unsupported file format. Please upload a .docx file.');
  }

  const arrayBuffer = await file.arrayBuffer();

  if (isOldDocFormat(arrayBuffer)) {
    throw new ConvertToPdfError(
      'DOC_LEGACY',
      'Old DOC format (.doc) is not supported. Please convert your document to DOCX format first, or use Microsoft Word to save it as DOCX.',
    );
  }

  if (!isValidDocx(arrayBuffer)) {
    throw new ConvertToPdfError(
      'DOCX_INVALID',
      'Invalid or corrupted DOCX file. The file does not appear to be a valid Word document. Please ensure you are uploading a valid .docx file.',
    );
  }

  let mammoth: any;
  try {
    mammoth = await import('mammoth');
  } catch (err) {
    throw new ConvertToPdfError('DOCX_ENGINE_UNAVAILABLE', 'The Word engine could not be loaded. Check your connection, reload the page and try again.');
  }

  let html: string;
  try {
    // Underline is ignored by mammoth's default style map; pictures become data: URIs by default.
    const result = await mammoth.convertToHtml({ arrayBuffer }, { styleMap: ['u => u'] });
    html = String(result.value ?? '');
  } catch (err: any) {
    const errorMessage: string = err?.message || String(err) || 'Unknown error';
    if (
      errorMessage.includes('Corrupted zip') ||
      errorMessage.includes('unexpected signature') ||
      errorMessage.includes('not a zip file') ||
      errorMessage.includes('Could not find') ||
      errorMessage.includes('End of data reached') ||
      (errorMessage.includes('Expected') && errorMessage.includes('signature'))
    ) {
      throw new ConvertToPdfError(
        'DOCX_INVALID',
        'Invalid DOCX file format. The file may be corrupted, in an unsupported format, or not a valid Word document. Please ensure you are uploading a valid .docx file created with Microsoft Word or compatible software.',
      );
    }
    throw new ConvertToPdfError('DOCX_CONVERT_FAILED', `Failed to convert Word document to PDF: ${errorMessage}`);
  }

  const blocks = parseHtmlToBlocks(html);
  if (!flowHasContent(blocks)) {
    throw new ConvertToPdfError('DOCX_NO_CONTENT', 'The document contains no text or pictures to convert.');
  }

  const report = await renderFlowToPdf(blocks, { pageSize, orientation, margin: 56, fontSize: 11 });
  return {
    bytes: report.bytes,
    pageCount: report.pageCount,
    missingCharacters: report.missingCharacters,
    skippedImages: report.skippedImages,
  };
}

/** Convert Word (DOCX) to PDF (bytes only; see `wordToPdfWithReport` for warnings). */
export async function wordToPdf(file: File, options: WordToPdfOptions = {}): Promise<Uint8Array> {
  return (await wordToPdfWithReport(file, options)).bytes;
}

/**
 * Download PDF file
 */
export function downloadPdf(pdfBytes: Uint8Array, filename: string): void {
  const blob = new Blob([pdfBytes as BlobPart], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename.endsWith('.pdf') ? filename : `${filename}.pdf`;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
