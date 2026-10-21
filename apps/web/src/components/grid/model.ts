import {
  CELL_FONT_SIZE,
  CELL_H_INSET,
  CELL_PADDING,
  DEFAULT_COLUMN_WIDTH,
  DEFAULT_ROW_HEIGHT,
  MAX_COLUMNS,
  MAX_HISTORY,
  MAX_ROWS,
} from './constants.ts';
import { alignmentOf, formatValue, numberFormat } from './format.ts';
import type { ConditionalFormat } from './conditional.ts';
import type { Alignment, CellFormat } from './format.ts';
import type { Formula } from './formula/formula.ts';
import type { Value } from './formula/values.ts';
import type { CellRange, Selection } from './selection.ts';
import { AxisSizes } from './sizes.ts';
import { cellFont, cellText, fontSizeOf, LINE_HEIGHT, textLines } from './text.ts';
import type { Workbook } from './workbook.ts';

export type Axis = 'rows' | 'columns';

/** What a cell holds: a number, text, a boolean, or a formula. */
export type CellInput = string | number | boolean | Formula;

export interface CellChange {
  row: number;
  col: number;
  before: CellInput | null;
  after: CellInput | null;
}

export interface FormatChange {
  row: number;
  col: number;
  before: CellFormat | undefined;
  after: CellFormat | undefined;
}

export interface SizeChange {
  axis: Axis;
  index: number;
  /** `undefined` means the default size. */
  before: number | undefined;
  after: number | undefined;
}

export interface HiddenChange {
  row: number;
  before: boolean;
  after: boolean;
}

/** One undoable step. */
export interface Edit {
  cells?: CellChange[];
  formats?: FormatChange[];
  sizes?: SizeChange[];
  hidden?: HiddenChange[];
  merges?: { before: CellRange[]; after: CellRange[] };
  conditionalFormats?: { before: ConditionalFormat[]; after: ConditionalFormat[] };
  /** Range to select when the step is undone or redone. */
  range?: CellRange;
}

/** What the canvas draws for a cell. */
export interface CellDisplay {
  text: string;
  align: Alignment;
}

/** Scroll position and selection, kept so a sheet looks the same when you switch back to it. */
export interface ViewState {
  selection: Selection;
  scrollLeft: number;
  scrollTop: number;
  /** Scroll the active cell into view when the sheet is next shown (after Go to from elsewhere). */
  reveal?: boolean;
}

/**
 * One sheet: cell contents and formats, row/column sizes, hidden rows, merged cells, frozen
 * rows/columns and undo history. Formulas are evaluated by the workbook's engine. Views
 * subscribe and repaint when it changes.
 */
export class SheetModel {
  readonly workbook: Workbook;
  readonly id: number;
  readonly name: string;
  rowCount = 1000;
  columnCount = 26;
  frozenRows = 0;
  frozenColumns = 0;
  readonly defaultRowHeight = DEFAULT_ROW_HEIGHT;
  readonly defaultColumnWidth = DEFAULT_COLUMN_WIDTH;
  viewState: ViewState | null = null;

  readonly #cells = new Map<number, Map<number, CellInput>>();
  readonly #formats = new Map<number, Map<number, CellFormat>>();
  readonly #sizes: Record<Axis, Map<number, number>> = { rows: new Map(), columns: new Map() };
  /** Heights rows need for their text (bigger fonts, line breaks, wrapping), where over the default. */
  readonly #autoHeights = new Map<number, number>();
  readonly #hidden = new Set<number>();
  #merges: CellRange[] = [];
  #conditionalFormats: ConditionalFormat[] = [];
  readonly #undo: Edit[] = [];
  readonly #redo: Edit[] = [];
  readonly #listeners = new Set<() => void>();
  #rows: AxisSizes | null = null;
  #columns: AxisSizes | null = null;

  constructor(workbook: Workbook, id: number, name: string) {
    this.workbook = workbook;
    this.id = id;
    this.name = name;
  }

  /** Row heights: set by hand, else fitted to the text; hidden rows have height 0. */
  get rows(): AxisSizes {
    if (!this.#rows) {
      const overrides = new Map(this.#autoHeights);
      for (const [row, size] of this.#sizes.rows) overrides.set(row, size);
      for (const row of this.#hidden) overrides.set(row, 0);
      this.#rows = new AxisSizes(this.rowCount, this.defaultRowHeight, overrides);
    }
    return this.#rows;
  }

  get columns(): AxisSizes {
    this.#columns ??= new AxisSizes(this.columnCount, this.defaultColumnWidth, this.#sizes.columns);
    return this.#columns;
  }

  getInput(row: number, col: number): CellInput | null {
    return this.#cells.get(row)?.get(col) ?? null;
  }

  /** Computed value: the cell's literal, or its formula's result. */
  getValue(row: number, col: number): Value {
    return this.workbook.engine.value(this, row, col);
  }

  isEmpty(row: number, col: number): boolean {
    return !this.#cells.get(row)?.has(col);
  }

  /** The cell's own format, if it has one. */
  formatAt(row: number, col: number): CellFormat | undefined {
    return this.#formats.get(row)?.get(col);
  }

  /**
   * The format the cell is shown in: its own, where a formula without a number format of its own
   * takes the one inferred from what it reads.
   */
  effectiveFormat(row: number, col: number, depth = 0): CellFormat | undefined {
    const own = this.formatAt(row, col);
    if (own?.type) return own;
    const inferred = numberFormat(this.workbook.engine.format(this, row, col, depth));
    return inferred ? { ...own, ...inferred } : own;
  }

  /** Text (with any line breaks) and alignment the cell shows, or `null` if it shows nothing. */
  getDisplay(row: number, col: number): CellDisplay | null {
    if (this.isEmpty(row, col)) return null;
    const value = this.getValue(row, col);
    if (value === null || value === '') return null;
    const format = this.effectiveFormat(row, col);
    return {
      text: cellText(formatValue(value, format)),
      align: format?.align ?? alignmentOf(value),
    };
  }

  /** Every filled cell inside `range`, as `[row, col, input]`, in no particular order. */
  *cellsIn(range: CellRange): Generator<[number, number, CellInput]> {
    const span = range.bottom - range.top + 1;
    const rows: Iterable<[number, Map<number, CellInput>]> =
      span < this.#cells.size
        ? (function* (cells) {
            for (let row = range.top; row <= range.bottom; row++) {
              const cols = cells.get(row);
              if (cols) yield [row, cols];
            }
          })(this.#cells)
        : this.#cells;
    for (const [row, cols] of rows) {
      if (row < range.top || row > range.bottom) continue;
      for (const [col, input] of cols) {
        if (col >= range.left && col <= range.right) yield [row, col, input];
      }
    }
  }

  /** Every cell with its own format inside `range`. */
  *formatsIn(range: CellRange): Generator<[number, number, CellFormat]> {
    for (const [row, cols] of this.#formats) {
      if (row < range.top || row > range.bottom) continue;
      for (const [col, format] of cols) {
        if (col >= range.left && col <= range.right) yield [row, col, format];
      }
    }
  }

  /** Explicit row height / column width, or `undefined` for the default. */
  sizeOverride(axis: Axis, index: number): number | undefined {
    return this.#sizes[axis].get(index);
  }

  isRowHidden(row: number): boolean {
    return this.#hidden.has(row);
  }

  get hiddenRows(): ReadonlySet<number> {
    return this.#hidden;
  }

  get merges(): readonly CellRange[] {
    return this.#merges;
  }

  /** Conditional formatting rules, in the order they're checked. */
  get conditionalFormats(): readonly ConditionalFormat[] {
    return this.#conditionalFormats;
  }

  mergeAt(row: number, col: number): CellRange | null {
    for (const merge of this.#merges) {
      if (row >= merge.top && row <= merge.bottom && col >= merge.left && col <= merge.right) {
        return merge;
      }
    }
    return null;
  }

  /** Applies an edit and records it for undo. */
  apply(edit: Edit) {
    this.#write(edit, 'after');
    this.#undo.push(edit);
    if (this.#undo.length > MAX_HISTORY) this.#undo.shift();
    this.#redo.length = 0;
    this.#notify();
  }

  /** Reverts the last edit and returns it, or `null` if there is nothing to undo. */
  undo(): Edit | null {
    const edit = this.#undo.pop();
    if (!edit) return null;
    this.#write(edit, 'before');
    this.#redo.push(edit);
    this.#notify();
    return edit;
  }

  redo(): Edit | null {
    const edit = this.#redo.pop();
    if (!edit) return null;
    this.#write(edit, 'after');
    this.#undo.push(edit);
    this.#notify();
    return edit;
  }

  /** Adds rows or columns at the end, up to the sheet limits. Not undoable. */
  grow(axis: Axis, count: number) {
    if (axis === 'rows') this.ensureSize(this.rowCount + count, this.columnCount);
    else this.ensureSize(this.rowCount, this.columnCount + count);
  }

  /** Grows the sheet to at least `rows` × `columns`, up to the sheet limits. */
  ensureSize(rows: number, columns: number) {
    const rowCount = Math.min(MAX_ROWS, Math.max(this.rowCount, rows));
    const columnCount = Math.min(MAX_COLUMNS, Math.max(this.columnCount, columns));
    if (rowCount === this.rowCount && columnCount === this.columnCount) return;
    if (rowCount !== this.rowCount) this.#rows = null;
    if (columnCount !== this.columnCount) this.#columns = null;
    this.rowCount = rowCount;
    this.columnCount = columnCount;
    this.#notify();
  }

  setFrozen(rows: number, columns: number) {
    this.frozenRows = Math.max(0, rows);
    this.frozenColumns = Math.max(0, columns);
    this.#notify();
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #write(edit: Edit, side: 'before' | 'after') {
    // Rows whose text may now need a different height.
    const refit = new Set<number>();
    for (const change of edit.cells ?? []) {
      setIn(this.#cells, change.row, change.col, change[side] ?? undefined);
      refit.add(change.row);
    }
    for (const change of edit.formats ?? []) {
      setIn(this.#formats, change.row, change.col, change[side]);
      refit.add(change.row);
    }
    const resizedColumns = new Set<number>();
    for (const change of edit.sizes ?? []) {
      if (change.axis === 'columns') resizedColumns.add(change.index);
      const value = change[side];
      if (value === undefined) this.#sizes[change.axis].delete(change.index);
      else this.#sizes[change.axis].set(change.index, value);
      if (change.axis === 'rows') this.#rows = null;
      else this.#columns = null;
    }
    for (const change of edit.hidden ?? []) {
      if (change[side]) this.#hidden.add(change.row);
      else this.#hidden.delete(change.row);
      this.#rows = null;
    }
    if (edit.merges) this.#merges = edit.merges[side];
    if (edit.conditionalFormats) this.#conditionalFormats = edit.conditionalFormats[side];
    if (edit.cells?.length) {
      this.workbook.engine.cellsChanged(
        this,
        edit.cells.map((change) => [change.row, change.col]),
      );
    }
    // Wrapped text in a resized column re-wraps.
    if (resizedColumns.size > 0) {
      for (const [row, cols] of this.#formats) {
        for (const [col, format] of cols) {
          if (format.wrap === 'wrap' && resizedColumns.has(col)) refit.add(row);
        }
      }
    }
    this.#fitRows(refit);
  }

  /** Updates the fitted heights of `rows`. */
  #fitRows(rows: Iterable<number>) {
    for (const row of rows) {
      const height = this.#fittedHeight(row);
      if (height === this.#autoHeights.get(row)) continue;
      if (height === undefined) this.#autoHeights.delete(row);
      else this.#autoHeights.set(row, height);
      this.#rows = null;
    }
  }

  /** The height a row's text needs, if more than the default (merged cells don't count, as in Sheets). */
  #fittedHeight(row: number): number | undefined {
    const cells = this.#cells.get(row);
    if (!cells) return undefined;
    const formats = this.#formats.get(row);
    let needed = 0;
    for (const col of cells.keys()) {
      const format = formats?.get(col);
      const size = fontSizeOf(format);
      const wrap = format?.wrap === 'wrap';
      const display = this.getDisplay(row, col);
      // One line in the default font fits the default height.
      if (!display || (size <= CELL_FONT_SIZE && !wrap && !display.text.includes('\n'))) continue;
      if (this.mergeAt(row, col)) continue;
      const width = wrap ? this.columns.size(col) - CELL_H_INSET : null;
      const lines = textLines(display.text, cellFont(format, this.workbook.fontFamily), width);
      needed = Math.max(
        needed,
        Math.ceil(lines.length * size * LINE_HEIGHT + CELL_PADDING.top + CELL_PADDING.bottom + 1),
      );
    }
    return needed > this.defaultRowHeight ? needed : undefined;
  }

  #notify() {
    for (const listener of this.#listeners) listener();
  }
}

/** Sets or (for `undefined`/empty text) removes a value in a row → column map. */
function setIn<T>(
  map: Map<number, Map<number, T>>,
  row: number,
  col: number,
  value: T | undefined,
) {
  if (value === undefined || value === '') {
    const cols = map.get(row);
    cols?.delete(col);
    if (cols?.size === 0) map.delete(row);
    return;
  }
  let cols = map.get(row);
  if (!cols) {
    cols = new Map();
    map.set(row, cols);
  }
  cols.set(col, value);
}
