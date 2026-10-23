import { MAX_COLUMNS, MAX_ROWS } from './constants.ts';
import { columnIndex } from './formula/tokenize.ts';
import { columnLabel } from './labels.ts';
import type { CellRange } from './selection.ts';

/** A place typed in the name box: `B2`, `B2:D5`, `B:D` or `2:5`, optionally after `Sheet2!`. */
export interface Address {
  sheet?: string;
  kind: 'cells' | 'columns' | 'rows';
  /** For whole columns/rows the far end is filled in by addressRange(). */
  range: CellRange;
}

const SHEET = /^(?:'((?:[^']|'')+)'|([A-Za-z_][\w.]*))!/;
const CELL = /^\$?([A-Za-z]{1,3})\$?(\d+)$/;
const COLUMN = /^\$?([A-Za-z]{1,3})$/;
const ROW = /^\$?(\d+)$/;

/** Reads an address, ignoring case, `$` and surrounding spaces. `null` if it isn't one. */
export function parseAddress(text: string): Address | null {
  let rest = text.trim();
  let sheet: string | undefined;
  const sheetMatch = SHEET.exec(rest);
  if (sheetMatch) {
    sheet = sheetMatch[1]?.replace(/''/g, "'") ?? sheetMatch[2];
    rest = rest.slice(sheetMatch[0].length);
  }
  const [first, second = first, ...extra] = rest.split(':');
  if (extra.length > 0) return null;

  const cells = [CELL.exec(first), CELL.exec(second)];
  if (cells[0] && cells[1]) {
    const [a, b] = cells.map((match) => ({
      row: Number(match?.[2]) - 1,
      col: columnIndex(match?.[1] ?? ''),
    }));
    if (![a, b].every(({ row, col }) => row >= 0 && row < MAX_ROWS && col < MAX_COLUMNS)) {
      return null;
    }
    return { sheet, kind: 'cells', range: span(a.row, b.row, a.col, b.col) };
  }
  const columns = [COLUMN.exec(first), COLUMN.exec(second)];
  if (columns[0] && columns[1] && rest.includes(':')) {
    const [a, b] = columns.map((match) => columnIndex(match?.[1] ?? ''));
    if (a >= MAX_COLUMNS || b >= MAX_COLUMNS) return null;
    return { sheet, kind: 'columns', range: span(0, 0, a, b) };
  }
  const rows = [ROW.exec(first), ROW.exec(second)];
  if (rows[0] && rows[1] && rest.includes(':')) {
    const [a, b] = rows.map((match) => Number(match?.[1]) - 1);
    if (a < 0 || b < 0 || a >= MAX_ROWS || b >= MAX_ROWS) return null;
    return { sheet, kind: 'rows', range: span(a, b, 0, 0) };
  }
  return null;
}

/** The cells an address covers on a sheet of the given size (whole columns/rows end at its edge). */
export function addressRange(address: Address, rowCount: number, columnCount: number): CellRange {
  const { kind, range } = address;
  if (kind === 'columns') return { ...range, top: 0, bottom: rowCount - 1 };
  if (kind === 'rows') return { ...range, left: 0, right: columnCount - 1 };
  return range;
}

/** How the name box shows a range: `B2:D5`, or `B:D` / `2:5` for whole columns / rows. */
export function formatAddress(range: CellRange, rowCount: number, columnCount: number): string {
  const wholeColumns = range.top === 0 && range.bottom === rowCount - 1;
  const wholeRows = range.left === 0 && range.right === columnCount - 1;
  if (wholeColumns && !wholeRows) {
    return `${columnLabel(range.left)}:${columnLabel(range.right)}`;
  }
  if (wholeRows && !wholeColumns) return `${range.top + 1}:${range.bottom + 1}`;
  const first = `${columnLabel(range.left)}${range.top + 1}`;
  return range.top === range.bottom && range.left === range.right
    ? first
    : `${first}:${columnLabel(range.right)}${range.bottom + 1}`;
}

function span(a: number, b: number, c: number, d: number): CellRange {
  return {
    top: Math.min(a, b),
    bottom: Math.max(a, b),
    left: Math.min(c, d),
    right: Math.max(c, d),
  };
}
