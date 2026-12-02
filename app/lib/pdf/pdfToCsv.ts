import { parseNumberCellDetailed } from './textLayout';
import { extractTables } from './tableExtract';

export type CsvDelimiter = ',' | ';' | '\t' | '|';
export type CsvQuoteChar = '"' | "'";

export interface PdfToCsvOptions {
  pageRange?: string; // Optional page range (e.g., "1-5", "1,3,5", "all")
  delimiter?: CsvDelimiter | string; // default ','
  quoteChar?: CsvQuoteChar | string; // default '"'
  separateFiles?: boolean; // one CSV per page (default: false, one combined CSV)
  /** Prefix the file with the UTF-8 byte order mark so Excel reads accents/Cyrillic (default true). */
  bom?: boolean;
  /**
   * Neutralise spreadsheet formula injection: a cell that starts with = + - @ (and is not a
   * number) gets a leading apostrophe so Excel/LibreOffice show it as text (default true).
   */
  neutralizeFormulas?: boolean;
}

export interface CsvFile {
  bytes: Uint8Array;
  filename: string;
}

const UTF8_BOM = '﻿';
const LINE_BREAK = '\r\n'; // RFC 4180
const FORMULA_START = /^[=+\-@\t\r]/;

/** True for text a spreadsheet would evaluate rather than display. */
function looksLikeFormula(value: string): boolean {
  if (!FORMULA_START.test(value)) return false;
  if (value === '-') return false; // common "empty cell" marker
  return parseNumberCellDetailed(value) === null; // "-5.20", "+12%", "-1,234.50" are numbers
}

/** RFC 4180 field: quoted when it holds the delimiter, the quote character or a line break. */
export function escapeCsvField(
  value: string,
  delimiter = ',',
  quoteChar = '"',
  neutralizeFormulas = true
): string {
  let field = value;
  let mustQuote = false;
  if (neutralizeFormulas && looksLikeFormula(field)) {
    field = `'${field}`;
    mustQuote = true;
  }
  if (mustQuote || field.includes(delimiter) || field.includes(quoteChar) || /[\r\n]/.test(field)) {
    return `${quoteChar}${field.split(quoteChar).join(quoteChar + quoteChar)}${quoteChar}`;
  }
  return field;
}

/** Table (ragged rows allowed) -> CSV text; every row is padded to the widest row. */
export function tableToCsv(
  table: string[][],
  delimiter = ',',
  quoteChar = '"',
  neutralizeFormulas = true
): string {
  if (table.length === 0) return '';
  const width = table.reduce((max, row) => Math.max(max, row.length), 0);
  return table
    .map((row) => {
      const cells: string[] = [];
      for (let i = 0; i < width; i++) cells.push(escapeCsvField(String(row[i] ?? ''), delimiter, quoteChar, neutralizeFormulas));
      return cells.join(delimiter);
    })
    .join(LINE_BREAK);
}

/**
 * Convert PDF tables to CSV. Returns one file per page (separateFiles) or a single combined
 * CSV with "Page N" marker rows between pages. Throws when the selected pages hold no
 * selectable text (scans) or when the page range is invalid.
 */
export async function pdfToCsv(file: File, options: PdfToCsvOptions = {}): Promise<CsvFile[]> {
  const {
    pageRange,
    delimiter = ',',
    quoteChar = '"',
    separateFiles = false,
    bom = true,
    neutralizeFormulas = true,
  } = options;
  if (!delimiter || delimiter === quoteChar) throw new Error('The CSV delimiter and quote character must differ.');

  const tables = await extractTables(file, pageRange);
  const baseName = file.name.replace(/\.pdf$/i, '');
  const encode = (csv: string) => new TextEncoder().encode((bom ? UTF8_BOM : '') + csv);

  if (separateFiles) {
    return tables.map(({ page, rows }) => ({
      bytes: encode(tableToCsv(rows, delimiter, quoteChar, neutralizeFormulas)),
      filename: `${baseName}_page_${page}.csv`,
    }));
  }

  const combined: string[][] = [];
  tables.forEach(({ page, rows }, i) => {
    if (tables.length > 1) combined.push([`Page ${page}`]);
    combined.push(...rows);
    if (i < tables.length - 1) combined.push([]);
  });
  return [{ bytes: encode(tableToCsv(combined, delimiter, quoteChar, neutralizeFormulas)), filename: `${baseName}.csv` }];
}

/**
 * Convert CSV string to Uint8Array (UTF-8 encoded)
 */
export function csvToUint8Array(csv: string): Uint8Array {
  const encoder = new TextEncoder();
  return encoder.encode(csv);
}

/**
 * Download CSV file
 */
export function downloadCsv(csvBytes: Uint8Array, filename: string): void {
  const blob = new Blob([csvBytes as BlobPart], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename.endsWith('.csv') ? filename : `${filename}.csv`;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

/**
 * Download multiple CSV files as ZIP
 */
export async function downloadCsvFiles(csvFiles: CsvFile[], zipFilename: string = 'csv_files.zip'): Promise<void> {
  if (csvFiles.length === 0) {
    throw new Error('No CSV files to download');
  }

  if (csvFiles.length === 1) {
    downloadCsv(csvFiles[0].bytes, csvFiles[0].filename);
    return;
  }

  const jszipModule = await import('jszip');
  const JSZip = jszipModule.default || jszipModule;
  const zip = new JSZip();
  csvFiles.forEach(({ bytes, filename }) => {
    const csvFilename = filename.endsWith('.csv') ? filename : `${filename}.csv`;
    zip.file(csvFilename, bytes);
  });

  const zipBlob = await zip.generateAsync({ type: 'blob' });
  const url = URL.createObjectURL(zipBlob);
  const link = document.createElement('a');
  link.href = url;
  link.download = zipFilename.endsWith('.zip') ? zipFilename : `${zipFilename}.zip`;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
