import { describe, it, expect } from 'vitest';
import { pdfToCsv, type PdfToCsvOptions } from '@/app/lib/pdf/pdfToCsv';
import { makeTablePdf, makePdf, toFile } from '../helpers/fixtures';
import {
  BASIC_ROWS,
  tablePdf,
  rotatedTablePdf,
  offsetBoxTablePdf,
  textlessPdf,
  passwordProtectedPdf,
  cyrillicTablePdf,
  parseCsv,
  trimRows,
  unordered,
} from './convert-c.fixtures';

const decode = (b: Uint8Array) => new TextDecoder().decode(b);

async function convert(bytes: Uint8Array, opts: PdfToCsvOptions = {}, name = 'table.pdf') {
  const files = await pdfToCsv(toFile(bytes, name), opts);
  return files.map((f) => ({ filename: f.filename, text: decode(f.bytes), bytes: f.bytes }));
}

async function rowsOf(bytes: Uint8Array, opts: PdfToCsvOptions = {}) {
  const [file] = await convert(bytes, opts);
  return trimRows(parseCsv(file.text, opts.delimiter ?? ','));
}

const SECOND_PAGE = [
  ['Code', 'City', 'Zip'],
  ['K1', 'Kyiv', '01001'],
  ['L2', 'Lviv', '79000'],
];

describe('pdfToCsv - basic table', () => {
  it('puts every value in the right column (row order ignored)', async () => {
    expect(unordered(await rowsOf(await makeTablePdf()))).toEqual(unordered(BASIC_ROWS));
  });

  it('rows come out top-to-bottom like on the page (header first)', async () => {
    expect(await rowsOf(await makeTablePdf())).toEqual(BASIC_ROWS);
  });

  it('names the output after the PDF, whatever the case of the extension', async () => {
    const [file] = await convert(await makeTablePdf(), {}, 'Report Q3.PDF');
    expect(file.filename).toBe('Report Q3.csv');
  });
});

describe('pdfToCsv - table layouts real documents use', () => {
  it('rows 12pt apart (10pt text, single line spacing) stay separate rows', async () => {
    const rows = await rowsOf(await tablePdf([BASIC_ROWS], { rowStep: 12, fontSize: 10 }));
    expect(unordered(rows)).toEqual(unordered(BASIC_ROWS));
  });

  it('right-aligned number columns give one cell per value, no duplicated/extra columns', async () => {
    const table = [
      ['Item', 'Qty', 'Amount'],
      ['Apple', '3', '1.20'],
      ['Banana', '12', '10.50'],
      ['Cherry', '700', '1,234.99'],
    ];
    const rows = await rowsOf(await tablePdf([table], { colX: [60, 300, 500], align: ['left', 'right', 'right'] }));
    expect(unordered(rows)).toEqual(unordered(table));
  });

  it('a 2-column (key/value) table keeps its two columns', async () => {
    const table = [
      ['Key', 'Value'],
      ['Invoice', 'INV-1'],
      ['Total', '99.00'],
    ];
    expect(unordered(await rowsOf(await tablePdf([table])))).toEqual(unordered(table));
  });

  it('a /Rotate 90 (landscape) page is read the way it is displayed, not transposed', async () => {
    expect(unordered(await rowsOf(await rotatedTablePdf(BASIC_ROWS)))).toEqual(unordered(BASIC_ROWS));
  });

  it('handles a MediaBox that does not start at 0,0', async () => {
    expect(unordered(await rowsOf(await offsetBoxTablePdf(BASIC_ROWS)))).toEqual(unordered(BASIC_ROWS));
  });
});

describe('pdfToCsv - CSV syntax', () => {
  const tricky = [
    ['Name', 'Note', 'Price'],
    ['Pipe 6" steel', 'a, b', '1,234.50'],
  ];

  it('quotes fields with commas and doubles embedded quotes', async () => {
    const [file] = await convert(await tablePdf([tricky]));
    expect(file.text).toContain('"Pipe 6"" steel","a, b","1,234.50"');
    expect(unordered(trimRows(parseCsv(file.text)))).toEqual(unordered(tricky));
  });

  it('honours a custom delimiter and quotes fields containing it', async () => {
    const table = [
      ['Name', 'Note', 'Price'],
      ['a;b', 'x', '1,5'],
    ];
    const [file] = await convert(await tablePdf([table]), { delimiter: ';' });
    expect(file.text).toContain('"a;b";x;1,5');
    expect(unordered(trimRows(parseCsv(file.text, ';')))).toEqual(unordered(table));
  });

  it('keeps non-Latin (Cyrillic) text intact as UTF-8', async () => {
    const { bytes, rows } = await cyrillicTablePdf();
    expect(unordered(await rowsOf(bytes))).toEqual(unordered(rows));
  });

  it('starts with a UTF-8 BOM so Excel does not show "CafÃ©" / mojibake for non-ASCII text', async () => {
    const [file] = await convert(await tablePdf([[['Name', 'City', 'Price'], ['Café', 'München', '5 €']]]));
    expect(Array.from(file.bytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
  });

  it('cells starting with = + - @ are neutralised (prefixed) instead of written raw', async () => {
    const [file] = await convert(
      // Wide columns: the HYPERLINK text is ~220pt wide at 12pt and must not overlap the next cell.
      await tablePdf([[['Name', 'Note', 'Price'], ['=HYPERLINK("http://evil.test","x")', '+1+1', '@SUM(A1)']]], { colX: [60, 320, 480] }),
    );
    const cells = parseCsv(file.text).flat().filter((c) => /HYPERLINK|1\+1|SUM/.test(c));
    expect(cells).toHaveLength(3);
    for (const cell of cells) expect(cell).not.toMatch(/^[=+\-@]/);
  });
});

describe('pdfToCsv - formula guard and encoding options', () => {
  it('number-like cells (-5.20, +12%, -1,234.50) and a lone "-" are written unchanged', async () => {
    const table = [
      ['Item', 'Change', 'Amount'],
      ['A', '+12%', '-5.20'],
      ['B', '-', '-1,234.50'],
    ];
    const [file] = await convert(await tablePdf([table]));
    expect(unordered(trimRows(parseCsv(file.text)))).toEqual(unordered(table));
    expect(file.text).not.toContain("'");
  });

  it('a neutralised cell is quoted and keeps its text behind the apostrophe', async () => {
    const [file] = await convert(await tablePdf([[['Name', 'Note', 'Price'], ['x', '@SUM(A1)', '1']]]));
    expect(file.text).toContain(`"'@SUM(A1)"`);
    expect(parseCsv(file.text)[1][1]).toBe("'@SUM(A1)");
  });

  it('neutralizeFormulas: false writes the raw cell for consumers that want it', async () => {
    const [file] = await convert(await tablePdf([[['Name', 'Note', 'Price'], ['x', '@SUM(A1)', '1']]]), { neutralizeFormulas: false });
    expect(parseCsv(file.text)[1][1]).toBe('@SUM(A1)');
  });

  it('lines end with CRLF (RFC 4180) and bom: false omits the byte order mark', async () => {
    const [file] = await convert(await tablePdf([BASIC_ROWS]), { bom: false });
    expect(Array.from(file.bytes.slice(0, 3))).toEqual([0x4e, 0x61, 0x6d]); // "Nam"
    expect(file.text.split('\r\n')).toHaveLength(4);
    expect(file.text).not.toMatch(/[^\r]\n/);
  });

  it('tab delimiter: fields are separated by tabs and a field holding a tab is quoted', async () => {
    const [file] = await convert(await tablePdf([BASIC_ROWS]), { delimiter: '\t' });
    expect(file.text.split('\r\n')[0]).toBe('Name\tQty\tPrice');
    expect(trimRows(parseCsv(file.text, '\t'))).toEqual(BASIC_ROWS);
  });

  it('single-quote quoteChar: fields are wrapped in single quotes and embedded ones doubled', async () => {
    const table = [
      ['Name', 'Note', 'Price'],
      ["O'Brien", 'a, b', '1'],
    ];
    const [file] = await convert(await tablePdf([table]), { quoteChar: "'" });
    expect(file.text).toContain(`'O''Brien','a, b',1`);
  });

  it('rejects a delimiter equal to the quote character', async () => {
    await expect(convert(await tablePdf([BASIC_ROWS]), { delimiter: '"', quoteChar: '"' })).rejects.toThrow(/delimiter/i);
  });
});

describe('pdfToCsv - multi page', () => {
  it('combined mode: one CSV holding the rows of every page', async () => {
    const files = await convert(await tablePdf([BASIC_ROWS, SECOND_PAGE]));
    expect(files).toHaveLength(1);
    const all = unordered(trimRows(parseCsv(files[0].text)));
    for (const row of [...BASIC_ROWS, ...SECOND_PAGE]) expect(all).toContain(JSON.stringify(row));
  });

  it('separateFiles: one CSV per page with distinct names', async () => {
    const files = await convert(await tablePdf([BASIC_ROWS, SECOND_PAGE]), { separateFiles: true });
    expect(files.map((f) => f.filename)).toEqual(['table_page_1.csv', 'table_page_2.csv']);
    expect(unordered(trimRows(parseCsv(files[1].text)))).toEqual(unordered(SECOND_PAGE));
  });
});

describe('pdfToCsv - page range', () => {
  const twoPages = () => tablePdf([BASIC_ROWS, SECOND_PAGE]);

  it('"2" converts only page 2', async () => {
    expect(unordered(await rowsOf(await twoPages(), { pageRange: '2' }))).toEqual(unordered(SECOND_PAGE));
  });

  it('tolerates spaces and duplicates: " 2 , 2-2 "', async () => {
    expect(unordered(await rowsOf(await twoPages(), { pageRange: ' 2 , 2-2 ' }))).toEqual(unordered(SECOND_PAGE));
  });

  it('rejects "0" and garbage with an error instead of converting something else', async () => {
    for (const pageRange of ['0', 'abc', '-', '1-']) {
      await expect(convert(await twoPages(), { pageRange })).rejects.toThrow(/page/i);
    }
  });

  it('reversed range "2-1" is either a clear error or treated as 1-2, never something else', async () => {
    const result = await convert(await twoPages(), { pageRange: '2-1' }).then(
      (files) => unordered(trimRows(parseCsv(files[0].text))),
      (err: Error) => err.message,
    );
    if (Array.isArray(result)) {
      for (const row of [...BASIC_ROWS, ...SECOND_PAGE]) expect(result).toContain(JSON.stringify(row));
    } else expect(result).toMatch(/page/i);
  });

  it('"5-9" on a 2-page PDF is rejected instead of silently converting the last page', async () => {
    await expect(convert(await twoPages(), { pageRange: '5-9' })).rejects.toThrow(/page/i);
  });

  it('"2-9" on a 2-page PDF converts page 2 to the end (end clamped, start inside the document)', async () => {
    expect(unordered(await rowsOf(await twoPages(), { pageRange: '2-9' }))).toEqual(unordered(SECOND_PAGE));
  });
});

describe('pdfToCsv - bad input', () => {
  it('a PDF without any text (scan) is reported as an error, not as a CSV containing an apology sentence', async () => {
    await expect(convert(await textlessPdf())).rejects.toThrow();
  });

  it('never returns two files with the same name', async () => {
    const files = await convert(await textlessPdf()).catch(() => []);
    const names = files.map((f) => f.filename);
    expect(new Set(names).size).toBe(names.length);
  });

  it('rejects a password-protected PDF with a message that mentions the password', async () => {
    await expect(pdfToCsv(toFile(await passwordProtectedPdf(), 'locked.pdf'))).rejects.toThrow(/password/i);
  });

  it('rejects zero-byte, corrupt and non-PDF input', async () => {
    await expect(pdfToCsv(toFile(new Uint8Array(0), 'empty.pdf'))).rejects.toThrow();
    await expect(pdfToCsv(toFile(new TextEncoder().encode('%PDF-1.7\ngarbage'), 'corrupt.pdf'))).rejects.toThrow();
    await expect(pdfToCsv(toFile(new TextEncoder().encode('a,b,c'), 'data.csv', 'text/csv'))).rejects.toThrow();
  });

  it('plain prose pages become one line per row', async () => {
    const rows = await rowsOf(await makePdf({ pages: 1, lines: ['first line', 'second line'] }));
    expect(unordered(rows)).toEqual(unordered([['Page 1'], ['first line'], ['second line']]));
  });
});
