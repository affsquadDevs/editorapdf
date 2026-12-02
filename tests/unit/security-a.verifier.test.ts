/**
 * Adversarial-verifier checks for the security-a group (sign + certificate).
 *
 *  - "REFERENCE" tests pass today. They prove that the fixes suggested in the audit are correct / feasible with
 *    the dependencies that are already installed (pdf-lib, node-forge), so the BUG regression tests in
 *    sign.test.ts / certificate.test.ts CAN go green.
 *  - "BUG" tests fail today and must pass after the fix phase.
 */
import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import forge from 'node-forge';
import {
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFHexString,
  PDFString,
  PDFArray,
  PDFPage,
  degrees,
  StandardFonts,
} from 'pdf-lib';
import { signPdf } from '@/app/lib/pdf/signPdf';
import { cropPages } from '@/app/lib/pdf/cropPages';
import { certificateSignPdf } from '@/app/lib/pdf/certificateSignPdf';
import { makePdf, makeOffsetBoxPdf, makePng, toFile, A4 } from '../helpers/fixtures';
import {
  findSignature,
  viewerNormalized,
  pngDataUrl,
  makeP12,
  inspectPdfSignature,
  verifyCmsWithOpenssl,
} from './security-a.shared';

// ---------------------------------------------------------------------------------------------------------------
// sign
// ---------------------------------------------------------------------------------------------------------------

/**
 * Reference implementation of the mapping proposed in the audit: viewer-normalised (x, y) -> user space, taking
 * CropBox origin and /Rotate into account, plus the bottom-left origin pdf-lib needs so that a w x h box drawn with
 * `rotate: degrees(rot)` stays centred on the clicked point and reads upright in a viewer.
 */
function referencePlacement(page: PDFPage, x: number, y: number, w: number, h: number) {
  const rot = ((page.getRotation().angle % 360) + 360) % 360;
  const box = page.getCropBox();
  const swap = rot === 90 || rot === 270;
  const vw = swap ? box.height : box.width;
  const vh = swap ? box.width : box.height;
  const u = x * vw;
  const v = y * vh;
  let cx: number;
  let cy: number;
  switch (rot) {
    case 90: cx = box.x + v; cy = box.y + u; break;
    case 180: cx = box.x + box.width - u; cy = box.y + v; break;
    case 270: cx = box.x + box.width - v; cy = box.y + box.height - u; break;
    default: cx = box.x + u; cy = box.y + box.height - v;
  }
  const th = (rot * Math.PI) / 180;
  const right = { x: Math.cos(th), y: Math.sin(th) };
  const up = { x: -Math.sin(th), y: Math.cos(th) };
  return {
    rot,
    x: cx - (right.x * w) / 2 - (up.x * h) / 2,
    y: cy - (right.y * w) / 2 - (up.y * h) / 2,
  };
}

describe('sign - REFERENCE: the coordinate mapping suggested in the audit is correct', () => {
  const target = { x: 0.25, y: 0.2 };
  const cases: Array<[string, () => Promise<Uint8Array>]> = [
    ['Rotate 0', () => makePdf({ pages: 1 })],
    ['Rotate 90', () => makePdf({ pages: 1, rotations: [90] })],
    ['Rotate 180', () => makePdf({ pages: 1, rotations: [180] })],
    ['Rotate 270', () => makePdf({ pages: 1, rotations: [270] })],
    ['offset MediaBox + CropBox', () => makeOffsetBoxPdf()],
    ['offset MediaBox + CropBox + Rotate 90', async () => {
      const doc = await PDFDocument.load(await makeOffsetBoxPdf());
      doc.getPage(0).setRotation(degrees(90));
      return doc.save();
    }],
  ];
  for (const [name, make] of cases) {
    it(`${name}: image lands on the clicked viewer point and is upright`, async () => {
      const doc = await PDFDocument.load(await make());
      const page = doc.getPage(0);
      const img = await doc.embedPng(await makePng(800, 300));
      const place = referencePlacement(page, target.x, target.y, 200, 75);
      page.drawImage(img, { x: place.x, y: place.y, width: 200, height: 75, rotate: degrees(place.rot) });
      const out = await doc.save();
      const box = await findSignature(out, 0);
      const seen = await viewerNormalized(out, 0, box!);
      expect({ x: +seen.x.toFixed(2), y: +seen.y.toFixed(2) }).toEqual(target);
      expect(seen.right.x).toBeCloseTo(1, 2);
      expect(seen.up.y).toBeCloseTo(-1, 2);
    });
  }
});

describe('sign - reachability of the CropBox bug inside the product itself', () => {
  it('a PDF cropped with EditoraPDF\'s own Crop tool (cropPages only sets /CropBox) is signed where the preview showed', async () => {
    const cropped = await cropPages(toFile(await makePdf({ pages: 1 }), 'in.pdf'), {
      margins: { top: 100, right: 100, bottom: 100, left: 100 },
    });
    const target = { x: 0.25, y: 0.2 };
    const out = await signPdf(toFile(cropped, 'cropped.pdf'), {
      signatureType: 'draw',
      signatureData: pngDataUrl(await makePng(800, 300)),
      pageNumber: 1,
      ...target,
      width: 120,
      height: 45,
    });
    const box = await findSignature(out, 0);
    const seen = await viewerNormalized(out, 0, box!);
    expect({ x: +seen.x.toFixed(2), y: +seen.y.toFixed(2) }).toEqual(target);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// certificate
// ---------------------------------------------------------------------------------------------------------------

function u8ToBinary(bytes: Uint8Array): string {
  let s = '';
  const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) s += String.fromCharCode(...bytes.subarray(i, i + CH));
  return s;
}

function openP12(p12: Uint8Array, password: string) {
  const asn1 = forge.asn1.fromDer(forge.util.createBuffer(u8ToBinary(p12)));
  const container = forge.pkcs12.pkcs12FromAsn1(asn1, false, password);
  const keyBags = [
    ...(container.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[forge.pki.oids.pkcs8ShroudedKeyBag] ?? []),
    ...(container.getBags({ bagType: forge.pki.oids.keyBag })[forge.pki.oids.keyBag] ?? []),
  ];
  const certBags = container.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag] ?? [];
  return { key: keyBags[0]?.key ?? null, certs: certBags.map((b) => b.cert!).filter(Boolean) };
}

const SIG_BYTES = 16384;

/** Minimal reference of "real signing" with what is installed: pdf-lib placeholder + node-forge detached PKCS#7. */
async function referenceSign(pdf: Uint8Array, p12: Uint8Array, password: string, reason: string): Promise<Uint8Array> {
  const { key, certs } = openP12(p12, password);
  if (!key || certs.length === 0) throw new Error('no key / certificate in container');

  const doc = await PDFDocument.load(pdf);
  const ctx = doc.context;
  const page = doc.getPage(0);
  const byteRange = PDFArray.withContext(ctx);
  byteRange.push(PDFNumber.of(0));
  for (let i = 0; i < 3; i++) byteRange.push(PDFName.of('**********'));
  const sigRef = ctx.register(
    ctx.obj({
      Type: 'Sig',
      Filter: 'Adobe.PPKLite',
      SubFilter: 'adbe.pkcs7.detached',
      ByteRange: byteRange,
      Contents: PDFHexString.of('0'.repeat(SIG_BYTES * 2)),
      Reason: PDFHexString.fromText(reason), // full Unicode - no WinAnsi problem here
      M: PDFString.fromDate(new Date()),
    }),
  );
  const widgetRef = ctx.register(
    ctx.obj({ Type: 'Annot', Subtype: 'Widget', FT: 'Sig', Rect: [0, 0, 0, 0], V: sigRef, T: PDFString.of('Signature1'), F: 4, P: page.ref }),
  );
  page.node.addAnnot(widgetRef);
  doc.catalog.set(PDFName.of('AcroForm'), ctx.obj({ SigFlags: 3, Fields: [widgetRef] }));

  const saved = await doc.save({ useObjectStreams: false });
  let raw = Buffer.from(saved).toString('latin1');
  const brMatch = /\/ByteRange\s*\[\s*0\s+\/\*{10}\s+\/\*{10}\s+\/\*{10}\s*\]/.exec(raw)!;
  const contentsStart = raw.indexOf('<' + '0'.repeat(SIG_BYTES * 2) + '>');
  const contentsEnd = contentsStart + SIG_BYTES * 2 + 2;
  const actual = `/ByteRange [0 ${contentsStart} ${contentsEnd} ${raw.length - contentsEnd}]`;
  raw = raw.slice(0, brMatch.index) + actual.padEnd(brMatch[0].length, ' ') + raw.slice(brMatch.index + brMatch[0].length);
  expect(actual.length).toBeLessThanOrEqual(brMatch[0].length);

  const p7 = forge.pkcs7.createSignedData();
  p7.content = forge.util.createBuffer(raw.slice(0, contentsStart) + raw.slice(contentsEnd));
  certs.forEach((c) => p7.addCertificate(c));
  p7.addSigner({
    key: key as forge.pki.rsa.PrivateKey,
    certificate: certs[0],
    digestAlgorithm: forge.pki.oids.sha256,
    authenticatedAttributes: [
      { type: forge.pki.oids.contentType, value: forge.pki.oids.data },
      { type: forge.pki.oids.messageDigest },
      { type: forge.pki.oids.signingTime, value: new Date() as any },
    ],
  });
  p7.sign({ detached: true });
  const der = forge.asn1.toDer(p7.toAsn1()).getBytes();
  if (der.length > SIG_BYTES) throw new Error('signature does not fit the placeholder');
  const hex = Buffer.from(der, 'latin1').toString('hex').padEnd(SIG_BYTES * 2, '0');
  raw = raw.slice(0, contentsStart + 1) + hex + raw.slice(contentsEnd - 1);
  return new Uint8Array(Buffer.from(raw, 'latin1'));
}

function opensslP12(args: string[], password: string, keyArgs: string[]): Uint8Array {
  const dir = mkdtempSync(path.join(tmpdir(), 'security-a-verifier-'));
  try {
    const key = path.join(dir, 'k.pem');
    const cert = path.join(dir, 'c.pem');
    const out = path.join(dir, 'id.p12');
    execFileSync('openssl', ['req', '-x509', ...keyArgs, '-nodes', '-keyout', key, '-out', cert, '-days', '3', '-subj', '/CN=Verifier'], { stdio: 'pipe' });
    execFileSync('openssl', ['pkcs12', '-export', '-inkey', key, '-in', cert, '-out', out, ...args, '-passout', `pass:${password}`], { stdio: 'pipe' });
    return new Uint8Array(readFileSync(out));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('certificate - REFERENCE: real in-browser signing is feasible with the installed node-forge + pdf-lib', () => {
  it('pdf-lib placeholder + forge detached PKCS#7 satisfies the regression criteria (openssl verifies it; tampering breaks it)', async () => {
    const { p12, password } = makeP12();
    const out = await referenceSign(await makePdf({ pages: 2 }), p12, password, 'Погодження договору');
    const info = inspectPdfSignature(out);
    expect(info.hasSigDict).toBe(true);
    expect(info.sigFieldCount).toBe(1);
    expect(info.byteRange![2] + info.byteRange![3]).toBe(out.length);
    expect(verifyCmsWithOpenssl(out, info).ok).toBe(true);
    // still a loadable PDF with both pages
    expect((await PDFDocument.load(out)).getPageCount()).toBe(2);
    // tamper-evident: flip one byte of page content
    const tampered = new Uint8Array(out);
    tampered[200] ^= 0x01;
    expect(verifyCmsWithOpenssl(tampered, inspectPdfSignature(tampered)).ok).toBe(false);
  });

  it('forge rejects a wrong password and a non-PKCS#12 file with distinguishable errors', () => {
    const { p12 } = makeP12();
    expect(() => openP12(p12, 'wrong')).toThrow(/Invalid password|MAC could not be verified/i);
    expect(() => openP12(new TextEncoder().encode('hello, I am a text file renamed to .p12'), 'x')).toThrow();
  });

  it('PITFALL: EC-key certificates are NOT supported by node-forge (the fix must show a friendly error, not crash)', () => {
    let p12: Uint8Array;
    try {
      p12 = opensslP12(['-keypbe', 'PBE-SHA1-3DES', '-certpbe', 'PBE-SHA1-3DES', '-macalg', 'sha1'], 'pw', ['-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1']);
    } catch {
      return; // local openssl cannot make EC p12 - nothing to check
    }
    let outcome = 'parsed';
    try {
      const { key } = openP12(p12, 'pw');
      outcome = key ? 'parsed-with-key' : 'parsed-without-usable-key';
    } catch (err: any) {
      outcome = `threw: ${err.message}`;
    }
    expect(outcome).not.toBe('parsed-with-key');
  });
});

describe('certificate - additional verified defects of the visual stamp', () => {
  it('measures how short a "long" reason already is: anything over ~45 characters leaves the 250pt box', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const inner = 250 - 2 * 5;
    let n = 1;
    while (font.widthOfTextAtSize('Reason: ' + 'approved '.repeat(20).slice(0, n), 9) <= inner) n++;
    expect(n).toBeLessThan(60);
    expect(n).toBeGreaterThan(30);
  });

  it('the stamp says "Digitally signed" only together with a real /Sig dictionary', async () => {
    const { p12, password } = makeP12();
    const out = await certificateSignPdf(toFile(await makePdf({ pages: 1, size: A4 }), 'in.pdf'), {
      certificateFile: toFile(p12, 'audit-signer.p12', 'application/x-pkcs12'),
      certificatePassword: password,
    });
    const info = inspectPdfSignature(out);
    const raw = Buffer.from(out).toString('latin1');
    const claimsSigned = /Digitally Signed/.test(raw) || (await findStampText(out)).includes('Digitally Signed');
    expect(claimsSigned && !info.hasSigDict, 'visible "Digitally Signed" claim without any signature dictionary').toBe(false);
  });
});

async function findStampText(out: Uint8Array): Promise<string> {
  const { pageTexts } = await import('../helpers/fixtures');
  return (await pageTexts(out))[0] ?? '';
}
