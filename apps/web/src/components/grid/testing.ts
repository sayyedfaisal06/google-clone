// Helpers for unit tests: address cells in A1 notation and type into them as a user would.
import { columnIndex } from './formula/tokenize.ts';
import { parseInput } from './input.ts';
import type { SheetModel } from './model.ts';
import type { CellPosition, CellRange } from './selection.ts';

export function cell(address: string): CellPosition {
  const match = /^([A-Z]+)(\d+)$/.exec(address);
  if (!match) throw new Error(`Bad address ${address}`);
  return { row: Number(match[2]) - 1, col: columnIndex(match[1]) };
}

export function range(a1: string): CellRange {
  const [start, end = start] = a1.split(':');
  const from = cell(start);
  const to = cell(end);
  return { top: from.row, left: from.col, bottom: to.row, right: to.col };
}

/** Types `text` into a cell (formats detected from the text are applied, as when typing). */
export function type(sheet: SheetModel, address: string, text: string) {
  const { row, col } = cell(address);
  const parsed = parseInput(text, sheet.formatAt(row, col));
  sheet.apply({
    cells: [{ row, col, before: sheet.getInput(row, col), after: parsed.value }],
    formats: parsed.format
      ? [{ row, col, before: sheet.formatAt(row, col), after: parsed.format }]
      : [],
  });
}

export function valueAt(sheet: SheetModel, address: string) {
  const { row, col } = cell(address);
  return sheet.getValue(row, col);
}

/** The text the cell shows ('' when empty). */
export function shown(sheet: SheetModel, address: string): string {
  const { row, col } = cell(address);
  return sheet.getDisplay(row, col)?.text ?? '';
}
