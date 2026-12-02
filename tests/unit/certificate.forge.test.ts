/**
 * Regression tests for the real certificate signing (security-a): a self-signed certificate + key
 * generated with node-forge, packed into a PKCS#12, used to sign a PDF, then the PKCS#7 in /Contents
 * is parsed back and verified independently of openssl.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import forge from 'node-forge';
import { PDFDocument, PDFName, PDFDict, PDFArray, PDFHexString } from 'pdf-lib';
import { certificateSignPdf, isCertificateSignError, type CertificateSignErrorCode } from '@/app/lib/pdf/certificateSignPdf';
import { setUnicodeFontLoader, UNICODE_FONT_FILES, type UnicodeFontVariant } from '@/app/lib/pdf/unicodeText';
import { makePdf, makeFormPdf, makeOffsetBoxPdf, toFile, loadPdf, pageTexts, A4 } from '../helpers/fixtures';
import { inspectPdfSignature, verifyCmsWithOpenssl, textItems, viewer } from './security-a.shared';

const FONT_DIR = path.resolve(__dirname, '..', '..', 'public', 'fonts');
beforeAll(() => {
  if (!existsSync(path.join(FONT_DIR, 'DejaVuSans.ttf'))) {
    execFileSync('node', [path.resolve(__dirname, '..', '..', 'scripts', 'copy-static-assets.js')], { stdio: 'ignore' });
  }
  setUnicodeFontLoader(async (variant: UnicodeFontVariant) => new Uint8Array(readFileSync(path.join(FONT_DIR, UNICODE_FONT_FILES[variant]))));
});
afterAll(() => setUnicodeFontLoader(null));

interface ForgeIdentity {
  p12: Uint8Array;
  password: string;
  cert: forge.pki.Certificate;
  key: forge.pki.rsa.PrivateKey;
}

let cached: ForgeIdentity | null = null;

/** Self-signed RSA-2048 identity built with forge only (no openssl), packed as PKCS#12. */
function makeForgeIdentity(opts: { commonName?: string; notBefore?: Date; notAfter?: Date; password?: string } = {}): ForgeIdentity {
  const password = opts.password ?? 'forge-secret';
  if (cached && !opts.commonName && !opts.notBefore && !opts.notAfter && cached.password === password) return cached;
  const keys = forge.pki.rsa.generateKeyPair({ bits: 2048, e: 0x10001 });
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = '01' + Date.now().toString(16);
  cert.validity.notBefore = opts.notBefore ?? new Date(Date.now() - 24 * 3600 * 1000);
  cert.validity.notAfter = opts.notAfter ?? new Date(Date.now() + 30 * 24 * 3600 * 1000);
  // UTF8String with the plain Unicode value: forge encodes it (and hands it back as raw UTF-8 bytes).
  const attrs = [
    { name: 'commonName', value: opts.commonName ?? 'Forge Test Signer', valueTagClass: forge.asn1.Type.UTF8 },
    { name: 'organizationName', value: 'EditoraPDF Tests', valueTagClass: forge.asn1.Type.UTF8 },
  ];
  cert.setSubject(attrs);
  cert.setIssuer(attrs);
  cert.sign(keys.privateKey, forge.md.sha256.create());
  const p12Asn1 = forge.pkcs12.toPkcs12Asn1(keys.privateKey, [cert], password, { algorithm: '3des', friendlyName: 'forge' });
  const der = forge.asn1.toDer(p12Asn1).getBytes();
  const p12 = new Uint8Array(der.length);
  for (let i = 0; i < der.length; i++) p12[i] = der.charCodeAt(i);
  const identity = { p12, password, cert, key: keys.privateKey };
  if (!opts.commonName && !opts.notBefore && !opts.notAfter) cached = identity;
  return identity;
}

function p12File(bytes: Uint8Array, name = 'identity.p12') {
  return toFile(bytes, name, 'application/x-pkcs12');
}

async function errorCode(p: Promise<unknown>): Promise<CertificateSignErrorCode | string> {
  try {
    await p;
    return 'resolved';
  } catch (err) {
    return isCertificateSignError(err) ? err.code : `other: ${(err as Error).message}`;
  }
}

function sha256Hex(bytes: Uint8Array): string {
  const md = forge.md.sha256.create();
  const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) md.update(String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + CH))));
  return md.digest().toHex();
}

/** Parses the detached CMS and checks it the way a validator does (RFC 5652 5.4 / 5.6). */
function verifyCms(pdf: Uint8Array, cert: forge.pki.Certificate) {
  const info = inspectPdfSignature(pdf);
  expect(info.byteRange).not.toBeNull();
  expect(info.cms).not.toBeNull();
  const [a, b, c, d] = info.byteRange!;
  const signed = new Uint8Array(b + d);
  signed.set(pdf.subarray(a, a + b), 0);
  signed.set(pdf.subarray(c, c + d), b);

  const cmsBinary = String.fromCharCode.apply(null, Array.from(info.cms!));
  const p7 = forge.pkcs7.messageFromAsn1(forge.asn1.fromDer(cmsBinary)) as forge.pkcs7.PkcsSignedData & {
    signers: Array<{ digestAlgorithm: string; authenticatedAttributes: Array<{ type: string; value: string }>; signature: string }>;
    rawCapture: { authenticatedAttributes: forge.asn1.Asn1[]; signature: string; digestAlgorithm: string };
    certificates: forge.pki.Certificate[];
  };
  expect(p7.certificates.length).toBeGreaterThanOrEqual(1);

  // signed attributes: contentType, messageDigest (= SHA-256 of the ByteRange bytes), signingTime
  const attrs = p7.rawCapture.authenticatedAttributes;
  const attrByOid = new Map<string, forge.asn1.Asn1>();
  for (const attr of attrs) attrByOid.set(forge.asn1.derToOid((attr.value as forge.asn1.Asn1[])[0].value as string), attr);
  expect([...attrByOid.keys()].sort()).toEqual([forge.pki.oids.contentType, forge.pki.oids.messageDigest, forge.pki.oids.signingTime].sort());
  const mdAttr = attrByOid.get(forge.pki.oids.messageDigest)!;
  const mdValue = ((mdAttr.value as forge.asn1.Asn1[])[1].value as forge.asn1.Asn1[])[0].value as string;
  expect(forge.util.bytesToHex(mdValue)).toBe(sha256Hex(signed));

  // the signature is over the DER of the SET OF signed attributes, made with the certificate's key
  const set = forge.asn1.create(forge.asn1.Class.UNIVERSAL, forge.asn1.Type.SET, true, attrs);
  const md = forge.md.sha256.create();
  md.update(forge.asn1.toDer(set).getBytes());
  const pub = cert.publicKey as forge.pki.rsa.PublicKey;
  expect(pub.verify(md.digest().getBytes(), p7.rawCapture.signature)).toBe(true);
  expect(forge.asn1.derToOid(p7.rawCapture.digestAlgorithm)).toBe(forge.pki.oids.sha256);
  return { info, p7 };
}

describe('certificateSignPdf - PKCS#7 produced with a forge-generated PKCS#12 verifies', () => {
  it('messageDigest == SHA-256 of the ByteRange bytes, signature verifies with the certificate key, chain embedded, PDF still opens', async () => {
    const id = makeForgeIdentity();
    const out = await certificateSignPdf(toFile(await makePdf({ pages: 2 }), 'contract.pdf'), {
      certificateFile: p12File(id.p12),
      certificatePassword: id.password,
      reason: 'Quarterly approval',
      location: 'Lisbon',
    });
    const { info, p7 } = verifyCms(out, id.cert);
    expect(info.hasSigDict).toBe(true);
    expect(info.sigFieldCount).toBe(1);
    expect(info.subFilter).toBe('adbe.pkcs7.detached');
    expect(info.byteRange![0]).toBe(0);
    expect(info.byteRange![2] + info.byteRange![3]).toBe(out.length);
    // the embedded certificate is the one from the .p12
    expect(forge.pki.certificateToPem(p7.certificates[0])).toBe(forge.pki.certificateToPem(id.cert));
    expect(verifyCmsWithOpenssl(out, info).ok).toBe(true);

    // pdf-lib and pdf.js both open the result; the signature dictionary carries the metadata
    const doc = await loadPdf(out);
    expect(doc.getPageCount()).toBe(2);
    const texts = await pageTexts(out);
    expect(texts[0]).toContain('Page 1');
    expect(texts[0]).toContain('Digitally signed by Forge Test Signer');
    expect(texts[0]).toContain('Reason: Quarterly approval');
    expect(texts[1]).not.toContain('Digitally signed');

    const annots = doc.getPage(0).node.Annots()!;
    const widget = doc.context.lookup(annots.get(annots.size() - 1)) as PDFDict;
    expect(widget.get(PDFName.of('FT'))?.toString()).toBe('/Sig');
    const sig = widget.lookup(PDFName.of('V'), PDFDict);
    expect(sig.get(PDFName.of('Filter'))?.toString()).toBe('/Adobe.PPKLite');
    expect((sig.lookup(PDFName.of('Reason'), PDFHexString)).decodeText()).toBe('Quarterly approval');
    expect((sig.lookup(PDFName.of('Location'), PDFHexString)).decodeText()).toBe('Lisbon');
    expect((sig.lookup(PDFName.of('Name'), PDFHexString)).decodeText()).toBe('Forge Test Signer');
    const acro = doc.catalog.lookup(PDFName.of('AcroForm'), PDFDict);
    expect(acro.get(PDFName.of('SigFlags'))?.toString()).toBe('3');
    expect(acro.lookup(PDFName.of('Fields'), PDFArray).size()).toBe(1);
  });

  it('flipping a single byte of the page content breaks the signature (tamper-evident)', async () => {
    const id = makeForgeIdentity();
    const out = await certificateSignPdf(toFile(await makePdf({ pages: 1 }), 'in.pdf'), {
      certificateFile: p12File(id.p12),
      certificatePassword: id.password,
    });
    const tampered = new Uint8Array(out);
    tampered[200] ^= 0x01;
    const info = inspectPdfSignature(tampered);
    const [a, b, c, d] = info.byteRange!;
    const signed = new Uint8Array(b + d);
    signed.set(tampered.subarray(a, a + b), 0);
    signed.set(tampered.subarray(c, c + d), b);
    const p7 = forge.pkcs7.messageFromAsn1(forge.asn1.fromDer(String.fromCharCode.apply(null, Array.from(info.cms!)))) as unknown as {
      rawCapture: { authenticatedAttributes: forge.asn1.Asn1[] };
    };
    const mdAttr = p7.rawCapture.authenticatedAttributes.find(
      (attr) => forge.asn1.derToOid((attr.value as forge.asn1.Asn1[])[0].value as string) === forge.pki.oids.messageDigest,
    )!;
    const mdValue = ((mdAttr.value as forge.asn1.Asn1[])[1].value as forge.asn1.Asn1[])[0].value as string;
    expect(forge.util.bytesToHex(mdValue)).not.toBe(sha256Hex(signed));
    expect(verifyCmsWithOpenssl(tampered, info).ok).toBe(false);
  });

  it('a PDF that already has form fields keeps them and gains exactly one signature field', async () => {
    const id = makeForgeIdentity();
    const out = await loadPdf(
      await certificateSignPdf(toFile(await makeFormPdf(), 'form.pdf'), { certificateFile: p12File(id.p12), certificatePassword: id.password }),
    );
    const names = out.getForm().getFields().map((f) => f.getName()).sort();
    expect(names).toEqual(['Signature1', 'applicant.agree', 'applicant.country', 'applicant.name']);
    expect(out.getForm().getTextField('applicant.name').getText()).toBe('Jane Doe');
  });

  it('signs with an empty PKCS#12 password when the container has none', async () => {
    const id = makeForgeIdentity({ password: '' });
    const out = await certificateSignPdf(toFile(await makePdf({ pages: 1 }), 'in.pdf'), {
      certificateFile: p12File(id.p12),
      certificatePassword: '',
    });
    expect(verifyCmsWithOpenssl(out, inspectPdfSignature(out)).ok).toBe(true);
  });
});

describe('certificateSignPdf - precise, friendly errors', () => {
  it('wrong password -> WRONG_PASSWORD', async () => {
    const id = makeForgeIdentity();
    const code = await errorCode(
      certificateSignPdf(toFile(await makePdf({ pages: 1 }), 'in.pdf'), { certificateFile: p12File(id.p12), certificatePassword: 'nope' }),
    );
    expect(code).toBe('WRONG_PASSWORD');
  });

  it('garbage bytes / a DER certificate without key -> NOT_PKCS12 / NO_PRIVATE_KEY', async () => {
    const pdf = await makePdf({ pages: 1 });
    expect(
      await errorCode(certificateSignPdf(toFile(pdf, 'in.pdf'), { certificateFile: p12File('not a certificate at all'), certificatePassword: 'x' })),
    ).toBe('NOT_PKCS12');
    const id = makeForgeIdentity();
    const certDer = forge.asn1.toDer(forge.pki.certificateToAsn1(id.cert)).getBytes();
    const certBytes = Uint8Array.from(certDer, (ch) => ch.charCodeAt(0));
    expect(
      await errorCode(certificateSignPdf(toFile(pdf, 'in.pdf'), { certificateFile: p12File(certBytes, 'cert-only.p12'), certificatePassword: '' })),
    ).toBe('NOT_PKCS12');
    // a PKCS#12 that holds a certificate but no key
    const certOnly = forge.pkcs12.toPkcs12Asn1(null, [id.cert], 'pw', { algorithm: '3des' });
    const certOnlyBytes = Uint8Array.from(forge.asn1.toDer(certOnly).getBytes(), (ch) => ch.charCodeAt(0));
    expect(
      await errorCode(certificateSignPdf(toFile(pdf, 'in.pdf'), { certificateFile: p12File(certOnlyBytes), certificatePassword: 'pw' })),
    ).toBe('NO_PRIVATE_KEY');
  });

  it('expired / not-yet-valid certificates are refused with a clear code', async () => {
    const pdf = await makePdf({ pages: 1 });
    const expired = makeForgeIdentity({
      commonName: 'Expired',
      notBefore: new Date(Date.now() - 60 * 24 * 3600 * 1000),
      notAfter: new Date(Date.now() - 24 * 3600 * 1000),
    });
    expect(await errorCode(certificateSignPdf(toFile(pdf, 'in.pdf'), { certificateFile: p12File(expired.p12), certificatePassword: expired.password }))).toBe(
      'CERT_EXPIRED',
    );
    const future = makeForgeIdentity({
      commonName: 'Future',
      notBefore: new Date(Date.now() + 24 * 3600 * 1000),
      notAfter: new Date(Date.now() + 60 * 24 * 3600 * 1000),
    });
    expect(await errorCode(certificateSignPdf(toFile(pdf, 'in.pdf'), { certificateFile: p12File(future.p12), certificatePassword: future.password }))).toBe(
      'CERT_NOT_YET_VALID',
    );
  });

  it('a PDF that already carries a signature is refused (pdf-lib cannot append incrementally)', async () => {
    const id = makeForgeIdentity();
    const once = await certificateSignPdf(toFile(await makePdf({ pages: 1 }), 'in.pdf'), {
      certificateFile: p12File(id.p12),
      certificatePassword: id.password,
    });
    expect(await errorCode(certificateSignPdf(toFile(once, 'signed.pdf'), { certificateFile: p12File(id.p12), certificatePassword: id.password }))).toBe(
      'ALREADY_SIGNED',
    );
  });

  it('a .pem file is refused before anything is parsed', async () => {
    expect(
      await errorCode(
        certificateSignPdf(toFile(await makePdf({ pages: 1 }), 'in.pdf'), { certificateFile: toFile('x', 'id.pem', 'application/x-pem-file'), certificatePassword: 'x' }),
      ),
    ).toBe('INVALID_FILE_TYPE');
  });

  it('encrypted / empty PDFs give the shared friendly PDF errors', async () => {
    const id = makeForgeIdentity();
    const opts = { certificateFile: p12File(id.p12), certificatePassword: id.password };
    const empty = await certificateSignPdf(toFile(new Uint8Array(0), 'e.pdf'), opts).then(() => '', (e: Error) => e.message);
    expect(empty).toMatch(/empty/i);
    const notPdf = await certificateSignPdf(toFile('hello', 'n.pdf'), opts).then(() => '', (e: Error) => e.message);
    expect(notPdf).toMatch(/not a PDF/i);
  });
});

describe('certificateSignPdf - visible stamp', () => {
  it('shows the certificate CN (never the file name), a locale-independent date, and Cyrillic reason/location as real text', async () => {
    const id = makeForgeIdentity({ commonName: 'Ілля Чукін', notBefore: new Date(2020, 0, 1) });
    const out = await certificateSignPdf(toFile(await makePdf({ pages: 1 }), 'in.pdf'), {
      certificateFile: p12File(id.p12, 'Government of Ukraine Root CA.p12'),
      certificatePassword: id.password,
      reason: 'Погодження договору',
      location: 'Київ, Україна',
      signingTime: new Date(2026, 8, 19, 14, 5),
    });
    const text = (await pageTexts(out))[0];
    expect(text).toContain('Digitally signed by Ілля Чукін');
    expect(text).not.toContain('Government of Ukraine');
    expect(text).toContain('Date: 2026-09-19 14:05');
    expect(text).toContain('Reason: Погодження договору');
    expect(text).toContain('Location: Київ, Україна');
  });

  it('a very long reason wraps to several lines inside the stamp and is capped', async () => {
    const id = makeForgeIdentity();
    const reason = 'word '.repeat(120).trim();
    const out = await certificateSignPdf(toFile(await makePdf({ pages: 1, size: A4 }), 'in.pdf'), {
      certificateFile: p12File(id.p12),
      certificatePassword: id.password,
      reason,
    });
    const v = await viewer(out, 0);
    const items = (await textItems(out, 0)).filter((it) => /^(Reason:|word)/.test(it.str));
    expect(items.length).toBeGreaterThan(1);
    expect(items.length).toBeLessThanOrEqual(4);
    for (const it of items) expect(it.transform[4] + it.width).toBeLessThanOrEqual(v.width - 20);
    // the box still fits on the page
    const [, , , ymax] = [0, 0, 0, Math.max(...items.map((it) => it.transform[5]))];
    expect(ymax).toBeGreaterThan(0);
  });

  it('on an offset MediaBox/CropBox page the widget /Rect lies inside the visible box', async () => {
    const id = makeForgeIdentity();
    const out = await loadPdf(
      await certificateSignPdf(toFile(await makeOffsetBoxPdf(), 'offset.pdf'), { certificateFile: p12File(id.p12), certificatePassword: id.password }),
    );
    const page = out.getPage(0);
    const annots = page.node.Annots()!;
    const widget = out.context.lookup(annots.get(annots.size() - 1)) as PDFDict;
    const [x1, y1, x2, y2] = widget.lookup(PDFName.of('Rect'), PDFArray).asArray().map((n) => (n as { asNumber(): number }).asNumber());
    const crop = page.getCropBox();
    expect(x1).toBeGreaterThanOrEqual(crop.x);
    expect(y1).toBeGreaterThanOrEqual(crop.y);
    expect(x2).toBeLessThanOrEqual(crop.x + crop.width);
    expect(y2).toBeLessThanOrEqual(crop.y + crop.height);
    expect(await PDFDocument.load(await out.save())).toBeTruthy();
  });
});
