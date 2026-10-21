import { parseInput } from './input.ts';
import type { CellChange, Edit, FormatChange, SheetModel } from './model.ts';

/** The part of a sheet with anything in it: rows and columns up to the last filled cell. */
export function usedSize(sheet: SheetModel): { rows: number; columns: number } {
  let rows = 0;
  let columns = 0;
  for (const [row, col] of sheet.allCells()) {
    rows = Math.max(rows, row + 1);
    columns = Math.max(columns, col + 1);
  }
  return { rows, columns };
}

/** A sheet as CSV (RFC 4180): what each cell shows, quoted where needed. */
export function toCsv(sheet: SheetModel): string {
  const { rows, columns } = usedSize(sheet);
  const lines: string[] = [];
  for (let row = 0; row < rows; row++) {
    const cells: string[] = [];
    for (let col = 0; col < columns; col++) {
      const text = sheet.getDisplay(row, col)?.text ?? '';
      cells.push(/[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text);
    }
    lines.push(cells.join(','));
  }
  return lines.join('\r\n');
}

/** Rows of a CSV text (commas, quotes with "" inside, CRLF or LF line ends). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"' && cell === '') quoted = true;
    else if (char === ',') {
      row.push(cell);
      cell = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += char;
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

/** A new sheet's contents from rows of text, read as if typed (numbers, dates, formulas…). */
export function sheetFromRows(rows: string[][]): { rows: number; columns: number; content: Edit } {
  const cells: CellChange[] = [];
  const formats: FormatChange[] = [];
  let columns = 0;
  rows.forEach((values, row) => {
    columns = Math.max(columns, values.length);
    values.forEach((text, col) => {
      if (text === '') return;
      const parsed = parseInput(text);
      cells.push({ row, col, before: null, after: parsed.value });
      if (parsed.format) formats.push({ row, col, before: undefined, after: parsed.format });
    });
  });
  return { rows: rows.length, columns, content: { cells, formats } };
}

/** Offers a file to save. */
export function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
