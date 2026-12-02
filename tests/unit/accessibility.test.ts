/**
 * accessibility (HIDDEN tool - /tools/accessibility is a 404). Lib-level audit of
 * app/lib/pdf/accessibilityCheck.ts. MOSTLY A STUB: only "has any text on the first 3 pages" is
 * measured; title / tags / bookmarks issues are pushed unconditionally and hasTitle / hasTags /
 * hasBookmarks are hard-coded false, so every text PDF scores exactly 40 and every scan 10.
 */
import { describe, it, expect } from 'vitest';
import { PDFDocument, PDFName } from 'pdf-lib';
import { checkAccessibility } from '@/app/lib/pdf/accessibilityCheck';
import { makePdf, makeOutlinePdf, toFile } from '../helpers/fixtures';

describe('checkAccessibility - the one real check', () => {
  it('text PDF => textAccessible true, no "image-based" issue', async () => {
    const report = await checkAccessibility(toFile(await makePdf({ pages: 2 }), 'in.pdf'));
    expect(report.textAccessible).toBe(true);
    expect(report.issues.map((i) => i.type)).not.toContain('missing-alt-text');
  });

  it('PDF without any text => flagged as image-based', async () => {
    const doc = await PDFDocument.create();
    doc.addPage();
    const report = await checkAccessibility(toFile(await doc.save(), 'blank.pdf'));
    expect(report.textAccessible).toBe(false);
    expect(report.issues.find((i) => i.severity === 'error' && /image-based/i.test(i.message))).toBeTruthy();
  });
});

describe('checkAccessibility - defects (hard-coded findings reported as facts)', () => {
  it('BUG wrong-output: a PDF that HAS a title is not told "PDF title should be set"', async () => {
    const report = await checkAccessibility(toFile(await makePdf({ pages: 1, title: 'Annual Report 2025' }), 'in.pdf'));
    expect(report.hasTitle).toBe(true);
    expect(report.issues.map((i) => i.type)).not.toContain('missing-title');
  });

  it('BUG wrong-output: a PDF that HAS bookmarks is not told "Consider adding bookmarks"', async () => {
    const bytes = await makeOutlinePdf([{ title: 'Chapter 1', pageIndex: 0 }, { title: 'Chapter 2', pageIndex: 1 }], { pages: 2 });
    const report = await checkAccessibility(toFile(bytes, 'in.pdf'));
    expect(report.hasBookmarks).toBe(true);
    expect(report.issues.map((i) => i.type)).not.toContain('no-bookmarks');
  });

  it('BUG wrong-output: a tagged PDF (/MarkInfo /Marked true + /StructTreeRoot) is not told it has no tags', async () => {
    const doc = await PDFDocument.create();
    doc.addPage().drawText('Tagged');
    doc.catalog.set(PDFName.of('MarkInfo'), doc.context.obj({ Marked: true }));
    doc.catalog.set(PDFName.of('StructTreeRoot'), doc.context.register(doc.context.obj({ Type: 'StructTreeRoot' })));
    const report = await checkAccessibility(toFile(await doc.save(), 'tagged.pdf'));
    expect(report.hasTags).toBe(true);
    expect(report.issues.map((i) => i.type)).not.toContain('no-tags');
  });

  it('BUG wrong-output: the score depends on the document (today every text PDF scores exactly 40)', async () => {
    const poor = await checkAccessibility(toFile(await makePdf({ pages: 1 }), 'poor.pdf'));
    const better = await checkAccessibility(
      toFile(await makeOutlinePdf([{ title: 'Intro', pageIndex: 0 }], { pages: 1, title: 'Good Title' }), 'better.pdf'),
    );
    expect(better.score).toBeGreaterThan(poor.score);
  });
});
