/**
 * convert-c verifier probes: extra scenarios checked while verifying the auditor's findings.
 * Scenarios the auditor-era code got wrong; all green since the tableExtract rewrite.
 */
import { describe, it, expect } from 'vitest';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { pdfToCsv } from '@/app/lib/pdf/pdfToCsv';
import { pdfToExcel } from '@/app/lib/pdf/pdfToExcel';
import { toFile } from '../helpers/fixtures';
import { A4, BASIC_ROWS, tablePdf, textlessPdf, parseCsv, trimRows, readXlsx, unordered } from './convert-c.fixtures';

const decode = (b: Uint8Array) => new TextDecoder().decode(b);

async function csvRows(bytes: Uint8Array, opts: Record<string, unknown> = {}) {
  const [file] = await pdfToCsv(toFile(bytes, 'probe.pdf'), opts as any);
  return trimRows(parseCsv(decode(file.bytes)));
}

describe('convert-c verifier probes', () => {
  it('control for row-merge: the same table with 13pt leading (just above 0.015 x A4 height = 12.6pt) converts fine', async () => {
    // Proves the auditor's 12pt fixture fails because of the page-relative threshold, not because of the fixture.
    const ok = await csvRows(await tablePdf([BASIC_ROWS], { rowStep: 13, fontSize: 10 }));
    expect(unordered(ok)).toEqual(unordered(BASIC_ROWS));
  });

  it('even LEFT-aligned columns whose x differs by ~1% of the page width duplicate values', async () => {
    // Same visual column, but the header is indented by 6pt (very common: padded header cells).
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage(A4);
    const rows = [
      ['Name', 'Qty', 'Price'],
      ['Apple', '3', '1.20'],
      ['Banana', '12', '0.50'],
    ];
    rows.forEach((row, r) => {
      row.forEach((cell, c) => {
        const indent = r === 0 ? 6 : 0;
        page.drawText(cell, { x: 60 + c * 160 + indent, y: 760 - r * 24, size: 12, font });
      });
    });
    const out = await csvRows(await doc.save());
    expect(unordered(out)).toEqual(unordered(rows));
  });

  it('indented prose: every line survives exactly once (indent levels may land in different columns - debatable, not filed as a bug)', async () => {
    // Three different left x positions (heading, paragraph, indented bullet) => "isLikelyTable" => sparse grid.
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage(A4);
    const lines: Array<[number, string]> = [
      [60, 'Quarterly report'],
      [60, 'Revenue grew in every region.'],
      [90, 'Europe was the strongest market.'],
      [120, 'Germany led the growth.'],
      [60, 'Outlook remains positive.'],
    ];
    lines.forEach(([x, text], i) => page.drawText(text, { x, y: 760 - i * 24, size: 12, font }));
    const out = await csvRows(await doc.save());
    const nonEmpty = out.map((row) => row.filter((c) => c !== ''));
    expect(unordered(nonEmpty)).toEqual(unordered(lines.map(([, t]) => [t])));
  });

  it('combined CSV of a multi page PDF carries "Page N" marker rows (documented in the FAQ)', async () => {
    const [file] = await pdfToCsv(toFile(await tablePdf([BASIC_ROWS, BASIC_ROWS]), 'two.pdf'));
    const text = decode(file.bytes);
    expect(text).toMatch(/^Page 1/);
    expect(text).toMatch(/\nPage 2/);
  });

  it('a 2-page text-less (scanned) PDF is rejected - today the "Page N" markers hide the emptiness and even the apology is skipped', async () => {
    // pdfToCsv only appends its "No table data found" note when the CSV text is blank. With more than one page the
    // combined CSV holds "Page 1" / "Page 2" marker rows, so the check never fires and the user gets a CSV of markers.
    const outcome = await pdfToCsv(toFile(await textlessPdf(2), 'scan2.pdf')).then(
      (files) => ({ resolved: true, files: files.map((f) => ({ name: f.filename, text: decode(f.bytes) })) }),
      (err: Error) => ({ resolved: false, message: err.message }),
    );
    expect(outcome).toMatchObject({ resolved: false });
  });

  it('a PDF where only SOME pages are text-less still converts (guard for the textless fix: do not throw on mixed documents)', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const p1 = doc.addPage(A4);
    BASIC_ROWS.forEach((row, r) => row.forEach((cell, c) => p1.drawText(cell, { x: 60 + c * 160, y: 760 - r * 24, size: 12, font })));
    doc.addPage(A4); // blank / scanned page
    const bytes = await doc.save();
    const rows = await csvRows(bytes);
    for (const row of BASIC_ROWS) expect(unordered(rows)).toContain(JSON.stringify(row));
    const sheets = await readXlsx(await pdfToExcel(toFile(bytes, 'mixed.pdf')));
    expect(sheets.map((s) => s.name).slice(0, 2)).toEqual(['Page 1', 'Page 2']);
  });

  it('xlsx guard for the numbers-as-text fix: 20-digit account numbers and leading-zero codes must stay exact text', async () => {
    const table = [
      ['Account', 'Code', 'Amount'],
      ['12345678901234567890', '01001', '1,234.99'],
      ['98765432109876543210', '79000', '-5.20'],
    ];
    const [sheet] = await readXlsx(await pdfToExcel(toFile(await tablePdf([table]), 'acc.pdf')));
    const flat = sheet.rows.flat().map(String);
    expect(flat).toContain('12345678901234567890');
    expect(flat).toContain('01001');
  });
});
