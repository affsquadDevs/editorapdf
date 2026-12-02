/**
 * Extra fixtures for the organize-c group (split-by-size, split-by-bookmarks).
 * Not a test file (no .test.ts suffix) - only imported by the organize-c e2e tests.
 */
import sharp from 'sharp';
import {
  PDFDocument,
  PDFName,
  PDFString,
  PDFHexString,
  PDFNumber,
  PDFDict,
  PDFRef,
  StandardFonts,
} from 'pdf-lib';
import type { Browser } from 'playwright-core';
import { makePdfDoc } from '../helpers/fixtures';
import { ToolSession } from '../helpers/browser';

/**
 * ToolSession.open waits for "networkidle" with a 30 s budget; when several audit suites hammer the
 * same server that occasionally times out. Retry a few times so such hiccups do not look like bugs.
 */
export async function openTool(browser: Browser, toolId: string, attempts = 4): Promise<ToolSession> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await ToolSession.open(browser, toolId);
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr;
}

function noise(length: number, seed: number): Buffer {
  const buf = Buffer.alloc(length);
  let s = seed >>> 0 || 1;
  for (let i = 0; i < length; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    buf[i] = s >>> 24;
  }
  return buf;
}

/** Every page carries its own incompressible image of ~`kb` KB, label "Page N" (or `${prefix}N`). */
export async function makeHeavyPdf(pageKb: number[], prefix = 'Page '): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pageKb.length; i++) {
    const page = doc.addPage([595.28, 841.89]);
    page.drawText(`${prefix}${i + 1}`, { x: 50, y: 760, size: 24, font });
    const side = Math.max(8, Math.round(Math.sqrt((pageKb[i] * 1024) / 3)));
    const png = await sharp(noise(side * side * 3, i + 1), { raw: { width: side, height: side, channels: 3 } })
      .png({ compressionLevel: 0 })
      .toBuffer();
    const img = await doc.embedPng(png);
    page.drawImage(img, { x: 50, y: 300, width: 200, height: 200 });
  }
  return doc.save();
}

/**
 * A structurally valid PDF whose trailer announces encryption. pdf-lib refuses such files exactly
 * like really encrypted ones (it only looks at the trailer /Encrypt entry).
 */
export async function makeEncryptFlaggedPdf(pages = 3): Promise<Uint8Array> {
  const doc = await makePdfDoc({ pages });
  const bytes = await doc.save({ useObjectStreams: false });
  const text = Buffer.from(bytes).toString('latin1');
  const idx = text.lastIndexOf('trailer');
  if (idx < 0) throw new Error('fixture: classic trailer not found');
  const open = text.indexOf('<<', idx);
  const o = 'ab'.repeat(32);
  const patched =
    text.slice(0, open + 2) +
    `\n/Encrypt << /Filter /Standard /V 1 /R 2 /Length 40 /P -44 /O <${o}> /U <${o}> >>` +
    text.slice(open + 2);
  return new Uint8Array(Buffer.from(patched, 'latin1'));
}

export type RawItem = {
  title: string;
  pageIndex?: number;
  uri?: string;
};

/** Flat outline where an entry may be a web link (/A /URI) instead of a page destination. */
export async function makeRawOutlinePdf(items: RawItem[], pages: number): Promise<Uint8Array> {
  const doc = await makePdfDoc({ pages });
  const ctx = doc.context;
  const pageRefs = doc.getPages().map((p) => p.ref);
  const outlinesRef = ctx.nextRef();
  const refs: PDFRef[] = items.map(() => ctx.nextRef());
  items.forEach((item, i) => {
    const dict = ctx.obj({}) as PDFDict;
    dict.set(PDFName.of('Title'), PDFHexString.fromText(item.title));
    dict.set(PDFName.of('Parent'), outlinesRef);
    if (item.uri) {
      dict.set(PDFName.of('A'), ctx.obj({ Type: 'Action', S: 'URI', URI: PDFString.of(item.uri) }));
    } else {
      dict.set(PDFName.of('Dest'), ctx.obj([pageRefs[item.pageIndex ?? 0], PDFName.of('Fit')]));
    }
    if (i > 0) dict.set(PDFName.of('Prev'), refs[i - 1]);
    if (i < items.length - 1) dict.set(PDFName.of('Next'), refs[i + 1]);
    ctx.assign(refs[i], dict);
  });
  const outlines = ctx.obj({}) as PDFDict;
  outlines.set(PDFName.of('Type'), PDFName.of('Outlines'));
  outlines.set(PDFName.of('First'), refs[0]);
  outlines.set(PDFName.of('Last'), refs[refs.length - 1]);
  outlines.set(PDFName.of('Count'), PDFNumber.of(items.length));
  ctx.assign(outlinesRef, outlines);
  doc.catalog.set(PDFName.of('Outlines'), outlinesRef);
  return doc.save();
}
