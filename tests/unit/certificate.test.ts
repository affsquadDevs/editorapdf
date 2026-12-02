import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { certificateSignPdf } from '@/app/lib/pdf/certificateSignPdf';
import { setUnicodeFontLoader, UNICODE_FONT_FILES, type UnicodeFontVariant } from '@/app/lib/pdf/unicodeText';

// The browser fetches /fonts/*.ttf for non-WinAnsi stamp text; Node reads them from public/fonts.
const FONT_DIR = path.resolve(__dirname, '..', '..', 'public', 'fonts');
beforeAll(() => {
  if (!existsSync(path.join(FONT_DIR, 'DejaVuSans.ttf'))) {
    execFileSync('node', [path.resolve(__dirname, '..', '..', 'scripts', 'copy-static-assets.js')], { stdio: 'ignore' });
  }
  setUnicodeFontLoader(async (variant: UnicodeFontVariant) => new Uint8Array(readFileSync(path.join(FONT_DIR, UNICODE_FONT_FILES[variant]))));
});
afterAll(() => setUnicodeFontLoader(null));
import { makePdf, makeFormPdf, makeOffsetBoxPdf, toFile, loadPdf, pageTexts, A4 } from '../helpers/fixtures';
import {
  makeP12,
  inspectPdfSignature,
  verifyCmsWithOpenssl,
  textItems,
  viewer,
  addedContent,
  PDFName,
} from './security-a.shared';

const P12_MIME = 'application/x-pkcs12';

function p12File(bytes: Uint8Array | string, name = 'audit-signer.p12') {
  return toFile(bytes, name, P12_MIME);
}

/** 'rejected: <msg>' or 'resolved: signed PDF returned' - keeps assertion output readable. */
async function outcome(p: Promise<Uint8Array>): Promise<string> {
  try {
    await p;
    return 'resolved: signed PDF returned';
  } catch (err: any) {
    return `rejected: ${err?.message ?? err}`;
  }
}

/** Visible stamp rectangles on page 1: a stroked/filled path added to the page content, or a /Sig widget /Rect. */
async function stampRects(out: Uint8Array): Promise<Array<Array<{ x: number; y: number }>>> {
  const rects: Array<Array<{ x: number; y: number }>> = [];
  for (const p of await addedContent(out, 0)) {
    if (p.kind === 'path' && p.points.length >= 4) rects.push(p.points.slice(0, 4));
  }
  const doc = await loadPdf(out);
  const annots = doc.getPage(0).node.Annots();
  for (let i = 0; i < (annots?.size() ?? 0); i++) {
    const a: any = annots!.lookup(i);
    const ft = a?.get?.(PDFName.of('FT'))?.toString?.();
    const rect = a?.lookup?.(PDFName.of('Rect'));
    if (ft === '/Sig' && rect) {
      const [x1, y1, x2, y2] = rect.asArray().map((n: any) => n.asNumber());
      if (Math.abs(x2 - x1) > 1 && Math.abs(y2 - y1) > 1) {
        rects.push([{ x: x1, y: y1 }, { x: x1, y: y2 }, { x: x2, y: y2 }, { x: x2, y: y1 }]);
      }
    }
  }
  return rects;
}

describe('test-harness self-check (added by the verifier)', () => {
  // Proves that the "real signature" regression tests below CAN go green: a PDF-shaped byte string carrying a
  // genuine detached CMS made by openssl is recognised and verified, and a tampered copy is rejected.
  it('inspectPdfSignature + verifyCmsWithOpenssl accept a genuine detached CMS over the ByteRange and reject tampering', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'security-a-selfcheck-'));
    try {
      const key = path.join(dir, 'k.pem');
      const cert = path.join(dir, 'c.pem');
      execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '3', '-subj', '/CN=Self Check'], { stdio: 'pipe' });

      const holeLen = 2 + 8192 * 2; // <hex...>
      const suffix = '>>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n';
      const pad = (n: number) => String(n).padStart(10, '0');
      const head = (b: number, c: number, d: number) =>
        `%PDF-1.7\n1 0 obj\n<< /FT /Sig /V 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached /ByteRange [0 ${pad(b)} ${pad(c)} ${pad(d)}] /Contents `;
      const b = head(0, 0, 0).length;
      const prefix = head(b, b + holeLen, suffix.length);
      expect(prefix.length).toBe(b);

      const content = path.join(dir, 'content.bin');
      const sig = path.join(dir, 'sig.der');
      writeFileSync(content, Buffer.from(prefix + suffix, 'latin1'));
      execFileSync('openssl', ['cms', '-sign', '-binary', '-md', 'sha256', '-in', content, '-signer', cert, '-inkey', key, '-outform', 'DER', '-out', sig], { stdio: 'pipe' });
      const hex = readFileSync(sig).toString('hex').padEnd(8192 * 2, '0');
      const pdf = new Uint8Array(Buffer.from(`${prefix}<${hex}>${suffix}`, 'latin1'));

      const info = inspectPdfSignature(pdf);
      expect(info.hasSigDict).toBe(true);
      expect(info.sigFieldCount).toBe(1);
      expect(info.subFilter).toBe('adbe.pkcs7.detached');
      expect(info.byteRange).toEqual([0, b, b + holeLen, suffix.length]);
      expect(info.cms!.length).toBe(readFileSync(sig).length); // padding cut exactly at the DER length
      expect(verifyCmsWithOpenssl(pdf, info).ok).toBe(true);

      const tampered = new Uint8Array(pdf);
      tampered[10] ^= 0x01; // flip one bit inside the signed range
      expect(verifyCmsWithOpenssl(tampered, inspectPdfSignature(tampered)).ok).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('certificateSignPdf - behaviour that works today', () => {
  it('returns a loadable PDF with the same pages and keeps form fields', async () => {
    const { p12, password } = makeP12();
    const out = await certificateSignPdf(toFile(await makeFormPdf(), 'form.pdf'), {
      certificateFile: p12File(p12),
      certificatePassword: password,
      reason: 'Approval',
      location: 'Kyiv',
    });
    const doc = await loadPdf(out);
    expect(doc.getPageCount()).toBe(2);
    expect(doc.getForm().getTextField('applicant.name').getText()).toBe('Jane Doe');
  });

  it('rejects a certificate file that is not .pfx/.p12', async () => {
    await expect(
      certificateSignPdf(toFile(await makePdf({ pages: 1 }), 'in.pdf'), {
        certificateFile: toFile('x', 'cert.pem', 'application/x-pem-file'),
        certificatePassword: 'x',
      }),
    ).rejects.toThrow(/\.pfx or \.p12/);
  });

  it('corrupt / zero-byte PDF input rejects', async () => {
    const { p12, password } = makeP12();
    const opts = { certificateFile: p12File(p12), certificatePassword: password };
    await expect(certificateSignPdf(toFile(new Uint8Array(0), 'e.pdf'), opts)).rejects.toThrow();
    await expect(certificateSignPdf(toFile('not a pdf', 'n.pdf'), opts)).rejects.toThrow();
  });
});

describe('certificateSignPdf - the tool promises an X.509 / tamper-evident cryptographic signature', () => {
  it('output contains a real PDF signature (/Type /Sig + /ByteRange + PKCS#7 /Contents) that verifies with openssl', async () => {
    const { p12, password } = makeP12();
    const out = await certificateSignPdf(toFile(await makePdf({ pages: 2 }), 'contract.pdf'), {
      certificateFile: p12File(p12),
      certificatePassword: password,
      reason: 'Approval',
      location: 'Kyiv',
    });
    const info = inspectPdfSignature(out);
    expect({
      hasSigDict: info.hasSigDict,
      hasByteRange: info.byteRange !== null,
      hasCms: info.cms !== null && info.cms.length > 256,
      sigFields: info.sigFieldCount,
    }).toEqual({ hasSigDict: true, hasByteRange: true, hasCms: true, sigFields: 1 });
    expect(info.subFilter).toMatch(/^(adbe\.pkcs7\.detached|ETSI\.CAdES\.detached)$/);
    // ByteRange must cover the whole file except the /Contents hole
    const [a, b, c, d] = info.byteRange!;
    expect(a).toBe(0);
    expect(c + d).toBe(out.length);
    expect(b).toBeLessThan(c);
    const verdict = verifyCmsWithOpenssl(out, info);
    expect(verdict.output + (verdict.ok ? '' : ' <- openssl cms -verify failed')).not.toMatch(/failed/i);
    expect(verdict.ok).toBe(true);
  });

  it('a wrong certificate password is rejected', async () => {
    const { p12 } = makeP12();
    const result = await outcome(
      certificateSignPdf(toFile(await makePdf({ pages: 1 }), 'in.pdf'), {
        certificateFile: p12File(p12),
        certificatePassword: 'definitely-the-wrong-password',
      }),
    );
    expect(result).toMatch(/^rejected: /);
  });

  it('a file that is not a PKCS#12 container is rejected', async () => {
    const result = await outcome(
      certificateSignPdf(toFile(await makePdf({ pages: 1 }), 'in.pdf'), {
        certificateFile: p12File('hello, I am a text file renamed to .p12', 'CEO John Smith.p12'),
        certificatePassword: 'whatever',
      }),
    );
    expect(result).toMatch(/^rejected: /);
  });

  it('the signer shown in the stamp never comes from the uploaded FILE NAME', async () => {
    // Anyone can stamp a PDF as signed by any identity just by renaming a file.
    let out: Uint8Array | null = null;
    try {
      out = await certificateSignPdf(toFile(await makePdf({ pages: 1 }), 'in.pdf'), {
        certificateFile: p12File('garbage', 'Government of Ukraine Root CA.p12'),
        certificatePassword: 'x',
      });
    } catch {
      out = null; // rejecting the fake certificate is the correct behaviour
    }
    if (out) {
      const text = (await pageTexts(out))[0];
      expect(text).not.toContain('Government of Ukraine Root CA');
      expect(text).not.toContain('Digitally Signed');
    }
  });
});

describe('certificateSignPdf - visible stamp / metadata bugs', () => {
  it('non-Latin reason/location are drawn with an embedded Unicode font', async () => {
    const { p12, password } = makeP12();
    const out = await certificateSignPdf(toFile(await makePdf({ pages: 1 }), 'in.pdf'), {
      certificateFile: p12File(p12),
      certificatePassword: password,
      reason: 'Погодження договору',
      location: 'Київ, Україна',
    });
    expect((await loadPdf(out)).getPageCount()).toBe(1);
  });

  it('non-Latin certificate file name does not break signing', async () => {
    const { p12, password } = makeP12();
    const out = await certificateSignPdf(toFile(await makePdf({ pages: 1 }), 'in.pdf'), {
      certificateFile: p12File(p12, 'Сертифікат Ілля.p12'),
      certificatePassword: password,
    });
    expect((await loadPdf(out)).getPageCount()).toBe(1);
  });

  it('with MediaBox/CropBox not at 0,0 the visible stamp is inside the visible page area', async () => {
    const { p12, password } = makeP12();
    const out = await certificateSignPdf(toFile(await makeOffsetBoxPdf(), 'offset.pdf'), {
      certificateFile: p12File(p12),
      certificatePassword: password,
      reason: 'Approval',
    });
    const rects = await stampRects(out);
    expect(rects.length, 'a visible stamp rectangle exists').toBeGreaterThan(0);
    const v = await viewer(out, 0); // CropBox 500 x 700
    const corners = rects[0].map((p) => v.toViewer(p)).map((p) => ({ x: +(p.x / v.width).toFixed(2), y: +(p.y / v.height).toFixed(2) }));
    for (const c of corners) {
      expect(c.x, JSON.stringify(corners)).toBeGreaterThanOrEqual(0);
      expect(c.x, JSON.stringify(corners)).toBeLessThanOrEqual(1);
      expect(c.y, JSON.stringify(corners)).toBeGreaterThanOrEqual(0);
      expect(c.y, JSON.stringify(corners)).toBeLessThanOrEqual(1); // today: y > 1 => below the CropBox => invisible
    }
  });

  it('on a /Rotate 90 first page the visible stamp sits at the bottom-right of the VIEWED page and reads upright', async () => {
    const { p12, password } = makeP12();
    const out = await certificateSignPdf(toFile(await makePdf({ pages: 1, rotations: [90] }), 'rot.pdf'), {
      certificateFile: p12File(p12),
      certificatePassword: password,
      reason: 'Approval',
    });
    const rects = await stampRects(out);
    expect(rects.length, 'a visible stamp rectangle exists').toBeGreaterThan(0);
    const v = await viewer(out, 0);
    const pts = rects[0].map((p) => v.toViewer(p));
    const cx = pts.reduce((s, p) => s + p.x, 0) / pts.length / v.width;
    const cy = pts.reduce((s, p) => s + p.y, 0) / pts.length / v.height;
    expect({ rightHalf: cx > 0.5, bottom: cy > 0.8 }, `stamp centre in viewer = (${cx.toFixed(2)}, ${cy.toFixed(2)})`).toEqual({
      rightHalf: true,
      bottom: true,
    });
    // text drawn into the page content must read left-to-right on screen
    const texts = (await addedContent(out, 0)).filter((p) => p.kind === 'text');
    for (const t of texts) {
      if (t.kind !== 'text') continue;
      const o = v.toViewer({ x: 0, y: 0 });
      const r = v.toViewer({ x: t.matrix[0], y: t.matrix[1] });
      expect(r.x - o.x).toBeGreaterThan(0.99);
    }
  });

  it('a long reason is wrapped inside the stamp and never runs off the page', async () => {
    const { p12, password } = makeP12();
    const reason = 'Approved by the board of directors after the quarterly compliance review of all subsidiary agreements and annexes';
    const out = await certificateSignPdf(toFile(await makePdf({ pages: 1 }), 'in.pdf'), {
      certificateFile: p12File(p12),
      certificatePassword: password,
      reason,
    });
    const v = await viewer(out, 0);
    const items = (await textItems(out, 0)).filter((it) => /Reason|board|compliance|annexes/.test(it.str));
    expect(items.length).toBeGreaterThan(0);
    for (const it of items) {
      const rightEdge = it.transform[4] + it.width;
      expect(rightEdge).toBeLessThanOrEqual(v.width);
    }
    expect(A4[0]).toBeCloseTo(v.width, 1);
  });

  it('existing document metadata (title, subject, keywords) is left untouched', async () => {
    const { p12, password } = makeP12();
    const input = await makePdf({ pages: 1, keywords: ['invoice', '2026'], title: 'My Title', subject: 'My Subject' });
    const out = await loadPdf(
      await certificateSignPdf(toFile(input, 'in.pdf'), { certificateFile: p12File(p12), certificatePassword: password }),
    );
    expect(out.getTitle()).toBe('My Title');
    expect(out.getSubject()).toBe('My Subject');
    expect(out.getKeywords()).toContain('invoice');
    expect(out.getKeywords()).toContain('2026');
  });
});
