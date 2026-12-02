/**
 * Verifier addition (group "enhance-d"): fix pitfall for the blend-mode overlay approach.
 *
 * A page whose transparency group is declared as /Group << /S /Transparency /CS /DeviceCMYK >>
 * (normal for InDesign / Illustrator / print-shop PDFs) is blended in CMYK by spec-compliant
 * renderers. pdf.js and poppler ignore the group colour space, but Apple Quartz (Preview, Safari,
 * iOS, Quick Look) honours it. Measured with `sips` on the auditor's reference implementation:
 *
 *   invert  (/BM /Difference, white): K-black [26,25,25] -> [46,48,48] on a [0,1,0] background,
 *            i.e. black text becomes INVISIBLE, cyan -> [24,0,0], red -> [0,9,20]: an all-black page;
 *   gray    (/BM /Saturation, white): cyan -> [173,163,155], red -> [115,103,97] (tinted, chroma 18).
 *
 * Replacing the page group by << /Type /Group /S /Transparency /CS /DeviceRGB >> fixes both
 * (K-black -> [229,230,230], red -> [77,77,77]).
 *
 * Two layers of assertions:
 *  1. structural (every platform): when the output uses blend-mode ExtGStates, no page may keep a
 *     non-RGB transparency-group colour space;
 *  2. behavioural (macOS only, needs /usr/bin/sips): render page 1 with Quartz and look at the pixels.
 *     This one is implementation-agnostic (a raster implementation passes it as well).
 * Both auto-skip when the lib needs browser-only APIs (runInNode returns null).
 */
import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { PDFDict, PDFDocument, PDFName, StandardFonts, cmyk, rgb } from 'pdf-lib';
import { grayscalePdf } from '@/app/lib/pdf/grayscalePdf';
import { invertColors } from '@/app/lib/pdf/invertColors';
import { toFile } from '../helpers/fixtures';
import { pageBlendModes, runInNode } from './enhance-d.helpers';

type RGB = [number, number, number];
const SIPS = '/usr/bin/sips';
const hasQuartz = process.platform === 'darwin' && fs.existsSync(SIPS);
const luma = ([r, g, b]: RGB) => 0.299 * r + 0.587 * g + 0.114 * b;
const chroma = ([r, g, b]: RGB) => Math.max(r, g, b) - Math.min(r, g, b);

/** 400x300 page, CMYK transparency group, K-only black block + text, CMYK cyan, RGB red. */
async function makeCmykGroupPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([400, 300]);
  page.drawRectangle({ x: 20, y: 200, width: 80, height: 80, color: cmyk(0, 0, 0, 1) });
  page.drawRectangle({ x: 120, y: 200, width: 80, height: 80, color: cmyk(1, 0, 0, 0) });
  page.drawRectangle({ x: 220, y: 200, width: 80, height: 80, color: rgb(1, 0, 0) });
  page.drawText('K black text', { x: 20, y: 100, size: 40, font, color: cmyk(0, 0, 0, 1) });
  page.node.set(PDFName.of('Group'), doc.context.obj({ Type: 'Group', S: 'Transparency', CS: 'DeviceCMYK' }));
  return doc.save();
}

const POINTS = { background: [390, 10], kBlack: [60, 240], cyan: [160, 240], red: [260, 240] } as const;

/** Rasterise page 1 with Apple Quartz and sample the fixture regions (PDF points, bottom-left origin). */
async function quartzSamples(bytes: Uint8Array): Promise<Record<keyof typeof POINTS, RGB>> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'enhance-d-quartz-'));
  try {
    const pdf = path.join(dir, 'in.pdf');
    const png = path.join(dir, 'out.png');
    fs.writeFileSync(pdf, bytes);
    execFileSync(SIPS, ['-s', 'format', 'png', pdf, '--out', png], { stdio: 'ignore' });
    const { data, info } = await sharp(png).flatten({ background: '#ffffff' }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const sx = info.width / 400;
    const sy = info.height / 300;
    const at = (x: number, y: number): RGB => {
      const xi = Math.min(info.width - 1, Math.round(x * sx));
      const yi = Math.min(info.height - 1, Math.round(info.height - y * sy));
      const o = (yi * info.width + xi) * 3;
      return [data[o], data[o + 1], data[o + 2]];
    };
    return Object.fromEntries(Object.entries(POINTS).map(([k, [x, y]]) => [k, at(x, y)])) as Record<keyof typeof POINTS, RGB>;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function groupColorSpace(doc: PDFDocument, index: number): string | null {
  const group = doc.getPage(index).node.lookupMaybe(PDFName.of('Group'), PDFDict);
  const cs = group?.lookup(PDFName.of('CS'));
  return cs ? String(cs) : null;
}

describe('enhance-d fix pitfall: page with a /DeviceCMYK transparency group', () => {
  it('structural: blend-mode overlays must not be left to blend in a CMYK page group', async (ctx) => {
    const input = await makeCmykGroupPdf();
    for (const [name, run] of [
      ['grayscale', () => grayscalePdf(toFile(input, 'cmyk-group.pdf'))],
      ['invert-colors', () => invertColors(toFile(input, 'cmyk-group.pdf'))],
    ] as const) {
      const out = await runInNode(run);
      if (out === null) return ctx.skip();
      const after = await PDFDocument.load(out);
      if (pageBlendModes(after, 0).length === 0) continue; // not an overlay implementation (or still the stub)
      expect(groupColorSpace(after, 0), `${name}: page group colour space`).not.toBe('/DeviceCMYK');
      expect(groupColorSpace(after, 0), `${name}: page needs an explicit RGB transparency group`).toMatch(/RGB/);
    }
  });

  it.skipIf(!hasQuartz)('inverted K-black text must be LIGHT on a DARK page', async (ctx) => {
    const out = await runInNode(async () => invertColors(toFile(await makeCmykGroupPdf(), 'cmyk-group.pdf')));
    if (out === null) return ctx.skip();
    const px = await quartzSamples(out);
    // eslint-disable-next-line no-console
    console.log('[invert-colors] Quartz, CMYK page group:', JSON.stringify(px));
    expect(luma(px.background), `background ${JSON.stringify(px.background)}`).toBeLessThan(60);
    expect(luma(px.kBlack), `K-black is ${JSON.stringify(px.kBlack)}: invisible on the dark page`).toBeGreaterThan(150);
  });

  it.skipIf(!hasQuartz)('grayscale output is neutral gray, content still visible', async (ctx) => {
    const out = await runInNode(async () => grayscalePdf(toFile(await makeCmykGroupPdf(), 'cmyk-group.pdf')));
    if (out === null) return ctx.skip();
    const px = await quartzSamples(out);
    // eslint-disable-next-line no-console
    console.log('[grayscale] Quartz, CMYK page group:', JSON.stringify(px));
    for (const [k, p] of Object.entries(px)) expect(chroma(p), `${k} = ${JSON.stringify(p)}`).toBeLessThanOrEqual(12);
    expect(luma(px.background)).toBeGreaterThan(240);
    expect(luma(px.kBlack)).toBeLessThan(80);
    expect(luma(px.cyan)).toBeLessThan(240);
    expect(luma(px.red)).toBeLessThan(240);
  });
});
