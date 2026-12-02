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

export interface PdfToMarkdownOptions {
  pageRange?: string; // Optional page range (e.g., "1-5", "1,3,5", "all")
  preserveFormatting?: boolean; // Emit **bold** / *italic* markers
  detectHeadings?: boolean; // Turn larger-than-body text into # headings
}

// ASCII letters/digits plus any non-ASCII character (letters of other scripts); the TS target
// has no \p{L} classes.
const ALNUM_RE = /[A-Za-z0-9À-￿]/;
/** Bullet glyphs PDFs use for list items. */
const BULLET_RE = /^[•◦▪‣●○■–—·]\s*/;
// GFM autolinks: "scheme:", "www." and "user@host" turn into live links unless broken up.
const AUTOLINK_RE = /\b((?:https?|ftp|mailto)):|\b(www)\.|([A-Za-z0-9._%+-])@(?=[A-Za-z0-9-]+\.)/g;

/**
 * Escape every character that could change meaning inside a Markdown line, so document
 * text always renders literally: backslash itself, emphasis/code/link/table/strike
 * punctuation, '<' and '>' (raw HTML / blockquotes), '&' where it would read as an
 * entity, and the ':' / '.' / '@' that would make a URL or e-mail address a live link.
 * '_' between two word characters stays as is (snake_case is not emphasis).
 */
export function escapeMarkdown(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '_') {
      const wordy = i > 0 && ALNUM_RE.test(text[i - 1]) && i + 1 < text.length && ALNUM_RE.test(text[i + 1]);
      out += wordy ? ch : '\\_';
    } else if ('\\`*[]<>|~'.includes(ch)) {
      out += `\\${ch}`;
    } else if (ch === '&' && /^&(?:[a-zA-Z][a-zA-Z0-9]*|#\d+|#[xX][0-9a-fA-F]+);/.test(text.slice(i))) {
      out += '\\&';
    } else {
      out += ch;
    }
  }
  return out.replace(AUTOLINK_RE, (m, scheme, www, user) => (scheme ? `${scheme}\\:` : www ? 'www\\.' : `${user}\\@`));
}

/** Escapes constructs that only matter at the start of a line (headings, lists, rules). */
function escapeLineStart(line: string): string {
  return line
    .replace(/^([#+\-=])/, '\\$1')
    .replace(/^(\d+)([.)])(?=\s|$)/, '$1\\$2');
}

/**
 * Convert PDF to Markdown: headings by relative size, one paragraph per text block with hard
 * line breaks between its PDF lines, bullets as list items, detected tables as pipe tables,
 * every character escaped so nothing from the PDF turns into markup or raw HTML.
 */
export async function pdfToMarkdown(file: File, options: PdfToMarkdownOptions = {}): Promise<string> {
  const { pageRange, preserveFormatting = true, detectHeadings = true } = options;

  const inline = (items: LineItem[], allowMarkers = preserveFormatting): string =>
    styledRuns(items, { formatting: preserveFormatting })
      .map((run) => {
        const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(run.text)!;
        let core = escapeMarkdown(m[2]).replace(/\t/g, ' ');
        if (!core || !allowMarkers) return escapeMarkdown(run.text).replace(/\t/g, ' ');
        // Markers hug the text: "** first**" is not emphasis in CommonMark, " **first**" is.
        if (run.bold && run.italic) core = `***${core}***`;
        else if (run.bold) core = `**${core}**`;
        else if (run.italic) core = `*${core}*`;
        return `${m[1]}${core}${m[3]}`;
      })
      .join('');

  const blockToMarkdown = (block: PageBlock): string => {
    if (block.kind === 'table') {
      const row = (cells: LineItem[][]) => `| ${cells.map((c) => inline(c) || ' ').join(' | ')} |`;
      const [head, ...body] = block.rows;
      return [row(head.cells), `| ${head.cells.map(() => '---').join(' | ')} |`, ...body.map((r) => row(r.cells))].join('\n');
    }
    const { lines, headingLevel } = block.paragraph;
    if (detectHeadings && headingLevel > 0) {
      return `${'#'.repeat(headingLevel)} ${lines.map((l) => inline(l.items, false)).join(' ')}`;
    }
    const texts = lines.map((l) => escapeLineStart(inline(l.items)));
    if (texts.every((t) => BULLET_RE.test(t))) return texts.map((t) => `- ${t.replace(BULLET_RE, '')}`).join('\n');
    // Two trailing spaces = hard line break: keeps one Markdown line per PDF line.
    return texts.map((t, i) => (i < texts.length - 1 ? `${t}  ` : t)).join('\n');
  };

  return withPdfDocument(file, async (pdfDoc) => {
    const pages = await extractPages(pdfDoc, selectPages(pageRange, pdfDoc.numPages), { resolveFonts: preserveFormatting });
    const style = documentStyle(pages);
    const multi = pages.length > 1;

    const parts: string[] = [];
    pages.forEach((page, i) => {
      if (i > 0) parts.push('---');
      if (multi) parts.push(`## Page ${page.pageNumber}`);
      if (page.empty) {
        parts.push('*(No text content found)*');
        return;
      }
      parts.push(...pageBlocks(page, style).map(blockToMarkdown));
    });

    return `${parts.join('\n\n')}\n`;
  });
}

/**
 * Download Markdown file
 */
export function downloadMarkdown(markdown: string, filename: string): void {
  const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename.endsWith('.md') ? filename : `${filename}.md`;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
