/**
 * Stub bookkeeping for the hidden tools. Everything in this file PASSES today.
 *
 * 1. STUB PROOF (libs)   - linearize, color-space, pdfa, pdfx are PURE STUBS: each loads the PDF with
 *    pdf-lib and saves it again; the option (targetSpace / level / profile) is destructured and never
 *    used. ToolView would nevertheless show the green "Done!" card and offer "<name>_linearized.pdf" /
 *    "_colorspace.pdf" / "_pdfa.pdf" / "_pdfx.pdf". The tests pin this down on real bytes.
 * 2. STUB PROOF (wiring) - 11 of the 16 hidden ToolView branches ignore their settings UI
 *    (hard-coded 'STAMP' / 'DOC-' / {} / [] / 'eng' / 'CMYK' / 'B' / 'PDF/X-1a', option buttons
 *    without onClick, a literal "(stub)" placeholder).
 * 3. GUARD               - none of the 16 ids may appear in ToolsPanel.allTools / toolsMeta while its
 *    lib is a stub/broken or its ToolView wiring is placeholder code. This is the test that goes red
 *    if somebody "fixes" the blog 404 (/tools/ocr) by simply listing the tool.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { PDFDocument, PDFName, PDFDict, PDFArray, PDFRawStream, PDFStream, decodePDFRawStream, rgb } from 'pdf-lib';
import { linearizePdf } from '@/app/lib/pdf/linearizePdf';
import { convertColorSpace } from '@/app/lib/pdf/convertColorSpace';
import { convertToPdfa } from '@/app/lib/pdf/pdfaConversion';
import { convertToPdfx } from '@/app/lib/pdf/pdfxConversion';
import { toolsMeta } from '@/app/data/toolsMeta';
import { makeDirtyPdf, toFile, A4 } from '../helpers/fixtures';
import { pageContent, HIDDEN_TOOL_IDS } from './hidden.helpers';

const ROOT = path.resolve(import.meta.dirname, '../..');
const latin1 = (b: Uint8Array) => Buffer.from(b).toString('latin1');

async function rgbPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage(A4);
  page.drawRectangle({ x: 50, y: 600, width: 200, height: 100, color: rgb(1, 0, 0) });
  page.drawText('Red box', { x: 50, y: 560, size: 18, color: rgb(0, 0, 1) });
  return doc.save({ useObjectStreams: false });
}

async function xmp(bytes: Uint8Array): Promise<string> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const ref = doc.catalog.get(PDFName.of('Metadata'));
  if (!ref) return '';
  const stream = doc.context.lookup(ref) as PDFStream;
  const raw = stream instanceof PDFRawStream ? decodePDFRawStream(stream).decode() : (stream as any).getContents();
  return Buffer.from(raw).toString('utf8');
}

async function outputIntents(bytes: Uint8Array): Promise<string[]> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const arr = doc.catalog.lookupMaybe(PDFName.of('OutputIntents'), PDFArray);
  if (!arr) return [];
  return arr.asArray().map((ref) => String((doc.context.lookup(ref) as PDFDict).get(PDFName.of('S'))));
}

/** Does the lib deliver what its tool promises? (false = still a stub) */
const delivers: Record<string, () => Promise<boolean>> = {
  linearize: async () => {
    const out = await linearizePdf(toFile(await rgbPdf(), 'in.pdf'));
    return /\/Linearized\s+1/.test(latin1(out.subarray(0, 2048)));
  },
  'color-space': async () => {
    const out = await convertColorSpace(toFile(await rgbPdf(), 'in.pdf'), { targetSpace: 'CMYK' });
    const content = await pageContent(out, 0);
    return /\b[\d.]+ [\d.]+ [\d.]+ [\d.]+ k\b/.test(content) && !/\b1 0 0 rg\b/.test(content);
  },
  pdfa: async () => {
    const out = await convertToPdfa(toFile(await rgbPdf(), 'in.pdf'), { level: 'B' });
    return /pdfaid:part/.test(await xmp(out)) && (await outputIntents(out)).includes('/GTS_PDFA1');
  },
  pdfx: async () => {
    const out = await convertToPdfx(toFile(await rgbPdf(), 'in.pdf'), { profile: 'PDF/X-4' });
    const doc = await PDFDocument.load(out, { updateMetadata: false });
    const info = doc.context.lookupMaybe(doc.context.trailerInfo.Info, PDFDict);
    return Boolean(info?.has(PDFName.of('GTS_PDFXVersion'))) && (await outputIntents(out)).includes('/GTS_PDFX');
  },
};

function catalogueIds(): Set<string> {
  const src = fs.readFileSync(path.join(ROOT, 'app/components/ToolsPanel.tsx'), 'utf8');
  return new Set([...src.matchAll(/\bid:\s*'([a-z0-9-]+)',\s*title:/g)].map((m) => m[1]));
}

describe('STUB PROOF - the four pure stubs return the document essentially unchanged', () => {
  it('linearize: output has no /Linearized dictionary (first object) - it is a plain pdf-lib re-save', async () => {
    expect(await delivers.linearize()).toBe(false);
  });

  it('color-space: "RGB -> CMYK" leaves the RGB operators (1 0 0 rg) in the content stream and adds no CMYK operator', async () => {
    const out = await convertColorSpace(toFile(await rgbPdf(), 'in.pdf'), { targetSpace: 'CMYK' });
    const content = await pageContent(out, 0);
    expect(content).toMatch(/\b1 0 0 rg\b/);
    expect(content).not.toMatch(/ k\b/);
    expect(await delivers['color-space']()).toBe(false);
  });

  it('color-space: targetSpace "RGB" and "CMYK" produce the same page content (option ignored)', async () => {
    const src = await rgbPdf();
    const a = await pageContent(await convertColorSpace(toFile(src, 'in.pdf'), { targetSpace: 'RGB' }), 0);
    const b = await pageContent(await convertColorSpace(toFile(src, 'in.pdf'), { targetSpace: 'CMYK' }), 0);
    expect(a).toBe(b);
  });

  it('pdfa: no pdfaid XMP, no OutputIntent - and things PDF/A forbids (JavaScript, embedded files) are kept', async () => {
    expect(await delivers.pdfa()).toBe(false);
    const out = await convertToPdfa(toFile(await makeDirtyPdf(), 'dirty.pdf'), { level: 'A' });
    const doc = await PDFDocument.load(out, { updateMetadata: false });
    const names = doc.catalog.lookupMaybe(PDFName.of('Names'), PDFDict);
    expect(names?.has(PDFName.of('JavaScript'))).toBe(true);
    expect(await xmp(out)).not.toMatch(/pdfaid/);
  });

  it('pdfx: no GTS_PDFXVersion, no OutputIntent, no TrimBox; profile option ignored', async () => {
    expect(await delivers.pdfx()).toBe(false);
    const out = await convertToPdfx(toFile(await rgbPdf(), 'in.pdf'), { profile: 'PDF/X-1a' });
    const doc = await PDFDocument.load(out, { updateMetadata: false });
    expect(doc.getPage(0).node.has(PDFName.of('TrimBox'))).toBe(false);
    expect(await pageContent(out, 0)).toMatch(/\b1 0 0 rg\b/); // PDF/X-1a forbids DeviceRGB
  });
});

// ---------------------------------------------------------------------------------------------
// GUARD: every hidden tool may only be listed once (a) its lib delivers and (b) ToolView really
// passes the user's choices instead of the hard-coded placeholders that are there today.
// ---------------------------------------------------------------------------------------------
const toolView = fs.readFileSync(path.join(ROOT, 'app/components/ToolView.tsx'), 'utf8');
const libSrc = (name: string) => fs.readFileSync(path.join(ROOT, 'app/lib/pdf', name), 'utf8');

/** handleProcess branch of a tool: from its `else if (tool.id === '<id>')` to the next branch. */
function processBranch(id: string): string {
  const start = toolView.indexOf(`} else if (tool.id === '${id}') {`);
  if (start < 0) return '';
  const next = toolView.indexOf('} else if (tool.id === ', start + 10);
  return toolView.slice(start, next < 0 ? undefined : next);
}
/** settings JSX block of a tool: from `{tool.id === '<id>' && (` to the next JSX comment. */
function settingsBlock(id: string): string {
  const start = toolView.indexOf(`{tool.id === '${id}' && (`);
  if (start < 0) return '';
  const next = toolView.indexOf('{/*', start + 10);
  return toolView.slice(start, next < 0 ? undefined : next);
}

const placeholderWiring: Record<string, () => boolean> = {
  stamp: () => /text:\s*'STAMP'/.test(processBranch('stamp')) || (settingsBlock('stamp') !== '' && !/onClick=/.test(settingsBlock('stamp'))),
  'bates-numbering': () => /prefix:\s*'DOC-'/.test(processBranch('bates-numbering')),
  'fill-sign': () => /\(stub\)/.test(settingsBlock('fill-sign')),
  'create-form': () => /fields:\s*\[\]/.test(processBranch('create-form')),
  ocr: () => /language:\s*'eng',\s*\/\/ Should come from UI/.test(processBranch('ocr')),
  'searchable-pdf': () => /language:\s*'eng',\s*\/\/ Should come from UI/.test(processBranch('searchable-pdf')),
  metadata: () => /editMetadata\(file,\s*\{\s*\/\/ Metadata should come from UI state\s*\}\)/.test(processBranch('metadata')),
  'color-space': () => /Should come from UI/.test(processBranch('color-space')),
  pdfa: () => /Should come from UI/.test(processBranch('pdfa')),
  pdfx: () => /Should come from UI/.test(processBranch('pdfx')),
  validate: () => settingsBlock('validate') !== '' && !/onClick=/.test(settingsBlock('validate')),
};

const libNotReady: Record<string, () => Promise<boolean> | boolean> = {
  linearize: async () => !(await delivers.linearize()),
  'color-space': async () => !(await delivers['color-space']()),
  pdfa: async () => !(await delivers.pdfa()),
  pdfx: async () => !(await delivers.pdfx()),
  'create-form': () => !/createTextField|createCheckBox|createDropdown/.test(libSrc('createForm.ts')),
  'fill-sign': () => !/getForm\(\)/.test(libSrc('fillSign.ts')),
  // pdfjs pages are 1-based: getPage(pageNumber - 1) drops page 1 and shifts every page size
  ocr: () => /pdfDoc\.getPage\(pageNumber - 1\)/.test(libSrc('ocrPdf.ts')),
  'searchable-pdf': () => /pdfDoc\.getPage\(pageNumber - 1\)/.test(libSrc('ocrPdf.ts')),
  'pdf-statistics': () => /imageCount: 0, \/\/ Would need/.test(libSrc('pdfStatistics.ts')),
  accessibility: () => /hasTags: false, \/\/ Would need/.test(libSrc('accessibilityCheck.ts')),
};

// Verifier note: these two tests PIN TODAY'S STATE (they assert that the placeholder code exists). They are skipped
// automatically once the dead hidden-tool branches are deleted from ToolView (the recommended clean-up); if instead a
// tool gets REAL wiring, drop its id from `placeholderWiring` - the GUARD suite below is the lasting regression test.
const deadBranchesStillPresent = HIDDEN_TOOL_IDS.some((id) => processBranch(id) !== '');

describe('STUB PROOF - ToolView wiring of the hidden tools is placeholder code', () => {
  it.skipIf(!deadBranchesStillPresent)('11 of the 16 hidden tools ignore their settings UI (hard-coded options / buttons without onClick / literal "(stub)")', () => {
    const stillThere = Object.keys(placeholderWiring).filter((id) => processBranch(id) !== '' || settingsBlock(id) !== '');
    const placeholders = stillThere.filter((id) => placeholderWiring[id]());
    expect(placeholders.sort()).toEqual(stillThere.sort());
  });

  it.skipIf(processBranch('pdfa') === '' || processBranch('pdfx') === '')('UI highlights "PDF/A-2b" and "PDF/X-4" as selected while the code passes level "B" and profile "PDF/X-1a"', () => {
    expect(toolView).toMatch(/l === 'PDF\/A-2b' \? 'bg-primary-500\/20/);
    expect(toolView).toMatch(/p === 'PDF\/X-4' \? 'bg-primary-500\/20/);
    expect(processBranch('pdfa')).toMatch(/level: 'B'/);
    expect(processBranch('pdfx')).toMatch(/profile: 'PDF\/X-1a'/);
  });
});

describe('GUARD - a hidden tool must not be listed in the public catalogue while it is a stub / placeholder', () => {
  for (const id of HIDDEN_TOOL_IDS) {
    it(`${id}: not listed in ToolsPanel.allTools / toolsMeta unless lib + ToolView wiring are real`, async () => {
      const listed = catalogueIds().has(id) || id in toolsMeta;
      const notReady = Boolean(placeholderWiring[id]?.()) || Boolean(await libNotReady[id]?.());
      expect({ id, fakeToolShipped: listed && notReady }).toEqual({ id, fakeToolShipped: false });
    });
  }
});
