import { MAX_CLIPBOARD_CELLS } from './constants.ts';
import { fillLine } from './fill.ts';
import { compactFormat, DECIMAL_FORMATS, decimalsOf } from './format.ts';
import type { Border, CellBorders, CellFormat } from './format.ts';
import { Formula } from './formula/formula.ts';
import { shiftFormula } from './formula/references.ts';
import type { CellChange, CellInput, Edit, FormatChange, SheetModel } from './model.ts';
import { generalNumber } from './number-text.ts';
import { containsCell, intersects, unionRange } from './selection.ts';
import type { CellPosition, CellRange } from './selection.ts';

/*
 * Builders for undoable edits. Each takes the sheet as it is and returns the Edit to apply (or
 * null when nothing would change); the view applies it and updates the selection.
 */

export function sameInput(a: CellInput | null, b: CellInput | null): boolean {
  if (a instanceof Formula || b instanceof Formula) {
    return a instanceof Formula && b instanceof Formula && a.text === b.text;
  }
  return (a ?? null) === (b ?? null);
}

export function sameFormat(a: CellFormat | undefined, b: CellFormat | undefined): boolean {
  return formatKey(a) === formatKey(b);
}

/** A format as text with its keys in order, so equal formats give equal keys. */
function formatKey(format: CellFormat | undefined): string {
  return JSON.stringify(compactFormat(format) ?? null, (_key, value: unknown) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
      : value,
  );
}

/** A formula with its relative references moved; other inputs unchanged. */
export function shiftInput(input: CellInput | null, dRow: number, dCol: number): CellInput | null {
  return input instanceof Formula ? new Formula(shiftFormula(input.text, dRow, dCol)) : input;
}

/** Collects cell and format changes, keeping each cell's original `before` value. */
export class EditBuilder {
  readonly #model: SheetModel;
  readonly #cells = new Map<string, CellChange>();
  readonly #formats = new Map<string, FormatChange>();

  constructor(model: SheetModel) {
    this.#model = model;
  }

  setInput(row: number, col: number, input: CellInput | null) {
    const key = `${row}:${col}`;
    const before = this.#cells.get(key)?.before ?? this.#model.getInput(row, col);
    this.#cells.set(key, { row, col, before, after: input });
  }

  /** The cell's format as this edit leaves it so far. */
  currentFormat(row: number, col: number): CellFormat | undefined {
    const pending = this.#formats.get(`${row}:${col}`);
    return pending ? pending.after : this.#model.formatAt(row, col);
  }

  setFormat(row: number, col: number, format: CellFormat | undefined) {
    const key = `${row}:${col}`;
    const before = this.#formats.has(key)
      ? this.#formats.get(key)?.before
      : this.#model.formatAt(row, col);
    this.#formats.set(key, { row, col, before, after: compactFormat(format) });
  }

  build(extra: Omit<Edit, 'cells' | 'formats'> = {}): Edit | null {
    const cells = [...this.#cells.values()].filter((c) => !sameInput(c.before, c.after));
    const formats = [...this.#formats.values()].filter((f) => !sameFormat(f.before, f.after));
    if (
      cells.length === 0 &&
      formats.length === 0 &&
      !extra.merges &&
      !extra.hidden &&
      !extra.sizes
    ) {
      return null;
    }
    return { ...extra, cells, formats };
  }
}

export function clearEdit(model: SheetModel, ranges: readonly CellRange[], select: CellRange) {
  const builder = new EditBuilder(model);
  for (const range of ranges) {
    for (const [row, col] of model.cellsIn(range)) builder.setInput(row, col, null);
  }
  return builder.build({ range: select });
}

/** What a paste writes: a block of inputs and formats, from our own copy or parsed clipboard text. */
export interface PasteSource {
  rows: number;
  cols: number;
  input(row: number, col: number): CellInput | null;
  format(row: number, col: number): CellFormat | undefined;
  /** Where our own copy came from: formulas are shifted relative to it (unless it was a cut). */
  origin?: CellPosition;
  /** A cut's source range, cleared where the paste doesn't overwrite it. */
  cutRange?: CellRange;
  /** Only formats detected while parsing text; existing formats are kept where this is undefined. */
  formatsDetected?: boolean;
}

/**
 * Pastes at the top-left of `selected`, tiling when the selection is a whole multiple of the
 * source size (as Sheets does). Returns the edit and the range written.
 */
export function pasteEdit(model: SheetModel, selected: CellRange, source: PasteSource) {
  const selectedRows = selected.bottom - selected.top + 1;
  const selectedCols = selected.right - selected.left + 1;
  const tile =
    selectedRows % source.rows === 0 &&
    selectedCols % source.cols === 0 &&
    selectedRows * selectedCols <= MAX_CLIPBOARD_CELLS;
  const rows = tile ? selectedRows : source.rows;
  const cols = tile ? selectedCols : source.cols;
  const target = {
    top: selected.top,
    left: selected.left,
    bottom: selected.top + rows - 1,
    right: selected.left + cols - 1,
  };

  const builder = new EditBuilder(model);
  if (source.cutRange) {
    for (const [row, col] of model.cellsIn(source.cutRange)) {
      if (!containsCell(target, { row, col })) builder.setInput(row, col, null);
    }
    for (const [row, col] of model.formatsIn(source.cutRange)) {
      if (!containsCell(target, { row, col })) builder.setFormat(row, col, undefined);
    }
  }
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const row = target.top + r;
      const col = target.left + c;
      const sr = r % source.rows;
      const sc = c % source.cols;
      const input = source.input(sr, sc);
      const shifted =
        source.origin && !source.cutRange
          ? shiftInput(input, row - (source.origin.row + sr), col - (source.origin.col + sc))
          : input;
      builder.setInput(row, col, shifted);
      const format = source.format(sr, sc);
      if (!source.formatsDetected || format) builder.setFormat(row, col, format);
    }
  }
  return { edit: builder.build({ range: target }), target };
}

/**
 * Fills `target` (which extends `source` in one direction) from `source`, one row or column at a
 * time (see fillLine). Hidden rows are skipped without using up a step, as in Sheets.
 */
export function fillEdit(
  model: SheetModel,
  source: CellRange,
  target: CellRange,
  toggle: boolean,
): Edit | null {
  const vertical = target.top !== source.top || target.bottom !== source.bottom;
  const reverse = vertical ? target.top < source.top : target.left < source.left;
  const builder = new EditBuilder(model);

  const lines = vertical
    ? range(source.left, source.right)
    : range(source.top, source.bottom).filter((row) => !model.isRowHidden(row));
  for (const line of lines) {
    const sources = vertical ? range(source.top, source.bottom) : range(source.left, source.right);
    const cell = (index: number): CellPosition =>
      vertical ? { row: index, col: line } : { row: line, col: index };
    const destinations = (
      vertical
        ? reverse
          ? range(target.top, source.top - 1).reverse()
          : range(source.bottom + 1, target.bottom)
        : reverse
          ? range(target.left, source.left - 1).reverse()
          : range(source.right + 1, target.right)
    ).filter((index) => !vertical || !model.isRowHidden(index));

    const inputs = sources.map((index) => model.getInput(cell(index).row, cell(index).col));
    const last = cell(sources[reverse ? 0 : sources.length - 1]);
    const lastFormat = model.effectiveFormat(last.row, last.col)?.type;
    const isDate = lastFormat === 'date' || lastFormat === 'datetime';
    const items = fillLine(inputs, isDate, destinations.length, reverse, toggle);

    destinations.forEach((index, k) => {
      const to = cell(index);
      const item = items[k];
      const from = cell(
        'copyOf' in item ? sources[item.copyOf] : sources[reverse ? 0 : sources.length - 1],
      );
      const input =
        'copyOf' in item
          ? shiftInput(model.getInput(from.row, from.col), to.row - from.row, to.col - from.col)
          : item.value;
      builder.setInput(to.row, to.col, input);
      builder.setFormat(to.row, to.col, model.formatAt(from.row, from.col));
    });
  }
  return builder.build({ range: unionRange(source, target) });
}

/**
 * Double-clicking the fill handle fills down as far as the data in the column to the left (or
 * right, if the left one is empty) goes, stopping before data already in the way (as in Sheets).
 */
export function fillDownTarget(model: SheetModel, source: CellRange): CellRange | null {
  const below = source.bottom + 1;
  const neighbour = [source.left - 1, source.right + 1].find(
    (col) => col >= 0 && col < model.columnCount && !model.isEmpty(below, col),
  );
  if (neighbour === undefined) return null;
  let end = below;
  while (end + 1 < model.rowCount && !model.isEmpty(end + 1, neighbour)) end++;
  for (let row = below; row <= end; row++) {
    for (let col = source.left; col <= source.right; col++) {
      if (!model.isEmpty(row, col)) {
        end = row - 1;
        break;
      }
    }
  }
  return end >= below ? { ...source, bottom: end } : null;
}

/** Applies `update` to the format of every cell in `ranges`. */
export function formatEdit(
  model: SheetModel,
  ranges: readonly CellRange[],
  update: (format: CellFormat | undefined, row: number, col: number) => CellFormat | undefined,
): Edit | null {
  const builder = new EditBuilder(model);
  let cells = 0;
  for (const range of ranges) {
    for (let row = range.top; row <= range.bottom; row++) {
      for (let col = range.left; col <= range.right; col++) {
        if (++cells > MAX_CLIPBOARD_CELLS) return builder.build();
        builder.setFormat(row, col, update(model.formatAt(row, col), row, col));
      }
    }
  }
  return builder.build();
}

/** Sets format properties on every cell in `ranges`; `undefined` values reset them. */
export function styleEdit(
  model: SheetModel,
  ranges: readonly CellRange[],
  patch: Partial<CellFormat>,
): Edit | null {
  return formatEdit(model, ranges, (format) => ({ ...format, ...patch }));
}

/** Which edges of a range the border menu applies to, as in Sheets ('none' clears them all). */
export type BorderTarget =
  | 'all'
  | 'inner'
  | 'horizontal'
  | 'vertical'
  | 'outer'
  | 'left'
  | 'top'
  | 'right'
  | 'bottom'
  | 'none';

type Side = keyof CellBorders;
const OPPOSITE: Record<Side, Side> = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' };
const STEP: Record<Side, [number, number]> = {
  top: [-1, 0],
  bottom: [1, 0],
  left: [0, -1],
  right: [0, 1],
};

/**
 * Sets (or with `undefined`, clears) the borders `target` picks out in each range. Inner edges are
 * set on the cells on both sides; on the outline, the facing border of the cell outside the range
 * is cleared so the new one shows.
 */
export function borderEdit(
  model: SheetModel,
  ranges: readonly CellRange[],
  target: BorderTarget,
  border: Border | undefined,
): Edit | null {
  const builder = new EditBuilder(model);
  const setSide = (row: number, col: number, side: Side, value: Border | undefined) => {
    if (row < 0 || col < 0 || row >= model.rowCount || col >= model.columnCount) return;
    const format = builder.currentFormat(row, col);
    if (!value && !format?.borders?.[side]) return;
    builder.setFormat(row, col, { ...format, borders: { ...format?.borders, [side]: value } });
  };
  let cells = 0;
  for (const range of ranges) {
    for (let row = range.top; row <= range.bottom; row++) {
      for (let col = range.left; col <= range.right; col++) {
        if (++cells > MAX_CLIPBOARD_CELLS) return builder.build();
        for (const side of ['top', 'right', 'bottom', 'left'] as const) {
          const outline =
            side === 'top'
              ? row === range.top
              : side === 'bottom'
                ? row === range.bottom
                : side === 'left'
                  ? col === range.left
                  : col === range.right;
          const across = side === 'top' || side === 'bottom';
          const applies =
            target === 'all' ||
            target === 'none' ||
            (outline
              ? target === 'outer' || target === side
              : target === 'inner' ||
                (target === 'horizontal' && across) ||
                (target === 'vertical' && !across));
          if (!applies) continue;
          setSide(row, col, side, border);
          if (outline) {
            const [dRow, dCol] = STEP[side];
            setSide(row + dRow, col + dCol, OPPOSITE[side], undefined);
          }
        }
      }
    }
  }
  return builder.build();
}

/** Decimal places one more or fewer; a cell without a fixed-decimal format starts from what it shows. */
export function adjustDecimals(
  format: CellFormat | undefined,
  value: unknown,
  delta: number,
): CellFormat {
  const clamp = (n: number) => Math.min(10, Math.max(0, n));
  if (format?.type && DECIMAL_FORMATS.includes(format.type)) {
    return { ...format, decimals: clamp(decimalsOf(format) + delta) };
  }
  const shown = typeof value === 'number' ? (generalNumber(value).split('.')[1]?.length ?? 0) : 0;
  return { ...format, type: 'number', decimals: clamp(shown + delta) };
}

/** Merges `range` into one cell, keeping only the top-left value (as Sheets does). */
export function mergeEdit(model: SheetModel, range: CellRange): Edit | null {
  const builder = new EditBuilder(model);
  for (const [row, col] of model.cellsIn(range)) {
    if (row !== range.top || col !== range.left) builder.setInput(row, col, null);
  }
  const merges = [...model.merges.filter((merge) => !intersects(merge, range)), range];
  return builder.build({ merges: { before: [...model.merges], after: merges }, range });
}

export function unmergeEdit(model: SheetModel, ranges: readonly CellRange[]): Edit | null {
  const merges = model.merges.filter((merge) => !ranges.some((range) => intersects(merge, range)));
  if (merges.length === model.merges.length) return null;
  return { merges: { before: [...model.merges], after: merges } };
}

export function hideRowsEdit(model: SheetModel, rows: number[], hidden: boolean): Edit | null {
  const changes = rows
    .filter((row) => model.isRowHidden(row) !== hidden)
    .map((row) => ({ row, before: !hidden, after: hidden }));
  return changes.length > 0 ? { hidden: changes } : null;
}

function range(from: number, to: number): number[] {
  return Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i);
}
