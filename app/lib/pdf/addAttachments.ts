import {
  AFRelationship,
  FileEmbedder,
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFObject,
  PDFRef,
  PDFString,
} from 'pdf-lib';
import { loadPdfLib } from './pdfErrors';

export interface AttachmentOptions {
  attachments: File[];
}

/** One (key, file specification) pair of the /EmbeddedFiles name tree. */
interface NameTreeEntry {
  key: PDFString | PDFHexString;
  value: PDFObject;
}

function keyText(key: PDFString | PDFHexString): string {
  try {
    return key.decodeText();
  } catch {
    return '';
  }
}

/** Name-tree keys are ordered by their raw bytes (PDF 32000-1 §7.9.6). */
function compareKeys(a: PDFString | PDFHexString, b: PDFString | PDFHexString): number {
  const x = a.asBytes();
  const y = b.asBytes();
  const n = Math.min(x.length, y.length);
  for (let i = 0; i < n; i++) {
    if (x[i] !== y[i]) return x[i] - y[i];
  }
  return x.length - y.length;
}

/**
 * Collects every entry of the /Names /EmbeddedFiles tree, whether it is a flat /Names array
 * or split over /Kids. Values are kept as-is (refs stay refs).
 */
function collectEntries(ctx: PDFDocument['context'], node: PDFDict, out: NameTreeEntry[], seen: Set<PDFDict>): void {
  if (seen.has(node)) return;
  seen.add(node);
  const names = node.lookupMaybe(PDFName.of('Names'), PDFArray);
  if (names) {
    for (let i = 0; i + 1 < names.size(); i += 2) {
      const key = names.lookup(i);
      if (key instanceof PDFString || key instanceof PDFHexString) {
        out.push({ key, value: names.get(i + 1) });
      }
    }
  }
  const kids = node.lookupMaybe(PDFName.of('Kids'), PDFArray);
  if (kids) {
    for (let i = 0; i < kids.size(); i++) {
      const kid = kids.lookupMaybe(i, PDFDict);
      if (kid) collectEntries(ctx, kid, out, seen);
    }
  }
}

function embeddedFilesRoot(pdfDoc: PDFDocument): PDFDict {
  const ctx = pdfDoc.context;
  let names = pdfDoc.catalog.lookupMaybe(PDFName.of('Names'), PDFDict);
  if (!names) {
    names = ctx.obj({});
    pdfDoc.catalog.set(PDFName.of('Names'), names);
  }
  let root = names.lookupMaybe(PDFName.of('EmbeddedFiles'), PDFDict);
  if (!root) {
    root = ctx.obj({});
    names.set(PDFName.of('EmbeddedFiles'), ctx.register(root));
  }
  return root;
}

/** `notes.txt` -> `notes (2).txt`, `notes (3).txt`, ... until the name is unused. */
function uniqueName(name: string, taken: Set<string>): string {
  if (!taken.has(name)) return name;
  const dot = name.lastIndexOf('.');
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  for (let n = 2; ; n++) {
    const candidate = `${base} (${n})${ext}`;
    if (!taken.has(candidate)) return candidate;
  }
}

function safeDate(ms: number): Date | undefined {
  if (!Number.isFinite(ms) || ms <= 0) return undefined;
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

/**
 * Embed files into the PDF's /EmbeddedFiles name tree (what readers show in their attachments
 * panel). Existing attachments are kept; a /Kids tree is flattened into one sorted /Names array
 * so every reader lists old and new files alike.
 */
export async function addAttachments(
  file: File,
  options: AttachmentOptions
): Promise<Uint8Array> {
  const { attachments } = options;

  if (!attachments || attachments.length === 0) {
    throw new Error('At least one attachment file is required');
  }

  const pdfDoc = await loadPdfLib(file);
  const ctx = pdfDoc.context;

  const root = embeddedFilesRoot(pdfDoc);
  const entries: NameTreeEntry[] = [];
  collectEntries(ctx, root, entries, new Set());
  const taken = new Set(entries.map((e) => keyText(e.key)));

  let af = pdfDoc.catalog.lookupMaybe(PDFName.of('AF'), PDFArray);
  if (!af) {
    af = ctx.obj([]);
    pdfDoc.catalog.set(PDFName.of('AF'), af);
  }

  for (const attachment of attachments) {
    const bytes = new Uint8Array(await attachment.arrayBuffer());
    const original = (attachment.name || 'attachment').replace(/[\\/]+/g, '_');
    const name = uniqueName(original, taken);
    taken.add(name);
    const embedder = FileEmbedder.for(bytes, name, {
      mimeType: attachment.type || 'application/octet-stream',
      description: original,
      creationDate: safeDate(attachment.lastModified),
      modificationDate: safeDate(attachment.lastModified),
      afRelationship: AFRelationship.Unspecified,
    });
    const specRef: PDFRef = await embedder.embedIntoContext(ctx);
    entries.push({ key: PDFHexString.fromText(name), value: specRef });
    af.push(specRef);
  }

  entries.sort((a, b) => compareKeys(a.key, b.key));
  const flat = ctx.obj([]);
  for (const e of entries) {
    flat.push(e.key);
    flat.push(e.value);
  }
  root.set(PDFName.of('Names'), flat);
  root.delete(PDFName.of('Kids'));
  root.delete(PDFName.of('Limits'));

  return pdfDoc.save();
}

/**
 * Download PDF with attachments
 */
export function downloadAttachedPdf(pdfBytes: Uint8Array, filename: string): void {
  const blob = new Blob([pdfBytes as BlobPart], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename.endsWith('.pdf') ? filename : `${filename}.pdf`;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
