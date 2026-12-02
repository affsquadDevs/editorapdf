import { PdfToolError } from './pdfErrors';
import {
  documentStyle,
  extractPages,
  pageBlocks,
  selectPages,
  styledRuns,
  withPdfDocument,
  type PageBlock,
  type StyledRun,
} from './pdfToText';
import type { LineItem } from './textLayout';

export interface PdfToWordOptions {
  pageRange?: string; // Optional page range (e.g., "1-5", "1,3,5", "all")
  preserveFormatting?: boolean; // Carry bold / italic / font family / size into the runs
}

/** Last line of a paragraph gets the paragraph spacing; the lines inside it sit tight. */
const PARAGRAPH_SPACING = 200;

/**
 * Convert PDF to Word (DOCX): one paragraph per PDF line in reading order, headings styled
 * by their size relative to the body text, detected tables as real Word tables, a page
 * break between PDF pages.
 */
export async function pdfToWord(file: File, options: PdfToWordOptions = {}): Promise<Uint8Array> {
  const { pageRange, preserveFormatting = true } = options;

  // docx is loaded lazily: it is only needed by this tool.
  let docx: any;
  try {
    docx = await import('docx');
  } catch (err) {
    throw new PdfToolError('PDF_ENGINE_UNAVAILABLE', undefined, { cause: err });
  }

  const makeRun = (run: StyledRun): any => {
    const props: any = { size: Math.round(run.fontSize * 2) };
    if (run.bold) props.bold = true;
    if (run.italic) props.italics = true;
    if (run.fontFamily) props.font = run.fontFamily;
    if (!run.text.includes('\t')) return new docx.TextRun({ ...props, text: run.text });
    const children: any[] = [];
    run.text.split('\t').forEach((part, i) => {
      if (i > 0) children.push(new docx.Tab());
      if (part) children.push(part);
    });
    return new docx.TextRun({ ...props, children });
  };

  const runsOf = (items: LineItem[]) => styledRuns(items, { formatting: preserveFormatting }).map(makeRun);

  const headingStyle = (level: number): string | undefined => {
    if (level === 1) return docx.HeadingLevel.HEADING_1;
    if (level === 2) return docx.HeadingLevel.HEADING_2;
    if (level === 3) return docx.HeadingLevel.HEADING_3;
    return undefined;
  };

  const blockToDocx = (block: PageBlock): any[] => {
    if (block.kind === 'table') {
      return [
        new docx.Table({
          width: { size: 100, type: docx.WidthType.PERCENTAGE },
          rows: block.rows.map(
            (row) =>
              new docx.TableRow({
                children: row.cells.map(
                  (cell) =>
                    new docx.TableCell({
                      children: [new docx.Paragraph({ children: runsOf(cell) })],
                    }),
                ),
              }),
          ),
        }),
        // Keeps following text from sticking to the table's bottom border.
        new docx.Paragraph({ children: [], spacing: { after: 0 } }),
      ];
    }
    const { lines, headingLevel } = block.paragraph;
    return lines.map(
      (line, i) =>
        new docx.Paragraph({
          children: runsOf(line.items),
          heading: headingStyle(headingLevel),
          spacing: { after: i === lines.length - 1 ? PARAGRAPH_SPACING : 0 },
        }),
    );
  };

  return withPdfDocument(file, async (pdfDoc) => {
    const pages = await extractPages(pdfDoc, selectPages(pageRange, pdfDoc.numPages), { resolveFonts: preserveFormatting });
    const style = documentStyle(pages);

    const children: any[] = [];
    let started = false;
    for (const page of pages) {
      if (page.empty) continue;
      const blocks = pageBlocks(page, style).flatMap(blockToDocx);
      if (!blocks.length) continue;
      if (started) children.push(new docx.Paragraph({ children: [], pageBreakBefore: true }));
      children.push(...blocks);
      started = true;
    }

    const doc = new docx.Document({ sections: [{ properties: {}, children }] });
    const buffer = await docx.Packer.toBuffer(doc);
    return new Uint8Array(buffer);
  });
}

/**
 * Download Word document
 */
export function downloadWord(docxBytes: Uint8Array, filename: string): void {
  const blob = new Blob([docxBytes as BlobPart], {
    type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename.endsWith('.docx') ? filename : `${filename}.docx`;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
