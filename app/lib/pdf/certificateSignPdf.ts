import {
  PDFArray,
  PDFDict,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFString,
  rgb,
  type PDFDocument,
  type PDFFont,
  type PDFPage,
} from 'pdf-lib';
import { loadPdfLib } from './pdfErrors';
import { getPageView, placeRectInView, placeTextInView, viewRectToPdfRect, type PageView } from './pageGeometry';
import { prepareText, wrapText } from './unicodeText';

type Forge = typeof import('node-forge');
type ForgeCertificate = import('node-forge').pki.Certificate;
type ForgeRsaKey = import('node-forge').pki.rsa.PrivateKey;

export type CertificateSignErrorCode =
  | 'WRONG_PASSWORD'
  | 'NOT_PKCS12'
  | 'NO_PRIVATE_KEY'
  | 'UNSUPPORTED_KEY'
  | 'KEY_CERT_MISMATCH'
  | 'CERT_NOT_YET_VALID'
  | 'CERT_EXPIRED'
  | 'ALREADY_SIGNED'
  | 'SIGNATURE_TOO_LARGE'
  | 'INVALID_PAGE'
  | 'INVALID_FILE_TYPE';

const CERTIFICATE_SIGN_MESSAGES: Readonly<Record<CertificateSignErrorCode, string>> = {
  WRONG_PASSWORD: 'Incorrect certificate password. Check the password of your .pfx/.p12 file and try again.',
  NOT_PKCS12: 'This file is not a valid .pfx/.p12 (PKCS#12) certificate. Export your certificate together with its private key as a .pfx/.p12 file and try again.',
  NO_PRIVATE_KEY: 'The certificate file contains no private key. Export the certificate together with its private key (.pfx/.p12) and try again.',
  UNSUPPORTED_KEY: 'Only certificates with RSA keys are supported for signing in the browser. This certificate uses a different key type (for example an EC key).',
  KEY_CERT_MISMATCH: 'The private key in the file does not match any certificate in it, so it cannot be used for signing.',
  CERT_NOT_YET_VALID: 'This certificate is not valid yet. Check its validity period.',
  CERT_EXPIRED: 'This certificate has expired and can no longer be used to sign documents.',
  ALREADY_SIGNED: 'This PDF already contains a digital signature. Signing it again with this tool would invalidate the existing signature, so it was not changed.',
  SIGNATURE_TOO_LARGE: 'The certificate chain is too large to fit into the signature. Try a certificate with a shorter chain.',
  INVALID_PAGE: 'The page for the visible signature does not exist in this PDF.',
  INVALID_FILE_TYPE: 'Certificate file must be in .pfx or .p12 format.',
};

/** Friendly, user-facing errors of the certificate tool. `code` lets the UI localise the message. */
export class CertificateSignError extends Error {
  readonly code: CertificateSignErrorCode;
  readonly cause?: unknown;

  constructor(code: CertificateSignErrorCode, message?: string, options?: { cause?: unknown }) {
    super(message ?? CERTIFICATE_SIGN_MESSAGES[code]);
    this.name = 'CertificateSignError';
    this.code = code;
    if (options && 'cause' in options) this.cause = options.cause;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/** `instanceof` is unreliable across bundles/minified chunks, so also accept the duck-typed shape. */
export function isCertificateSignError(err: unknown): err is CertificateSignError {
  if (err instanceof CertificateSignError) return true;
  return (
    typeof err === 'object' &&
    err !== null &&
    (err as { name?: unknown }).name === 'CertificateSignError' &&
    typeof (err as { code?: unknown }).code === 'string'
  );
}

export interface CertificateSignOptions {
  certificateFile: File;
  certificatePassword: string;
  reason?: string;
  location?: string;
  contactInfo?: string;
  /** 1-based page that gets the visible signature stamp (default 1). */
  pageNumber?: number;
  /** Signing time (defaults to now; injectable for tests). */
  signingTime?: Date;
}

/** Signer identity read from the certificate (never from the file name). */
export interface CertificateIdentity {
  commonName: string;
  organization: string | null;
  notBefore: Date;
  notAfter: Date;
}

const STAMP_WIDTH = 250;
const STAMP_MARGIN = 20;
const STAMP_PADDING = 6;
const TITLE_SIZE = 10;
const BODY_SIZE = 9;
const TITLE_LINE_HEIGHT = 13;
const BODY_LINE_HEIGHT = 12;
const MAX_LINES_PER_FIELD = 4;

/* ------------------------------------------------------------------------------------------ */
/* node-forge                                                                                 */
/* ------------------------------------------------------------------------------------------ */

async function loadForge(): Promise<Forge> {
  // Dynamic import keeps the ~300 KB crypto library out of the tool page's initial bundle.
  const mod = (await import('node-forge')) as unknown as Forge & { default?: Forge };
  return mod.pkcs12 ? mod : (mod.default as Forge);
}

function bytesToBinaryString(bytes: Uint8Array): string {
  const chunks: string[] = [];
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    chunks.push(String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + CHUNK))));
  }
  return chunks.join('');
}

function binaryStringToHex(binary: string): string {
  let hex = '';
  for (let i = 0; i < binary.length; i++) {
    hex += binary.charCodeAt(i).toString(16).padStart(2, '0');
  }
  return hex;
}

interface OpenedPkcs12 {
  key: ForgeRsaKey;
  signer: ForgeCertificate;
  chain: ForgeCertificate[];
  identity: CertificateIdentity;
}

function openPkcs12(forge: Forge, bytes: Uint8Array, password: string): OpenedPkcs12 {
  let asn1;
  try {
    asn1 = forge.asn1.fromDer(forge.util.createBuffer(bytesToBinaryString(bytes)));
  } catch (err) {
    throw new CertificateSignError('NOT_PKCS12', undefined, { cause: err });
  }

  let pfx;
  try {
    pfx = forge.pkcs12.pkcs12FromAsn1(asn1, false, password);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/password|MAC|decrypt/i.test(message)) {
      throw new CertificateSignError('WRONG_PASSWORD', undefined, { cause: err });
    }
    throw new CertificateSignError('NOT_PKCS12', undefined, { cause: err });
  }

  const oids = forge.pki.oids;
  const keyBags = [
    ...(pfx.getBags({ bagType: oids.pkcs8ShroudedKeyBag })[oids.pkcs8ShroudedKeyBag] ?? []),
    ...(pfx.getBags({ bagType: oids.keyBag })[oids.keyBag] ?? []),
  ];
  if (keyBags.length === 0) throw new CertificateSignError('NO_PRIVATE_KEY');

  // forge only understands RSA keys: an EC key bag parses to a bag without a usable `key`.
  const rsaKeys = keyBags
    .map((bag) => bag.key as ForgeRsaKey | null | undefined)
    .filter((k): k is ForgeRsaKey => !!k && typeof k.sign === 'function' && !!(k as { n?: unknown }).n);
  if (rsaKeys.length === 0) throw new CertificateSignError('UNSUPPORTED_KEY');

  const chain = (pfx.getBags({ bagType: oids.certBag })[oids.certBag] ?? [])
    .map((bag) => bag.cert)
    .filter((cert): cert is ForgeCertificate => !!cert);
  if (chain.length === 0) throw new CertificateSignError('NO_PRIVATE_KEY', 'The certificate file contains a key but no certificate.');

  let key: ForgeRsaKey | null = null;
  let signer: ForgeCertificate | null = null;
  for (const candidate of rsaKeys) {
    const match = chain.find((cert) => {
      const pub = cert.publicKey as { n?: { equals?: (other: unknown) => boolean } };
      return !!pub?.n?.equals && pub.n.equals(candidate.n);
    });
    if (match) {
      key = candidate;
      signer = match;
      break;
    }
  }
  if (!key || !signer) throw new CertificateSignError('KEY_CERT_MISMATCH');

  // forge hands attribute values back as raw binary strings: UTF8String / BMPString need decoding
  // or a Cyrillic CN would show up as mojibake in the stamp.
  const field = (name: string): string | null => {
    const f = signer!.subject.getField(name) as { value?: unknown; valueTagClass?: number } | null;
    if (!f || typeof f.value !== 'string') return null;
    let value = f.value;
    try {
      if (f.valueTagClass === forge.asn1.Type.UTF8) value = forge.util.decodeUtf8(value);
      else if (f.valueTagClass === forge.asn1.Type.BMPSTRING) {
        let s = '';
        for (let i = 0; i + 1 < value.length; i += 2) s += String.fromCharCode((value.charCodeAt(i) << 8) | value.charCodeAt(i + 1));
        value = s;
      }
    } catch {
      // keep the raw value when it is not valid UTF-8
    }
    return value.trim() ? value.trim() : null;
  };
  const organization = field('O');
  const identity: CertificateIdentity = {
    commonName: field('CN') ?? organization ?? field('E') ?? 'Unknown signer',
    organization,
    notBefore: signer.validity.notBefore,
    notAfter: signer.validity.notAfter,
  };
  return { key, signer, chain, identity };
}

/* ------------------------------------------------------------------------------------------ */
/* existing signatures                                                                        */
/* ------------------------------------------------------------------------------------------ */

/** Counts /FT /Sig fields of the AcroForm tree and tells whether any of them already holds a value. */
function inspectSignatureFields(pdfDoc: PDFDocument): { count: number; signed: boolean } {
  const result = { count: 0, signed: false };
  const acroForm = pdfDoc.catalog.lookupMaybe(PDFName.of('AcroForm'), PDFDict);
  const fields = acroForm?.lookupMaybe(PDFName.of('Fields'), PDFArray);
  if (!fields) return result;
  const seen = new Set<PDFDict>();
  const walk = (dict: PDFDict, inheritedFt: PDFName | undefined) => {
    if (seen.has(dict)) return;
    seen.add(dict);
    const ft = dict.lookupMaybe(PDFName.of('FT'), PDFName) ?? inheritedFt;
    const kids = dict.lookupMaybe(PDFName.of('Kids'), PDFArray);
    if (ft === PDFName.of('Sig')) {
      const isTerminal = !kids || kids.size() === 0 || dict.has(PDFName.of('T'));
      if (isTerminal) {
        result.count += 1;
        if (dict.has(PDFName.of('V'))) result.signed = true;
      }
    }
    if (kids) {
      for (let i = 0; i < kids.size(); i++) {
        const kid = pdfDoc.context.lookup(kids.get(i));
        if (kid instanceof PDFDict) walk(kid, ft);
      }
    }
  };
  for (let i = 0; i < fields.size(); i++) {
    const field = pdfDoc.context.lookup(fields.get(i));
    if (field instanceof PDFDict) walk(field, undefined);
  }
  return result;
}

/* ------------------------------------------------------------------------------------------ */
/* visible stamp                                                                              */
/* ------------------------------------------------------------------------------------------ */

function formatSigningDate(date: Date): string {
  // Locale-independent (toLocaleDateString can yield non-WinAnsi digits or suffixes).
  const p = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())} ${p(date.getHours())}:${p(date.getMinutes())}`;
}

interface StampLine {
  text: string;
  font: PDFFont;
  size: number;
  lineHeight: number;
}

/**
 * Draws the signature appearance into the page content (so it is covered by the signature) at
 * the bottom-right of the page AS DISPLAYED, upright on rotated pages and inside the CropBox.
 * Returns the stamp rect in view space for the widget.
 */
async function drawStamp(
  pdfDoc: PDFDocument,
  page: PDFPage,
  view: PageView,
  identity: CertificateIdentity,
  options: CertificateSignOptions,
  signingTime: Date,
): Promise<{ x: number; y: number; width: number; height: number }> {
  const title = `Digitally signed by ${identity.commonName}`;
  const body: string[] = [`Date: ${formatSigningDate(signingTime)}`];
  if (options.reason?.trim()) body.push(`Reason: ${options.reason.trim()}`);
  if (options.location?.trim()) body.push(`Location: ${options.location.trim()}`);

  // Both calls get every string so title and body decide on Helvetica vs DejaVu the same way;
  // a glyph no font has becomes '?' - a cosmetic stamp must never abort the signing.
  const all = [title, ...body];
  const bold = await prepareText(pdfDoc, all, { bold: true, replacement: '?', singleLine: true });
  const regular = await prepareText(pdfDoc, all, { bold: false, replacement: '?', singleLine: true });

  const width = Math.max(60, Math.min(STAMP_WIDTH, view.viewWidth - 2 * STAMP_MARGIN));
  const inner = width - 2 * STAMP_PADDING;
  const lines: StampLine[] = [];
  for (const line of wrapText(bold.font, bold.texts[0], TITLE_SIZE, inner).slice(0, 2)) {
    lines.push({ text: line, font: bold.font, size: TITLE_SIZE, lineHeight: TITLE_LINE_HEIGHT });
  }
  for (let i = 1; i < regular.texts.length; i++) {
    for (const line of wrapText(regular.font, regular.texts[i], BODY_SIZE, inner).slice(0, MAX_LINES_PER_FIELD)) {
      lines.push({ text: line, font: regular.font, size: BODY_SIZE, lineHeight: BODY_LINE_HEIGHT });
    }
  }

  const height = Math.max(40, 2 * STAMP_PADDING + lines.reduce((sum, l) => sum + l.lineHeight, 0));
  const rect = {
    x: Math.max(0, view.viewWidth - STAMP_MARGIN - width),
    y: Math.max(0, view.viewHeight - STAMP_MARGIN - height),
    width,
    height,
  };

  const box = placeRectInView(view, rect);
  page.drawRectangle({
    x: box.x,
    y: box.y,
    width: box.width,
    height: box.height,
    borderColor: rgb(0, 0, 0),
    borderWidth: 1,
    rotate: box.rotate,
  });

  let top = rect.y + STAMP_PADDING;
  for (const line of lines) {
    const ascent = line.font.heightAtSize(line.size, { descender: false });
    const t = placeTextInView(view, { x: rect.x + STAMP_PADDING, baseline: top + ascent });
    page.drawText(line.text, {
      x: t.x,
      y: t.y,
      size: line.size,
      font: line.font,
      color: line.size === TITLE_SIZE ? rgb(0, 0, 0) : rgb(0.3, 0.3, 0.3),
      rotate: t.rotate,
    });
    top += line.lineHeight;
  }
  return rect;
}

/* ------------------------------------------------------------------------------------------ */
/* byte-level patching                                                                        */
/* ------------------------------------------------------------------------------------------ */

// Exactly how pdf-lib serialises the placeholder array (spaces inside the brackets included).
const BYTE_RANGE_PLACEHOLDER = '/ByteRange [ 0 /********** /********** /********** ]';

function indexOfAscii(haystack: Uint8Array, needle: string, from = 0): number {
  const first = needle.charCodeAt(0);
  const n = needle.length;
  outer: for (let i = from; i <= haystack.length - n; i++) {
    if (haystack[i] !== first) continue;
    for (let j = 1; j < n; j++) {
      if (haystack[i + j] !== needle.charCodeAt(j)) continue outer;
    }
    return i;
  }
  return -1;
}

function writeAscii(target: Uint8Array, offset: number, text: string): void {
  for (let i = 0; i < text.length; i++) target[offset + i] = text.charCodeAt(i);
}

/* ------------------------------------------------------------------------------------------ */
/* public API                                                                                 */
/* ------------------------------------------------------------------------------------------ */

/**
 * Sign a PDF with a PKCS#12 (.pfx/.p12) certificate, entirely in the browser.
 *
 * Produces a standard PDF signature (ISO 32000-1 12.8): a /Sig dictionary with
 * /SubFilter /adbe.pkcs7.detached, a signature form field + widget on the chosen page with a
 * visible appearance drawn into the page content, and a detached CMS SignedData (SHA-256,
 * signed contentType / messageDigest / signingTime attributes, certificate chain included)
 * over the /ByteRange. Acrobat & co. validate it; a self-signed certificate shows as
 * "unknown trust" unless the recipient trusts it. No timestamp token (TSA) and no LTV data.
 */
export async function certificateSignPdf(
  pdfFile: File,
  options: CertificateSignOptions
): Promise<Uint8Array> {
  const fileName = options.certificateFile.name.toLowerCase();
  if (!fileName.endsWith('.pfx') && !fileName.endsWith('.p12')) {
    throw new CertificateSignError('INVALID_FILE_TYPE');
  }

  const pdfDoc = await loadPdfLib(pdfFile);
  const pageNumber = options.pageNumber ?? 1;
  if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > pdfDoc.getPageCount()) {
    throw new CertificateSignError('INVALID_PAGE');
  }

  const forge = await loadForge();
  const p12Bytes = new Uint8Array(await options.certificateFile.arrayBuffer());
  const { key, signer, chain, identity } = openPkcs12(forge, p12Bytes, options.certificatePassword ?? '');

  const signingTime = options.signingTime ?? new Date();
  if (signingTime < identity.notBefore) throw new CertificateSignError('CERT_NOT_YET_VALID');
  if (signingTime > identity.notAfter) throw new CertificateSignError('CERT_EXPIRED');

  // pdf-lib rewrites the whole file (no incremental update), which would break any signature
  // already in the document - refuse instead of silently invalidating it.
  const existing = inspectSignatureFields(pdfDoc);
  if (existing.signed) throw new CertificateSignError('ALREADY_SIGNED');

  const page = pdfDoc.getPage(pageNumber - 1);
  const view = getPageView(page);
  const stampRect = await drawStamp(pdfDoc, page, view, identity, options, signingTime);

  // Placeholder big enough for the CMS: certificates dominate its size.
  const chainBytes = chain.reduce((sum, c) => sum + forge.asn1.toDer(forge.pki.certificateToAsn1(c)).length(), 0);
  const placeholderBytes = Math.max(8192, Math.ceil((chainBytes + 4096) / 1024) * 1024);

  const ctx = pdfDoc.context;
  const byteRange = PDFArray.withContext(ctx);
  byteRange.push(PDFNumber.of(0));
  for (let i = 0; i < 3; i++) byteRange.push(PDFName.of('**********'));

  const sigDict = ctx.obj({
    Type: 'Sig',
    Filter: 'Adobe.PPKLite',
    SubFilter: 'adbe.pkcs7.detached',
    ByteRange: byteRange,
    Contents: PDFHexString.of('0'.repeat(placeholderBytes * 2)),
    M: PDFString.fromDate(signingTime),
    Name: PDFHexString.fromText(identity.commonName),
  }) as PDFDict;
  if (options.reason?.trim()) sigDict.set(PDFName.of('Reason'), PDFHexString.fromText(options.reason.trim()));
  if (options.location?.trim()) sigDict.set(PDFName.of('Location'), PDFHexString.fromText(options.location.trim()));
  if (options.contactInfo?.trim()) sigDict.set(PDFName.of('ContactInfo'), PDFHexString.fromText(options.contactInfo.trim()));
  const sigRef = ctx.register(sigDict);

  const [x1, y1, x2, y2] = viewRectToPdfRect(view, stampRect);
  // The appearance itself lives in the page content; the widget carries an empty normal
  // appearance so viewers that insist on /AP (Acrobat) do not draw a default one over it.
  const apRef = ctx.register(ctx.formXObject([], { BBox: [0, 0, Math.abs(x2 - x1), Math.abs(y2 - y1)] }));
  const widgetRef = ctx.register(
    ctx.obj({
      Type: 'Annot',
      Subtype: 'Widget',
      FT: 'Sig',
      Rect: [x1, y1, x2, y2],
      V: sigRef,
      T: PDFString.of(`Signature${existing.count + 1}`),
      F: 4,
      P: page.ref,
      MK: { R: view.rotation },
      AP: { N: apRef },
      DA: PDFString.of('/Helv 0 Tf 0 g'),
    }),
  );
  page.node.addAnnot(widgetRef);
  const acroForm = pdfDoc.catalog.getOrCreateAcroForm();
  acroForm.addField(widgetRef);
  acroForm.dict.set(PDFName.of('SigFlags'), PDFNumber.of(3));

  // Plain xref + uncompressed dictionaries: the /Sig dict must be byte-searchable.
  const bytes = await pdfDoc.save({ useObjectStreams: false, updateFieldAppearances: false });

  const byteRangeAt = indexOfAscii(bytes, BYTE_RANGE_PLACEHOLDER);
  const contentsAt = indexOfAscii(bytes, '/Contents <' + '0'.repeat(32), byteRangeAt >= 0 ? byteRangeAt : 0) + '/Contents '.length;
  if (byteRangeAt < 0 || contentsAt < '/Contents '.length) {
    throw new Error('Failed to prepare the signature placeholder.');
  }
  const contentsEnd = contentsAt + placeholderBytes * 2 + 2;
  if (bytes[contentsAt] !== 0x3c || bytes[contentsEnd - 1] !== 0x3e) {
    throw new Error('Failed to prepare the signature placeholder.');
  }

  const actualByteRange = `/ByteRange [ 0 ${contentsAt} ${contentsEnd} ${bytes.length - contentsEnd} ]`;
  writeAscii(bytes, byteRangeAt, actualByteRange.padEnd(BYTE_RANGE_PLACEHOLDER.length, ' '));

  const signed = new Uint8Array(contentsAt + (bytes.length - contentsEnd));
  signed.set(bytes.subarray(0, contentsAt), 0);
  signed.set(bytes.subarray(contentsEnd), contentsAt);

  const p7 = forge.pkcs7.createSignedData();
  p7.content = forge.util.createBuffer(bytesToBinaryString(signed));
  for (const cert of chain) p7.addCertificate(cert);
  p7.addSigner({
    key,
    certificate: signer,
    digestAlgorithm: forge.pki.oids.sha256,
    authenticatedAttributes: [
      { type: forge.pki.oids.contentType, value: forge.pki.oids.data },
      { type: forge.pki.oids.messageDigest },
      { type: forge.pki.oids.signingTime, value: signingTime as unknown as string },
    ],
  });
  p7.sign({ detached: true });
  const der = forge.asn1.toDer(p7.toAsn1()).getBytes();
  if (der.length > placeholderBytes) throw new CertificateSignError('SIGNATURE_TOO_LARGE');

  writeAscii(bytes, contentsAt + 1, binaryStringToHex(der).padEnd(placeholderBytes * 2, '0'));
  return bytes;
}

/**
 * Download certificate-signed PDF
 */
export function downloadCertificateSignedPdf(
  pdfBytes: Uint8Array,
  filename: string
): void {
  const blob = new Blob([pdfBytes as BlobPart], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
