/**
 * Adversarial-verifier additions for group enhance-a (compress, optimize-images, remove-images).
 * Tests named "BUG…" fail on the audited build and describe the DESIRED behaviour; the others are
 * guards that pass today and must keep passing after the fixes.
 */
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PDFDocument, PDFRawStream, StandardFonts } from 'pdf-lib';
import { compressPdf } from '@/app/lib/pdf/compressPdf';
import { removeImages } from '@/app/lib/pdf/removeImages';
import { makePdf, toFile, pageTexts } from '../helpers/fixtures';
import {
  ENC_OWNER_ONLY_B64,
  ENC_TEXT,
  b64ToBytes,
  photoJpeg,
  makePhotoPdf,
  makeSharedResourcesPdf,
  makeFormXObjectPdf,
  findPdftoppm,
  pageImages,
  danglingDoOperators,
} from './enhance-a.fixtures';

describe('pdf-lib fact behind the optimize-images no-op', () => {
  it('embedJpg() is lazy: context.lookup(image.ref) is undefined until embed()/flush()/save()', async () => {
    const doc = await PDFDocument.create();
    const img = await doc.embedJpg(await photoJpeg(64, 48, 80));
    expect(doc.context.lookup(img.ref)).toBeUndefined();
    await img.embed();
    expect(doc.context.lookup(img.ref)).toBeInstanceOf(PDFRawStream);
  });
});

describe('compressPdf - owner-password PDF, every level', () => {
  // Audited build: low -> still readable, medium/high -> "PasswordException: No password given".
  for (const level of ['low', 'medium', 'high'] as const) {
    it(`${level === 'low' ? '' : 'BUG: '}[${level}] either refuses with a password message or returns a PDF that still opens`, async () => {
      const input = b64ToBytes(ENC_OWNER_ONLY_B64);
      let out: Uint8Array;
      try {
        out = await compressPdf(toFile(input, 'r.pdf'), { quality: level, removeMetadata: level === 'high' });
      } catch (e) {
        expect(String(e instanceof Error ? e.message : e)).toMatch(/password|protected|encrypted/i);
        expect(String(e instanceof Error ? e.message : e)).not.toMatch(/PDFDocument\.load|ignoreEncryption/);
        return;
      }
      await expect(pageTexts(out)).resolves.toEqual([ENC_TEXT]);
    });
  }
});

describe('compressPdf - classic-xref input (Chrome "Save as PDF", older generators)', () => {
  it('medium really shrinks it (object streams) and low does not inflate it', async () => {
    const base = await makePdf({ pages: 30, lines: Array.from({ length: 30 }, (_, i) => `Line number ${i} text`) });
    const classic = await (await PDFDocument.load(base)).save({ useObjectStreams: false });
    const low = await compressPdf(toFile(classic, 'a.pdf'), { quality: 'low' });
    const med = await compressPdf(toFile(classic, 'a.pdf'), { quality: 'medium' });
    expect(med.length, `classic ${classic.length} -> medium ${med.length}`).toBeLessThan(classic.length * 0.8);
    expect(low.length, `classic ${classic.length} -> low ${low.length}`).toBeLessThanOrEqual(classic.length);
    expect(await pageTexts(med)).toHaveLength(30);
  });
});

describe('removeImages - one image object used by two pages (per-page resources)', () => {
  it('guard for the "delete the image objects" fix: both pages are cleaned, nothing dangles, text stays', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const img = await doc.embedJpg(await photoJpeg(200, 100, 80));
    for (let i = 0; i < 2; i++) {
      const p = doc.addPage([400, 300]);
      p.drawText(`Shared image page ${i + 1}`, { x: 20, y: 260, size: 16, font });
      p.drawImage(img, { x: 20, y: 50, width: 200, height: 100 });
    }
    const out = await removeImages(toFile(await doc.save(), 'a.pdf'));
    expect((await pageImages(out)).map((p) => p.length)).toEqual([0, 0]);
    expect(await danglingDoOperators(out)).toEqual([[], []]);
    expect(await pageTexts(out)).toEqual(['Shared image page 1', 'Shared image page 2']);
  });
});

describe('removeImages - privacy', () => {
  it('BUG: the "removed" JPEGs can be carved out of the output with a plain byte scan (FF D8 FF)', async () => {
    const input = await makePhotoPdf({ pages: 2, px: [1200, 900] });
    const out = await removeImages(toFile(input, 'a.pdf'));
    let soi = 0;
    for (let i = 0; i < out.length - 2; i++) if (out[i] === 0xff && out[i + 1] === 0xd8 && out[i + 2] === 0xff) soi++;
    expect(soi, `JPEG start markers left in a ${out.length} B "text-only" file (input ${input.length} B)`).toBe(0);
  });
});

describe('removeImages - output must be structurally clean for a strict renderer (poppler)', () => {
  const bin = findPdftoppm();
  const render = (bytes: Uint8Array): string => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'enhance-a-verify-'));
    try {
      const p = path.join(dir, 'in.pdf');
      fs.writeFileSync(p, bytes);
      const r = spawnSync(bin!, ['-r', '36', '-png', p, path.join(dir, 'out')], { encoding: 'utf8' });
      return r.stderr;
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };

  // Audited build: "Syntax Error: XObject 'Image-…' is unknown" (page still renders, text kept).
  it.skipIf(!bin)('BUG: shared /Resources output renders without syntax errors', async () => {
    const out = await removeImages(toFile(await makeSharedResourcesPdf(false), 's.pdf'));
    expect(render(out)).not.toMatch(/Syntax Error/);
  });

  // Audited build: "Syntax Error: XObject subtype is missing or wrong type" and the form's content is NOT painted.
  it.skipIf(!bin)('BUG: Form-XObject output renders without syntax errors', async () => {
    const out = await removeImages(toFile(await makeFormXObjectPdf(false), 'f.pdf'));
    expect(render(out)).not.toMatch(/Syntax Error/);
  });
});

/* ---- second verifier pass: feasibility of the suggested fixes ------------------------------- */

import { PDFArray, PDFDict, PDFName, PDFRef, PDFStream, type PDFContext, type PDFObject } from 'pdf-lib';
import { makeImageStampAnnotationPdf, makeSMaskJpegPdf, imageStreamsInFile } from './enhance-a.fixtures';

/** Generic mark-and-sweep over a pdf-lib context: deletes every indirect object not reachable from the trailer. */
function sweepUnreachable(context: PDFContext): number {
  const seen = new Set<string>();
  const stack: PDFObject[] = [];
  const t = context.trailerInfo;
  for (const root of [t.Root, t.Info, t.Encrypt, t.ID]) if (root) stack.push(root);
  while (stack.length) {
    const o = stack.pop()!;
    if (o instanceof PDFRef) {
      if (seen.has(o.tag)) continue;
      seen.add(o.tag);
      const target = context.lookup(o);
      if (target) stack.push(target);
    } else if (o instanceof PDFDict) {
      for (const [, v] of o.entries()) stack.push(v);
    } else if (o instanceof PDFArray) {
      for (const v of o.asArray()) stack.push(v);
    } else if (o instanceof PDFStream) {
      stack.push(o.dict);
    }
  }
  let deleted = 0;
  for (const [ref] of context.enumerateIndirectObjects()) {
    if (!seen.has(ref.tag)) {
      context.delete(ref);
      deleted++;
    }
  }
  return deleted;
}

describe('fix feasibility: a reachability sweep after un-linking really removes the image bytes (remove-images privacy finding)', () => {
  it('current removeImages output + sweep => no image streams, no JPEG markers, tiny file, text intact', async () => {
    const input = await makePhotoPdf({ pages: 2, px: [1200, 900] });
    const unlinked = await removeImages(toFile(input, 'a.pdf'));
    const doc = await PDFDocument.load(unlinked);
    expect(sweepUnreachable(doc.context)).toBeGreaterThanOrEqual(2);
    const out = await doc.save();
    expect(await imageStreamsInFile(out)).toEqual([]);
    expect(out.length).toBeLessThan(input.length * 0.05);
    expect(await pageTexts(out)).toEqual(['Photo page 1', 'Photo page 2']);
  });

  it('sweep also takes the /SMask of a removed image with it', async () => {
    const doc = await PDFDocument.load(await removeImages(toFile(await makeSMaskJpegPdf([400, 300]), 's.pdf')));
    sweepUnreachable(doc.context);
    const out = await doc.save();
    expect(await imageStreamsInFile(out)).toEqual([]);
    expect(await pageTexts(out)).toEqual(['Soft mask page']);
  });

  it('PITFALL: blindly context.delete()-ing every image stream breaks annotation appearances that still reference them; the sweep does not', async () => {
    // The auditor's primary suggestion is `context.delete(imageRef)` for each removed XObject entry. An image that is
    // ALSO used by an annotation appearance stream (not handled by the tool today) would then dangle. The sweep keeps it.
    const doc = await PDFDocument.load(await removeImages(toFile(await makeImageStampAnnotationPdf(), 'st.pdf')));
    sweepUnreachable(doc.context);
    const out = await doc.save();
    const re = await PDFDocument.load(out);
    const annot = re.getPage(0).node.Annots()!.lookup(0, PDFDict);
    const ap = annot.lookup(PDFName.of('AP'), PDFDict).lookup(PDFName.of('N'), PDFStream);
    const xo = ap.dict.lookup(PDFName.of('Resources'), PDFDict).lookup(PDFName.of('XObject'), PDFDict);
    expect(xo.lookup(PDFName.of('Im0'))).toBeInstanceOf(PDFStream); // still resolvable => appearance not broken
  });
});

describe('compressPdf - owner-password PDF in a second, independent viewer (poppler)', () => {
  const bin = findPdftoppm();
  const pdftotext = bin ? bin.replace(/pdftoppm$/, 'pdftotext') : null;
  const textOf = (bytes: Uint8Array): { stdout: string; stderr: string; status: number | null } => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'enhance-a-verify-'));
    try {
      const p = path.join(dir, 'in.pdf');
      fs.writeFileSync(p, bytes);
      const r = spawnSync(pdftotext!, [p, '-'], { encoding: 'utf8' });
      return { stdout: r.stdout, stderr: r.stderr, status: r.status };
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };

  it.skipIf(!pdftotext || !fs.existsSync(pdftotext))('BUG: input is readable by poppler, the "medium" output is not', async () => {
    const input = b64ToBytes(ENC_OWNER_ONLY_B64);
    expect(textOf(input).stdout).toContain(ENC_TEXT);
    let out: Uint8Array;
    try {
      out = await compressPdf(toFile(input, 'r.pdf'), { quality: 'medium' });
    } catch {
      return; // refusing is fine
    }
    const r = textOf(out);
    expect(r.stdout, `pdftotext exit ${r.status}, stderr: ${r.stderr.slice(0, 300)}`).toContain(ENC_TEXT);
  });
});
