import {
  renderFlowToPdf,
  resolveFlowPage,
  ConvertToPdfError,
  type FlowBlock,
  type FlowCell,
  type FlowOrientation,
  type FlowPageSize,
  type FlowRow,
} from './htmlFlowLayout';

export interface ExcelToPdfOptions {
  /** 0-based indices into the workbook's sheet list. Default: every visible sheet. */
  sheets?: number[];
  pageSize?: FlowPageSize;
  orientation?: FlowOrientation;
  /**
   * Scale a sheet that is wider than the page down to the page width (never below ~6pt text);
   * anything still too wide is split into column bands, each on its own pages with the header
   * row repeated. Rows always paginate - nothing is ever squeezed vertically.
   */
  fitToPage?: boolean;
}

export interface ExcelSheetInfo {
  index: number;
  name: string;
  hidden: boolean;
  rows: number;
  columns: number;
}

export interface ExcelToPdfReport {
  bytes: Uint8Array;
  pageCount: number;
  /** Distinct characters no available font could draw (replaced with "?"). */
  missingCharacters: string[];
  /** Names of the sheets that produced pages (empty sheets are skipped). */
  sheets: string[];
}

const BASE_FONT_SIZE = 9;
/** fitToPage never shrinks the 9pt base below 6pt; wider sheets are split into bands instead. */
const MIN_SCALE = 0.67;
const MARGIN = 36;
const CELL_PAD = 4;
const MIN_COLUMN_WIDTH = 28;
const MAX_AUTO_COLUMN_WIDTH = 220;
/** Populated cells per sheet the browser can lay out in reasonable time/memory. */
const MAX_CELLS = 250_000;

type XlsxModule = any;

interface GridCell {
  text: string;
  numeric: boolean;
}

interface Grid {
  name: string;
  rows: GridCell[][];
  /** Width in pt from the sheet's own column widths, or null when the sheet has none for that column. */
  columnWidths: Array<number | null>;
  /** Horizontal merges: the cell at [r][c] spans `span` columns. */
  merges: Array<{ r: number; c: number; span: number }>;
}

async function loadXlsx(): Promise<XlsxModule> {
  try {
    return await import('xlsx');
  } catch {
    throw new ConvertToPdfError('XLSX_ENGINE_UNAVAILABLE', 'The spreadsheet engine could not be loaded. Check your connection, reload the page and try again.');
  }
}

const FOREIGN_SIGNATURES: number[][] = [
  [0x25, 0x50, 0x44, 0x46], // %PDF
  [0x89, 0x50, 0x4e, 0x47], // PNG
  [0xff, 0xd8, 0xff], // JPEG
  [0x47, 0x49, 0x46, 0x38], // GIF8
  [0x52, 0x49, 0x46, 0x46], // RIFF (webp/wav/avi)
  [0x7b, 0x5c, 0x72, 0x74, 0x66], // {\rtf
  [0x1f, 0x8b], // gzip
  [0x52, 0x61, 0x72, 0x21], // Rar!
  [0x37, 0x7a, 0xbc, 0xaf], // 7z
];

function hasSignature(bytes: Uint8Array, sig: number[]): boolean {
  if (bytes.length < sig.length) return false;
  for (let i = 0; i < sig.length; i++) if (bytes[i] !== sig[i]) return false;
  return true;
}

function notWorkbook(): ConvertToPdfError {
  return new ConvertToPdfError(
    'XLSX_NOT_WORKBOOK',
    'This file is not an Excel workbook (or it is damaged). Please upload an .xlsx or .xls file.',
  );
}

async function readWorkbook(file: File): Promise<{ XLSX: XlsxModule; workbook: any }> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!bytes.length) {
    throw new ConvertToPdfError('XLSX_EMPTY_FILE', 'This file is empty (0 bytes). Please upload a spreadsheet that contains data.');
  }
  // SheetJS happily parses a PDF or an image as CSV text; refuse the formats we can recognise.
  // Text-based "Excel exports" (HTML tables, CSV/TSV, SpreadsheetML) stay accepted on purpose.
  if (FOREIGN_SIGNATURES.some((sig) => hasSignature(bytes, sig))) throw notWorkbook();
  const XLSX = await loadXlsx();
  let workbook: any;
  try {
    workbook = XLSX.read(bytes, { type: 'array', cellStyles: true });
  } catch {
    throw notWorkbook();
  }
  if (!workbook || !Array.isArray(workbook.SheetNames) || !workbook.SheetNames.length) throw notWorkbook();
  return { XLSX, workbook };
}

function isHiddenSheet(workbook: any, index: number): boolean {
  const state = workbook?.Workbook?.Sheets?.[index]?.Hidden;
  return typeof state === 'number' && state > 0;
}

function formatCell(XLSX: XlsxModule, cell: any): string {
  if (!cell) return '';
  let text: string;
  try {
    text = XLSX.utils.format_cell(cell);
  } catch {
    text = typeof cell.w === 'string' ? cell.w : String(cell.v ?? '');
  }
  if (typeof text !== 'string') text = String(text ?? '');
  return text.replace(/\r\n?/g, '\n');
}

function columnWidthPt(col: any): number | null {
  if (!col || col.hidden) return null;
  if (typeof col.wpx === 'number' && col.wpx > 0) return col.wpx * 0.75;
  if (typeof col.wch === 'number' && col.wch > 0) return col.wch * 5.25 + 5;
  if (typeof col.width === 'number' && col.width > 0) return col.width * 5.25 + 5;
  return null;
}

/** Reads the used range into a trimmed text grid; null when the sheet holds no values. */
function readGrid(XLSX: XlsxModule, ws: any, name: string): Grid | null {
  if (!ws || typeof ws['!ref'] !== 'string') return null;
  const populated = Object.keys(ws).filter((k) => k.charAt(0) !== '!').length;
  if (populated > MAX_CELLS) throw tooLarge(name, populated);
  const range = XLSX.utils.decode_range(ws['!ref']);
  const rowCount = range.e.r - range.s.r + 1;
  const colCount = range.e.c - range.s.c + 1;
  if (rowCount * colCount > MAX_CELLS * 8) throw tooLarge(name, rowCount * colCount);

  const hiddenRows = new Set<number>();
  const rowProps: any[] = Array.isArray(ws['!rows']) ? ws['!rows'] : [];
  rowProps.forEach((p, i) => {
    if (p && p.hidden) hiddenRows.add(i);
  });
  const colProps: any[] = Array.isArray(ws['!cols']) ? ws['!cols'] : [];
  const visibleCols: number[] = [];
  for (let c = range.s.c; c <= range.e.c; c++) if (!(colProps[c] && colProps[c].hidden)) visibleCols.push(c);
  if (!visibleCols.length) return null;

  const rows: GridCell[][] = [];
  const rowIndexOf = new Map<number, number>();
  for (let r = range.s.r; r <= range.e.r; r++) {
    if (hiddenRows.has(r)) continue;
    const row: GridCell[] = [];
    for (const c of visibleCols) {
      const cell = ws[XLSX.utils.encode_cell({ r, c })];
      row.push({ text: formatCell(XLSX, cell), numeric: !!cell && cell.t === 'n' });
    }
    rowIndexOf.set(r, rows.length);
    rows.push(row);
  }

  // Trim trailing empty rows and columns (the used range often extends past the data).
  while (rows.length && rows[rows.length - 1].every((c) => !c.text)) rows.pop();
  if (!rows.length) return null;
  let lastCol = -1;
  for (const row of rows) for (let c = row.length - 1; c > lastCol; c--) if (row[c].text) lastCol = Math.max(lastCol, c);
  if (lastCol < 0) return null;
  const cols = visibleCols.slice(0, lastCol + 1);
  for (const row of rows) row.length = cols.length;

  const columnWidths = cols.map((c) => columnWidthPt(colProps[c]));
  const colIndexOf = new Map<number, number>();
  cols.forEach((c, i) => colIndexOf.set(c, i));

  const merges: Grid['merges'] = [];
  const rawMerges: any[] = Array.isArray(ws['!merges']) ? ws['!merges'] : [];
  for (const m of rawMerges) {
    if (!m || !m.s || !m.e || m.e.c <= m.s.c) continue;
    const r = rowIndexOf.get(m.s.r);
    const c = colIndexOf.get(m.s.c);
    if (r === undefined || c === undefined) continue;
    let span = 0;
    for (let cc = m.s.c; cc <= m.e.c; cc++) if (colIndexOf.has(cc)) span++;
    if (span > 1) merges.push({ r, c, span });
  }
  return { name, rows, columnWidths, merges };
}

function tooLarge(name: string, cells: number): ConvertToPdfError {
  return new ConvertToPdfError(
    'XLSX_TOO_LARGE',
    `Sheet "${name}" has about ${cells.toLocaleString('en-US')} cells, which is too large to convert in the browser (limit ${MAX_CELLS.toLocaleString('en-US')} cells). Split the sheet or convert a smaller range.`,
  );
}

/** Column widths in pt: the sheet's own widths where set, otherwise sized from the longest line of content. */
function resolveColumnWidths(grid: Grid, maxWidth: number): number[] {
  const columns = grid.rows[0].length;
  const widths: number[] = [];
  for (let c = 0; c < columns; c++) {
    let width = grid.columnWidths[c];
    if (width === null) {
      let longest = 0;
      for (const row of grid.rows) {
        const cell = row[c];
        if (!cell || !cell.text) continue;
        for (const line of cell.text.split('\n')) longest = Math.max(longest, line.length);
      }
      // ~0.72em per character over-estimates Helvetica (and covers DejaVu's wider Cyrillic); the
      // layout wraps anyway when a cell still does not fit.
      width = Math.min(MAX_AUTO_COLUMN_WIDTH, longest * BASE_FONT_SIZE * 0.72 + 2 * CELL_PAD);
    }
    widths.push(Math.min(maxWidth, Math.max(MIN_COLUMN_WIDTH, width)));
  }
  return widths;
}

/** Greedy split of the columns into bands that each fit the page width. */
function splitBands(widths: number[], maxWidth: number): Array<{ start: number; end: number }> {
  const bands: Array<{ start: number; end: number }> = [];
  let start = 0;
  let acc = 0;
  for (let c = 0; c < widths.length; c++) {
    if (c > start && acc + widths[c] > maxWidth + 0.01) {
      bands.push({ start, end: c });
      start = c;
      acc = 0;
    }
    acc += widths[c];
  }
  bands.push({ start, end: widths.length });
  return bands;
}

function sheetBlocks(grid: Grid, contentWidth: number, fitToPage: boolean, showTitle: boolean): FlowBlock[] {
  const blocks: FlowBlock[] = [];
  if (showTitle) blocks.push({ type: 'heading', level: 4, runs: [{ text: `Sheet: ${grid.name}` }] });

  const natural = resolveColumnWidths(grid, contentWidth);
  const total = natural.reduce((a, b) => a + b, 0);
  const scale = fitToPage && total > contentWidth ? Math.max(MIN_SCALE, contentWidth / total) : 1;
  const widths = natural.map((w) => w * scale);
  const fontSize = BASE_FONT_SIZE * scale;
  const bands = splitBands(widths, contentWidth);
  const hasHeader = grid.rows.length > 1;

  const mergeAt = new Map<string, number>();
  const covered = new Set<string>();
  for (const m of grid.merges) {
    mergeAt.set(`${m.r}:${m.c}`, m.span);
    for (let k = 1; k < m.span; k++) covered.add(`${m.r}:${m.c + k}`);
  }

  bands.forEach((band, b) => {
    if (b > 0) blocks.push({ type: 'page-break' });
    const rows: FlowRow[] = grid.rows.map((row, r) => {
      const cells: FlowCell[] = [];
      for (let c = band.start; c < band.end; c++) {
        if (covered.has(`${r}:${c}`) && c > band.start) continue;
        const span = Math.min(mergeAt.get(`${r}:${c}`) ?? 1, band.end - c);
        const cell = row[c];
        cells.push({
          runs: cell && cell.text ? [{ text: cell.text }] : [],
          header: hasHeader && r === 0,
          colSpan: span > 1 ? span : undefined,
          align: cell && cell.numeric ? 'right' : undefined,
        });
      }
      return { cells, header: hasHeader && r === 0 };
    });
    blocks.push({ type: 'table', rows, headerRows: hasHeader ? 1 : 0, columnWidths: widths.slice(band.start, band.end), fontSize });
  });
  return blocks;
}

/** Sheet names and sizes for the UI's sheet picker (hidden sheets are flagged, not removed). */
export async function listExcelSheets(file: File): Promise<ExcelSheetInfo[]> {
  const { XLSX, workbook } = await readWorkbook(file);
  return (workbook.SheetNames as string[]).map((name, index) => {
    const ws = workbook.Sheets[name];
    let rows = 0;
    let columns = 0;
    if (ws && typeof ws['!ref'] === 'string') {
      const range = XLSX.utils.decode_range(ws['!ref']);
      rows = range.e.r - range.s.r + 1;
      columns = range.e.c - range.s.c + 1;
      if (rows === 1 && columns === 1 && !ws[XLSX.utils.encode_cell(range.s)]) rows = columns = 0;
    }
    return { index, name, hidden: isHiddenSheet(workbook, index), rows, columns };
  });
}

/**
 * Convert Excel (XLSX/XLS and text-based exports) to PDF: each selected sheet starts on a new page,
 * cell values are printed as Excel formats them (dates, currency, percent, booleans, formula
 * results), rows paginate, wrapped cells grow their row, and wide sheets are scaled to the page
 * width and/or split into column bands with the header row repeated.
 */
export async function excelToPdfWithReport(file: File, options: ExcelToPdfOptions = {}): Promise<ExcelToPdfReport> {
  const { sheets, pageSize = 'A4', orientation = 'portrait', fitToPage = true } = options;
  const { XLSX, workbook } = await readWorkbook(file);
  const names: string[] = workbook.SheetNames;

  let indices: number[];
  if (sheets) {
    const seen = new Set<number>();
    indices = sheets.filter((i) => Number.isInteger(i) && i >= 0 && i < names.length && !seen.has(i) && seen.add(i));
    if (!indices.length) {
      throw new ConvertToPdfError('XLSX_NO_SHEETS_SELECTED', 'Select at least one sheet to convert.');
    }
  } else {
    indices = names.map((_, i) => i).filter((i) => !isHiddenSheet(workbook, i));
  }

  const grids: Grid[] = [];
  for (const i of indices) {
    const grid = readGrid(XLSX, workbook.Sheets[names[i]], names[i]);
    if (grid) grids.push(grid);
  }
  if (!grids.length) {
    throw new ConvertToPdfError('XLSX_NO_DATA', 'The workbook contains no data to convert (the selected sheets are empty).');
  }

  const page = resolveFlowPage(pageSize, orientation);
  const contentWidth = page.width - 2 * MARGIN;
  const blocks: FlowBlock[] = [];
  grids.forEach((grid, i) => {
    if (i > 0) blocks.push({ type: 'page-break' });
    blocks.push(...sheetBlocks(grid, contentWidth, fitToPage, grids.length > 1));
  });

  const report = await renderFlowToPdf(blocks, { pageSize, orientation, margin: MARGIN, fontSize: BASE_FONT_SIZE });
  return {
    bytes: report.bytes,
    pageCount: report.pageCount,
    missingCharacters: report.missingCharacters,
    sheets: grids.map((g) => g.name),
  };
}

/** Convert Excel to PDF (bytes only; see `excelToPdfWithReport` for warnings). */
export async function excelToPdf(file: File, options: ExcelToPdfOptions = {}): Promise<Uint8Array> {
  return (await excelToPdfWithReport(file, options)).bytes;
}

/**
 * Download PDF file
 */
export function downloadPdf(pdfBytes: Uint8Array, filename: string): void {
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
