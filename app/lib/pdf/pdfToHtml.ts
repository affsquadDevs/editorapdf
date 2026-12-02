import {
  documentStyle,
  extractPages,
  pageBlocks,
  selectPages,
  styledRuns,
  withPdfDocument,
  type PageBlock,
} from './pdfToText';
import type { LineItem } from './textLayout';

export interface PdfToHtmlOptions {
  pageRange?: string; // Optional page range (e.g., "1-5", "1,3,5", "all")
  preserveFormatting?: boolean; // Wrap bold / italic runs in <strong> / <em>
  cssStyle?: string; // Custom CSS styles (appended to the built-in stylesheet)
}

/**
 * Escape HTML special characters. Every text node AND attribute value that originates
 * from the PDF goes through this, so document text can never become live markup.
 */
export function escapeHtml(text: string): string {
  const map: { [key: string]: string } = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#039;',
  };
  return text.replace(/[&<>"']/g, (m) => map[m]);
}

/** Only '<' and '>' may appear inside the <style> block, so user CSS cannot close it. */
function safeCss(css: string): string {
  return css.replace(/<\/?/g, '');
}

/**
 * Convert PDF to a self-contained HTML document: one container per page, headings by
 * relative size, one <p> per paragraph with <br> between its lines, detected tables as
 * <table>, bold/italic as <strong>/<em>.
 */
export async function pdfToHtml(file: File, options: PdfToHtmlOptions = {}): Promise<string> {
  const { pageRange, preserveFormatting = true, cssStyle = '' } = options;

  const inline = (items: LineItem[]): string =>
    styledRuns(items, { formatting: preserveFormatting })
      .map((run) => {
        // Whitespace stays outside the tags so "<strong>first</strong> paragraph" keeps its gap.
        const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(run.text)!;
        let core = escapeHtml(m[2]).replace(/\t/g, ' ');
        if (!core) return escapeHtml(run.text);
        if (run.bold) core = `<strong>${core}</strong>`;
        if (run.italic) core = `<em>${core}</em>`;
        return `${m[1]}${core}${m[3]}`;
      })
      .join('');

  const blockToHtml = (block: PageBlock): string => {
    if (block.kind === 'table') {
      const rows = block.rows.map((row) => `    <tr>${row.cells.map((cell) => `<td>${inline(cell)}</td>`).join(' ')}</tr>`);
      return `  <table class="pdf-table">\n${rows.join('\n')}\n  </table>`;
    }
    const { lines, headingLevel } = block.paragraph;
    if (headingLevel > 0) {
      const tag = `h${headingLevel}`;
      return `  <${tag} class="pdf-heading">${lines.map((l) => inline(l.items)).join(' ')}</${tag}>`;
    }
    return `  <p class="pdf-paragraph">${lines.map((l) => inline(l.items)).join('<br>\n    ')}</p>`;
  };

  return withPdfDocument(file, async (pdfDoc) => {
    const pages = await extractPages(pdfDoc, selectPages(pageRange, pdfDoc.numPages), { resolveFonts: preserveFormatting });
    const style = documentStyle(pages);

    const pageHtml = pages.map((page) => {
      const open = `<div class="pdf-page" data-page="${page.pageNumber}">`;
      if (page.empty) return `${open}\n  <p class="empty-page">(No text content found)</p>\n</div>`;
      return `${open}\n${pageBlocks(page, style).map(blockToHtml).join('\n')}\n</div>`;
    });

    return [
      '<!DOCTYPE html>',
      '<html lang="en">',
      '<head>',
      '  <meta charset="UTF-8">',
      '  <meta name="viewport" content="width=device-width, initial-scale=1.0">',
      '  <title>PDF to HTML Conversion</title>',
      '  <style>',
      '    body { font-family: Arial, sans-serif; max-width: 800px; margin: 0 auto; padding: 20px; line-height: 1.6; color: #333; }',
      '    .pdf-page { margin-bottom: 40px; padding: 20px; border: 1px solid #ddd; border-radius: 4px; background: #fff; }',
      '    .pdf-paragraph { margin: 8px 0; }',
      '    .pdf-heading { color: #2c3e50; margin-top: 20px; }',
      '    .pdf-table { border-collapse: collapse; margin: 12px 0; }',
      '    .pdf-table td { border: 1px solid #ccc; padding: 4px 8px; vertical-align: top; }',
      '    .empty-page { color: #999; font-style: italic; }',
      ...(cssStyle ? [`    ${safeCss(cssStyle)}`] : []),
      '  </style>',
      '</head>',
      '<body>',
      ...pageHtml,
      '</body>',
      '</html>',
    ].join('\n');
  });
}

/**
 * Download HTML file
 */
export function downloadHtml(html: string, filename: string): void {
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename.endsWith('.html') ? filename : `${filename}.html`;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
