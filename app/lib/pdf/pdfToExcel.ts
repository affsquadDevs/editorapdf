import { parseNumberCellDetailed } from './textLayout';
import { extractTables } from './tableExtract';

export interface PdfToExcelOptions {
  pageRange?: string; // Optional page range (e.g., "1-5", "1,3,5", "all")
}

type CellValue = string | number;

/**
 * Plain numbers ("3", "1.20", "1,234.99", "-5", "(12.5)") become numeric cells so SUM/sort
 * work; percentages, currency amounts, dates, leading-zero codes and >15-digit ids stay text.
 */
function toCellValue(cell: string): { value: CellValue; format?: string } {
  const parsed = parseNumberCellDetailed(cell);
  if (!parsed || parsed.kind !== 'number') return { value: cell };
  // Keep the written precision: "1.20" displays as 1.20, not 1.2.
  const format = parsed.decimals > 0 ? `0.${'0'.repeat(parsed.decimals)}` : undefined;
  return { value: parsed.value, format };
}

/**
 * Convert PDF tables to an XLSX workbook with one "Page N" sheet per converted page.
 * Throws when the selected pages hold no selectable text (scans) or the range is invalid.
 */
export async function pdfToExcel(file: File, options: PdfToExcelOptions = {}): Promise<Uint8Array> {
  const XLSX = await import('xlsx');
  const tables = await extractTables(file, options.pageRange);

  const workbook = XLSX.utils.book_new();
  for (const { page, rows } of tables) {
    const cells = rows.map((row) => row.map(toCellValue));
    const aoa: CellValue[][] = cells.length ? cells.map((row) => row.map((c) => c.value)) : [['']];
    const worksheet = XLSX.utils.aoa_to_sheet(aoa);

    cells.forEach((row, r) =>
      row.forEach((cell, c) => {
        if (!cell.format) return;
        const ref = worksheet[XLSX.utils.encode_cell({ r, c })];
        if (ref) ref.z = cell.format;
      })
    );

    const columnCount = rows.reduce((max, row) => Math.max(max, row.length), 0);
    worksheet['!cols'] = Array.from({ length: columnCount }, (_, col) => {
      const longest = rows.reduce((max, row) => Math.max(max, String(row[col] ?? '').length), 0);
      return { wch: Math.min(Math.max(longest, 10), 50) };
    });

    XLSX.utils.book_append_sheet(workbook, worksheet, `Page ${page}`);
  }

  const xlsxBuffer = XLSX.write(workbook, { type: 'array', bookType: 'xlsx' });
  return new Uint8Array(xlsxBuffer);
}

/**
 * Download Excel file
 */
export function downloadExcel(xlsxBytes: Uint8Array, filename: string): void {
  const blob = new Blob([xlsxBytes as BlobPart], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename.endsWith('.xlsx') ? filename : `${filename}.xlsx`;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
