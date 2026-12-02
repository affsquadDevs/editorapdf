/**
 * Report tools of the hidden group (compare, pdf-statistics, accessibility, validate).
 *
 * ToolView.handleDownload (app/components/ToolView.tsx ~3019-3029) builds
 *   `${baseName}_${tool.id}.json`
 * and hands it to downloadText() from app/lib/pdf/pdfToText.ts, which force-appends ".txt" to every
 * name that does not already end in ".txt" and always uses the MIME type text/plain.
 * Result: the user would get "contract_compare.json.txt". (The report is also never rendered on
 * screen - `processedText` is only written, guarded and downloaded - although the steps promise
 * "View page count, word count, ..." / "Review accessibility issues"; not asserted here because any
 * static check would be tied to today's variable names.)
 *
 * The tools are unreachable today, so this only matters once one of them is listed.
 * Minimal DOM stub: downloadText only needs document.createElement('a') + body.append/removeChild.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { downloadText } from '@/app/lib/pdf/pdfToText';

const ROOT = path.resolve(import.meta.dirname, '../..');
const toolView = fs.readFileSync(path.join(ROOT, 'app/components/ToolView.tsx'), 'utf8');

interface FakeLink {
  href: string;
  download: string;
  style: Record<string, string>;
  click: () => void;
}

let clicked: FakeLink[] = [];
const g = globalThis as any;
let savedDocument: unknown;

beforeEach(() => {
  clicked = [];
  savedDocument = g.document;
  g.document = {
    createElement: () => {
      const link: FakeLink = { href: '', download: '', style: {}, click: () => clicked.push(link) };
      return link;
    },
    body: { appendChild: () => {}, removeChild: () => {} },
  };
});

afterEach(() => {
  g.document = savedDocument;
});

describe('hidden report tools - download file name', () => {
  const reportBranch = () => {
    const start = toolView.indexOf("} else if (tool.id === 'compare' || tool.id === 'pdf-statistics' || tool.id === 'accessibility' || tool.id === 'validate') {");
    return start < 0 ? '' : toolView.slice(start, start + 900);
  };

  it('control: a ".txt" name is kept as is', () => {
    downloadText('hello', 'notes.txt');
    expect(clicked.map((l) => l.download)).toEqual(['notes.txt']);
  });

  // Fix-agnostic: passes when downloadText stops force-appending ".txt" OR when ToolView stops sending the
  // ".json" report through downloadText (e.g. uses a dedicated JSON/report download helper).
  it('BUG file name: the JSON report of compare / pdf-statistics / accessibility / validate is not saved as "<name>_<tool>.json.txt"', () => {
    const viaDownloadText = /downloadText\(processedText, `\$\{baseName\}_\$\{tool\.id\}\$\{extension\}`\)/.test(reportBranch());
    downloadText('{"identical":true}', 'contract_compare.json');
    const mangled = clicked[0]?.download === 'contract_compare.json.txt';
    expect({ reportGetsDoubleExtension: viaDownloadText && mangled }).toEqual({ reportGetsDoubleExtension: false });
  });
});
