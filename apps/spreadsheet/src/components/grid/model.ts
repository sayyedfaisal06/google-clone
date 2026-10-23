import {
  CELL_FONT_SIZE,
  CELL_H_INSET,
  CELL_PADDING,
  DEFAULT_COLUMN_WIDTH,
  DEFAULT_ROW_HEIGHT,
  MAX_COLUMNS,
  MAX_ROWS,
} from './constants.ts';
import { alignmentOf, formatValue, numberFormat } from './format.ts';
import type { SheetChart } from './chart-data.ts';
import { changeThread } from './comments.ts';
import type { CommentChange, CommentThread } from './comments.ts';
import type { ConditionalFormat } from './conditional.ts';
import type { Validation } from './validation.ts';
import type { Alignment, CellFormat } from './format.ts';
import { Formula } from './formula/formula.ts';
import type { Value } from './formula/values.ts';
import type { LinkRun } from './links.ts';
import type { CellRange, Selection } from './selection.ts';
import { AxisSizes } from './sizes.ts';
import { inverseChange, lineMap, remapKeys, remapSet } from './structure.ts';
import type { StructureChange } from './structure.ts';
import { cellFont, cellText, fontSizeOf, LINE_HEIGHT, rotatedHeight, textLines } from './text.ts';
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

export interface NoteChange {
  row: number;
  col: number;
  before: string | undefined;
  after: string | undefined;
}

/** A cell's comment thread set outright (rows deleted with comments in them, and their undo). */
export interface ThreadChange {
  row: number;
  col: number;
  before: CommentThread | undefined;
  after: CommentThread | undefined;
}

export interface SizeChange {
  axis: Axis;
  index: number;
  /** `undefined` means the default size. */
  before: number | undefined;
  after: number | undefined;
}

export interface HiddenChange {
  axis: Axis;
  index: number;
  before: boolean;
  after: boolean;
}

/** A sheet's filter (one per sheet, as in Sheets). */
export interface SheetFilter {
  /** The filtered range; its first row holds the filter buttons. */
  range: CellRange;
  /** The values (as shown; '' for blank) each column hides, by column index. */
  hidden: Readonly<Record<number, readonly string[]>>;
}

/** One undoable step. */
export interface Edit {
  cells?: CellChange[];
  formats?: FormatChange[];
  notes?: NoteChange[];
  threads?: ThreadChange[];
  sizes?: SizeChange[];
  hidden?: HiddenChange[];
  merges?: { before: CellRange[]; after: CellRange[] };
  conditionalFormats?: { before: ConditionalFormat[]; after: ConditionalFormat[] };
  validations?: { before: Validation[]; after: Validation[] };
  charts?: { before: SheetChart[]; after: SheetChart[] };
  /** Rows or columns inserted, deleted or moved: written first, undone last (see #write). */
  structure?: StructureChange;
  /** Frozen rows and columns, `[rows, columns]`. */
  frozen?: { before: [number, number]; after: [number, number] };
  filter?: { before: SheetFilter | null; after: SheetFilter | null };
  /** Range to select when the step is undone or redone. */
  range?: CellRange;
}

/** What the canvas draws for a cell. */
export interface CellDisplay {
  text: string;
  align: Alignment;
  /** The linked parts of the text, in order (all of it, for a linked cell); absent for none. */
  links?: readonly LinkRun[];
}

/** A cell's input as JSON: a formula as `{ f: text }`. */
export type InputJson = null | number | string | boolean | { f: string };

export function inputToJson(input: CellInput | null): InputJson {
  return input !== null && typeof input === 'object' ? { f: input.text } : input;
}

export function inputFromJson(json: InputJson): CellInput | null {
  return json !== null && typeof json === 'object' ? new Formula(json.f) : json;
}

/** A sheet as JSON: everything in it, as saved on the server and in versions. */
/** How a sheet's tab looks: its colour (Change colour) and whether it's hidden (Hide sheet). */
export interface TabLook {
  color: string | null;
  hidden: boolean;
}

export interface SheetSnapshot {
  gid: number;
  name: string;
  /** Absent in snapshots saved before tabs had colours, or with no colour. */
  tabColor?: string | null;
  /** The sheet is hidden (Hide sheet); absent: shown. */
  tabHidden?: boolean;
  rowCount: number;
  columnCount: number;
  frozen: [number, number];
  cells: [number, number, InputJson][];
  formats: [number, number, CellFormat][];
  notes: [number, number, string][];
  comments: [number, number, CommentThread][];
  sizes: Record<Axis, [number, number][]>;
  hidden: Record<Axis, number[]>;
  merges: CellRange[];
  conditionalFormats: ConditionalFormat[];
  validations: Validation[];
  charts: SheetChart[];
  filter: SheetFilter | null;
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
  /** Identifies the sheet in this session (cache keys); see `gid` for the lasting one. */
  readonly id: number;
  /**
   * The sheet's lasting id, the same in every session and in saved data (Sheets' "gid", seen in
   * URLs as `#gid=…`): 0 for the first sheet, random for the others.
   */
  readonly gid: number;
  /** Changed through the workbook (Workbook.renameSheet), which keeps formulas pointing at it. */
  name: string;
  /** Changed through the workbook (Workbook.setTab), undoably. */
  tab: TabLook = { color: null, hidden: false };
  rowCount = 1000;
  columnCount = 26;
  frozenRows = 0;
  frozenColumns = 0;
  readonly defaultRowHeight = DEFAULT_ROW_HEIGHT;
  readonly defaultColumnWidth = DEFAULT_COLUMN_WIDTH;
  viewState: ViewState | null = null;

  readonly #cells = new Map<number, Map<number, CellInput>>();
  readonly #formats = new Map<number, Map<number, CellFormat>>();
  /** Cell notes (Insert > Note), by row then column. */
  readonly #notes = new Map<number, Map<number, string>>();
  /** Comment threads, by row then column. */
  readonly #comments = new Map<number, Map<number, CommentThread>>();
  #sizes: Record<Axis, Map<number, number>> = { rows: new Map(), columns: new Map() };
  /** Heights rows need for their text (bigger fonts, line breaks, wrapping), where over the default. */
  readonly #autoHeights = new Map<number, number>();
  #hidden: Record<Axis, Set<number>> = { rows: new Set(), columns: new Set() };
  #merges: CellRange[] = [];
  #conditionalFormats: ConditionalFormat[] = [];
  #validations: Validation[] = [];
  #charts: SheetChart[] = [];
  #filter: SheetFilter | null = null;
  /** Rows the filter hides (worked out from it and the cells). */
  readonly #filtered = new Set<number>();
  readonly #listeners = new Set<() => void>();
  #rows: AxisSizes | null = null;
  #columns: AxisSizes | null = null;

  constructor(workbook: Workbook, id: number, gid: number, name: string) {
    this.workbook = workbook;
    this.id = id;
    this.gid = gid;
    this.name = name;
  }

  /** Everything in the sheet, as JSON. */
  toSnapshot(): SheetSnapshot {
    const entries = <T>(map: Map<number, Map<number, T>>) =>
      [...map].flatMap(([row, cols]) =>
        [...cols].map(([col, value]) => [row, col, value] as [number, number, T]),
      );
    return {
      gid: this.gid,
      name: this.name,
      ...(this.tab.color ? { tabColor: this.tab.color } : {}),
      ...(this.tab.hidden ? { tabHidden: true } : {}),
      rowCount: this.rowCount,
      columnCount: this.columnCount,
      frozen: [this.frozenRows, this.frozenColumns],
      cells: entries(this.#cells).map(([row, col, input]) => [row, col, inputToJson(input)]),
      formats: entries(this.#formats),
      notes: entries(this.#notes),
      comments: entries(this.#comments),
      sizes: { rows: [...this.#sizes.rows], columns: [...this.#sizes.columns] },
      hidden: { rows: [...this.#hidden.rows], columns: [...this.#hidden.columns] },
      merges: this.#merges,
      conditionalFormats: this.#conditionalFormats,
      validations: this.#validations,
      charts: this.#charts,
      filter: this.#filter,
    };
  }

  /** A sheet made from a snapshot (for loading, versions and sheets other people add). */
  static fromSnapshot(workbook: Workbook, id: number, snapshot: SheetSnapshot): SheetModel {
    const sheet = new SheetModel(workbook, id, snapshot.gid, snapshot.name);
    sheet.load(snapshot);
    return sheet;
  }

  /**
   * Replaces everything in the sheet with a snapshot of it (restoring a version), keeping this
   * model, so a grid showing it stays where it is. The workbook recalculates formulas.
   */
  load(snapshot: SheetSnapshot) {
    this.name = snapshot.name;
    this.tab = { color: snapshot.tabColor ?? null, hidden: snapshot.tabHidden ?? false };
    this.rowCount = snapshot.rowCount;
    this.columnCount = snapshot.columnCount;
    [this.frozenRows, this.frozenColumns] = snapshot.frozen;
    for (const map of [this.#cells, this.#formats, this.#notes, this.#comments]) map.clear();
    this.#autoHeights.clear();
    this.#filtered.clear();
    for (const [row, col, input] of snapshot.cells) {
      setIn(this.#cells, row, col, inputFromJson(input) ?? undefined);
    }
    for (const [row, col, format] of snapshot.formats) setIn(this.#formats, row, col, format);
    for (const [row, col, note] of snapshot.notes) setIn(this.#notes, row, col, note);
    for (const [row, col, thread] of snapshot.comments ?? [])
      setIn(this.#comments, row, col, thread);
    for (const axis of ['rows', 'columns'] as const) {
      this.#sizes[axis] = new Map(snapshot.sizes[axis]);
      this.#hidden[axis] = new Set(snapshot.hidden[axis]);
    }
    this.#merges = snapshot.merges;
    this.#conditionalFormats = snapshot.conditionalFormats;
    this.#validations = snapshot.validations;
    this.#charts = snapshot.charts;
    this.#filter = snapshot.filter;
    this.#rows = null;
    this.#columns = null;
    this.#fitRows(this.#cells.keys());
    this.#refilter();
  }

  commentAt(row: number, col: number): CommentThread | undefined {
    return this.#comments.get(row)?.get(col);
  }

  /** Every cell with a comment thread inside `range`. */
  *commentsIn(range: CellRange): Generator<[number, number, CommentThread]> {
    for (const [row, cols] of this.#comments) {
      if (row < range.top || row > range.bottom) continue;
      for (const [col, thread] of cols) {
        if (col >= range.left && col <= range.right) yield [row, col, thread];
      }
    }
  }

  /** Changes a cell's comment thread (not undoable; through Workbook.changeComment). */
  changeComment(row: number, col: number, change: CommentChange) {
    setIn(this.#comments, row, col, changeThread(this.commentAt(row, col), change));
  }

  /** A new sheet with a copy of this one's contents, formats, sizes, merges, rules and frozen lines. */
  duplicate(id: number, gid: number, name: string): SheetModel {
    const copy = new SheetModel(this.workbook, id, gid, name);
    copy.tab = { color: this.tab.color, hidden: false };
    copy.rowCount = this.rowCount;
    copy.columnCount = this.columnCount;
    copy.frozenRows = this.frozenRows;
    copy.frozenColumns = this.frozenColumns;
    // Inputs and formats are never changed in place, so they can be shared.
    for (const [row, cols] of this.#cells) copy.#cells.set(row, new Map(cols));
    for (const [row, cols] of this.#formats) copy.#formats.set(row, new Map(cols));
    for (const [row, cols] of this.#notes) copy.#notes.set(row, new Map(cols));
    for (const axis of ['rows', 'columns'] as const) {
      for (const [index, size] of this.#sizes[axis]) copy.#sizes[axis].set(index, size);
      for (const index of this.#hidden[axis]) copy.#hidden[axis].add(index);
    }
    for (const [row, height] of this.#autoHeights) copy.#autoHeights.set(row, height);
    copy.#merges = [...this.#merges];
    copy.#conditionalFormats = [...this.#conditionalFormats];
    copy.#validations = [...this.#validations];
    copy.#charts = [...this.#charts];
    copy.#filter = this.#filter;
    copy.#refilter();
    return copy;
  }

  /** Row heights: set by hand, else fitted to the text; hidden rows have height 0. */
  get rows(): AxisSizes {
    if (!this.#rows) {
      const overrides = new Map(this.#autoHeights);
      for (const [row, size] of this.#sizes.rows) overrides.set(row, size);
      for (const row of this.#hidden.rows) overrides.set(row, 0);
      for (const row of this.#filtered) overrides.set(row, 0);
      this.#rows = new AxisSizes(this.rowCount, this.defaultRowHeight, overrides);
    }
    return this.#rows;
  }

  /** Column widths; hidden columns have width 0. */
  get columns(): AxisSizes {
    if (!this.#columns) {
      const overrides = new Map(this.#sizes.columns);
      for (const col of this.#hidden.columns) overrides.set(col, 0);
      this.#columns = new AxisSizes(this.columnCount, this.defaultColumnWidth, overrides);
    }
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
    // An empty cell can still show a value an array formula spilled into it.
    const value = this.getValue(row, col);
    if (value === null || value === '') return null;
    const format = this.effectiveFormat(row, col);
    const text = cellText(formatValue(value, format));
    const links = this.#linksIn(row, col, text);
    return {
      text,
      align: format?.align ?? alignmentOf(value),
      ...(links.length > 0 ? { links } : {}),
    };
  }

  /**
   * The linked parts of the text a cell shows: all of it for a linked cell or =HYPERLINK, else its
   * text links (while it holds the text they were made for).
   */
  #linksIn(row: number, col: number, text: string): LinkRun[] {
    const format = this.formatAt(row, col);
    const link = format?.link ?? this.workbook.engine.link(this, row, col);
    if (link) return [{ start: 0, end: text.length, link }];
    const textLinks = format?.textLinks;
    return textLinks && textLinks.text === text && this.getInput(row, col) === text
      ? textLinks.runs
      : [];
  }

  /** Every filled cell, as `[row, col, input]`, in no particular order. */
  *allCells(): Generator<[number, number, CellInput]> {
    for (const [row, cols] of this.#cells) {
      for (const [col, input] of cols) yield [row, col, input];
    }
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

  noteAt(row: number, col: number): string | undefined {
    return this.#notes.get(row)?.get(col);
  }

  /** Every cell with a note inside `range`, as `[row, col, note]`. */
  *notesIn(range: CellRange): Generator<[number, number, string]> {
    for (const [row, cols] of this.#notes) {
      if (row < range.top || row > range.bottom) continue;
      for (const [col, note] of cols) {
        if (col >= range.left && col <= range.right) yield [row, col, note];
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

  /** Hidden by hand or by the filter. */
  isRowHidden(row: number): boolean {
    return this.#hidden.rows.has(row) || this.#filtered.has(row);
  }

  get filter(): SheetFilter | null {
    return this.#filter;
  }

  isRowFiltered(row: number): boolean {
    return this.#filtered.has(row);
  }

  isColumnHidden(col: number): boolean {
    return this.#hidden.columns.has(col);
  }

  /** Hidden by hand (not by the filter). */
  isHidden(axis: Axis, index: number): boolean {
    return this.#hidden[axis].has(index);
  }

  /** Rows hidden by hand (not by the filter). */
  get hiddenRows(): ReadonlySet<number> {
    return this.#hidden.rows;
  }

  get hiddenColumns(): ReadonlySet<number> {
    return this.#hidden.columns;
  }

  get merges(): readonly CellRange[] {
    return this.#merges;
  }

  /** Conditional formatting rules, in the order they're checked. */
  get conditionalFormats(): readonly ConditionalFormat[] {
    return this.#conditionalFormats;
  }

  /** Charts over the grid, back to front. */
  get charts(): readonly SheetChart[] {
    return this.#charts;
  }

  /** Data validation rules; the first covering a cell applies. */
  get validations(): readonly Validation[] {
    return this.#validations;
  }

  mergeAt(row: number, col: number): CellRange | null {
    for (const merge of this.#merges) {
      if (row >= merge.top && row <= merge.bottom && col >= merge.left && col <= merge.right) {
        return merge;
      }
    }
    return null;
  }

  /** Applies an edit as one undoable step (history is the workbook's, as in Sheets). */
  apply(edit: Edit) {
    this.workbook.apply([{ sheet: this, edit }]);
  }

  /** Undoes the workbook's last step; returns this sheet's part of it, if any. */
  undo(): Edit | null {
    return this.workbook.undo()?.edits.find((e) => e.sheet === this)?.edit ?? null;
  }

  redo(): Edit | null {
    return this.workbook.redo()?.edits.find((e) => e.sheet === this)?.edit ?? null;
  }

  /**
   * Writes one side of an edit, for the workbook's history (use apply() to make an edit). Listeners
   * are told by notify(), once the whole step is written.
   */
  write(edit: Edit, side: 'before' | 'after') {
    this.#write(edit, side);
  }

  notify() {
    this.#notify();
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

  /**
   * Writes one side of an edit. With a structure change, deleted lines are cleared and then the
   * lines move before the rest is written (in the new coordinates); undo goes the other way.
   */
  #write(edit: Edit, side: 'before' | 'after') {
    const { structure } = edit;
    if (structure && side === 'after') {
      if (structure.cleared) this.#writeChanges(structure.cleared, side);
      this.#restructure(structure, false);
    }
    this.#writeChanges(edit, side);
    if (structure && side === 'before') {
      this.#restructure(structure, true);
      if (structure.cleared) this.#writeChanges(structure.cleared, side);
    }
  }

  /** Moves everything keyed by row (or column) to where `change` (or its undo) puts it. */
  #restructure(change: StructureChange, undo: boolean) {
    const applied = undo ? inverseChange(change) : change;
    const lines = lineMap(applied);
    const delta =
      applied.kind === 'insert' ? applied.count : applied.kind === 'delete' ? -applied.count : 0;
    if (change.axis === 'rows') {
      remapKeys(this.#cells, lines);
      remapKeys(this.#formats, lines);
      remapKeys(this.#notes, lines);
      remapKeys(this.#comments, lines);
      remapKeys(this.#autoHeights, lines);
      this.rowCount = Math.max(1, Math.min(MAX_ROWS, this.rowCount + delta));
      this.#rows = null;
    } else {
      for (const cols of this.#cells.values()) remapKeys(cols, lines);
      for (const cols of this.#formats.values()) remapKeys(cols, lines);
      for (const cols of this.#notes.values()) remapKeys(cols, lines);
      for (const cols of this.#comments.values()) remapKeys(cols, lines);
      this.columnCount = Math.max(1, Math.min(MAX_COLUMNS, this.columnCount + delta));
      this.#columns = null;
    }
    remapKeys(this.#sizes[change.axis], lines);
    remapSet(this.#hidden[change.axis], lines);
  }

  #writeChanges(edit: Edit, side: 'before' | 'after') {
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
    for (const change of edit.notes ?? []) {
      setIn(this.#notes, change.row, change.col, change[side]);
    }
    for (const change of edit.threads ?? []) {
      setIn(this.#comments, change.row, change.col, change[side]);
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
      if (change[side]) this.#hidden[change.axis].add(change.index);
      else this.#hidden[change.axis].delete(change.index);
      if (change.axis === 'rows') this.#rows = null;
      else this.#columns = null;
    }
    if (edit.merges) this.#merges = edit.merges[side];
    if (edit.frozen) [this.frozenRows, this.frozenColumns] = edit.frozen[side];
    if (edit.filter) this.#filter = edit.filter[side];
    if (edit.conditionalFormats) this.#conditionalFormats = edit.conditionalFormats[side];
    if (edit.validations) this.#validations = edit.validations[side];
    if (edit.charts) this.#charts = edit.charts[side];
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
    if (this.#filter || this.#filtered.size > 0) this.#refilter();
  }

  /** Works out which rows the filter hides: those showing a hidden value in a filtered column. */
  #refilter() {
    const filtered = new Set<number>();
    const filter = this.#filter;
    if (filter) {
      const columns = Object.entries(filter.hidden).map(
        ([col, values]) => [Number(col), new Set(values)] as const,
      );
      for (let row = filter.range.top + 1; row <= filter.range.bottom && columns.length; row++) {
        for (const [col, values] of columns) {
          if (values.has(this.getDisplay(row, col)?.text ?? '')) {
            filtered.add(row);
            break;
          }
        }
      }
    }
    if (
      filtered.size === this.#filtered.size &&
      [...filtered].every((r) => this.#filtered.has(r))
    ) {
      return;
    }
    this.#filtered.clear();
    for (const row of filtered) this.#filtered.add(row);
    this.#rows = null;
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
      const rotation = format?.rotation;
      // One line in the default font fits the default height.
      if (
        !display ||
        (!rotation && size <= CELL_FONT_SIZE && !wrap && !display.text.includes('\n'))
      ) {
        continue;
      }
      if (this.mergeAt(row, col)) continue;
      if (rotation) {
        const font = cellFont(format, this.workbook.fontFamily);
        const height = rotatedHeight(display.text, font, size, rotation);
        needed = Math.max(needed, Math.ceil(height + CELL_PADDING.top + CELL_PADDING.bottom + 1));
        continue;
      }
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
