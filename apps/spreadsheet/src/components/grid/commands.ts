import { MAX_CLIPBOARD_CELLS } from './constants.ts';
import { fillLine } from './fill.ts';
import { compactFormat, DECIMAL_FORMATS, decimalsOf } from './format.ts';
import type { SheetChart } from './chart-data.ts';
import type { ConditionalFormat } from './conditional.ts';
import type { Border, CellBorders, CellFormat } from './format.ts';
import { Formula } from './formula/formula.ts';
import { moveReferences, remapFormula, shiftFormula } from './formula/references.ts';
import { parseInput } from './input.ts';
import { withFoundLinks } from './links.ts';
import type { LinkRun } from './links.ts';
import type {
  Axis,
  CellChange,
  CellInput,
  Edit,
  FormatChange,
  NoteChange,
  SheetFilter,
  SheetModel,
} from './model.ts';
import { generalNumber } from './number-text.ts';
import { containsCell, intersects, rangeOf, unionRange } from './selection.ts';
import type { CellPosition, CellRange } from './selection.ts';
import { lineMap, mapRange, mapSpan } from './structure.ts';
import type { StructureChange } from './structure.ts';
import type { Validation } from './validation.ts';
import type { Step } from './workbook.ts';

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
      !extra.sizes &&
      !extra.notes?.length
    ) {
      return null;
    }
    return { ...extra, cells, formats };
  }
}

/**
 * The edit that sets a cell to what was typed in it. A number format detected from the text ($5,
 * 12%, a date) applies unless the cell already has a number format; its other formatting stays.
 * Addresses typed become links (as in Sheets), along with the `links` made while editing; with
 * `unlink`, the cell's own link goes (its text was linked in parts instead).
 */
export function inputEdit(
  model: SheetModel,
  cell: CellPosition,
  text: string,
  links: readonly LinkRun[] = [],
  unlink = false,
): Edit | null {
  const before = model.formatAt(cell.row, cell.col);
  // Typing over a smart chip makes the cell what was typed (as in Sheets).
  let format = before?.chip ? compactFormat({ ...before, chip: undefined }) : before;
  const parsed = parseInput(text, format);
  const builder = new EditBuilder(model);
  builder.setInput(cell.row, cell.col, parsed.value);
  if (parsed.format && (!format?.type || format.type === 'general')) {
    format = { ...format, ...parsed.format };
  }
  format = linkedFormat(format, parsed.value, text, links);
  if (unlink && format?.link) format = compactFormat({ ...format, link: undefined });
  if (format !== before) builder.setFormat(cell.row, cell.col, format);
  return builder.build({ range: rangeOf(cell) });
}

/**
 * A cell's format with links on the `text` it was given: on parts of a text value (and on the
 * addresses in it, see findLinks), or on the whole cell for another value linked as a whole (a
 * pasted linked number). Text links it had for other text go.
 */
export function linkedFormat(
  format: CellFormat | undefined,
  value: CellInput | null,
  text: string,
  links: readonly LinkRun[],
): CellFormat | undefined {
  if (typeof value === 'string') {
    const runs = withFoundLinks(value, links);
    if (runs.length > 0) return { ...format, textLinks: { text: value, runs } };
  } else if (
    value !== null &&
    !(value instanceof Formula) &&
    links.length === 1 &&
    links[0].start === 0 &&
    links[0].end >= text.trim().length
  ) {
    return { ...format, link: links[0].link };
  }
  return format?.textLinks ? compactFormat({ ...format, textLinks: undefined }) : format;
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
  /** Paste only the formats, keeping the cells' contents (paste special). */
  formatsOnly?: boolean;
  /**
   * The text parsed and the links on it (from the clipboard's HTML; addresses in the text are
   * linked anyway), put on the format pasted, or else on the cell's own.
   */
  links?: (row: number, col: number) => { text: string; runs: readonly LinkRun[] };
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
      if (source.formatsOnly) {
        builder.setFormat(row, col, source.format(sr, sc));
        continue;
      }
      const input = source.input(sr, sc);
      const shifted =
        source.origin && !source.cutRange
          ? shiftInput(input, row - (source.origin.row + sr), col - (source.origin.col + sc))
          : input;
      builder.setInput(row, col, shifted);
      const format = source.format(sr, sc);
      const links = source.links?.(sr, sc);
      if (links) {
        const base = format ?? (source.formatsDetected ? model.formatAt(row, col) : undefined);
        builder.setFormat(row, col, linkedFormat(base, shifted, links.text, links.runs));
      } else if (!source.formatsDetected || format) builder.setFormat(row, col, format);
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

export function hideLinesEdit(
  model: SheetModel,
  axis: Axis,
  lines: number[],
  hidden: boolean,
): Edit | null {
  const changes = lines
    .filter((index) => model.isHidden(axis, index) !== hidden)
    .map((index) => ({ axis, index, before: !hidden, after: hidden }));
  return changes.length > 0 ? { hidden: changes } : null;
}

export function hideRowsEdit(model: SheetModel, rows: number[], hidden: boolean): Edit | null {
  return hideLinesEdit(model, 'rows', rows, hidden);
}

function range(from: number, to: number): number[] {
  return Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i);
}

/**
 * What the lines a deletion removes hold (cells, formats, sizes, hidden flags, notes, comments), to
 * restore on undo.
 */
export function clearedLines(sheet: SheetModel, change: StructureChange): Edit | undefined {
  if (change.kind !== 'delete') return undefined;
  const { axis } = change;
  const last = change.index + change.count - 1;
  const lines: CellRange =
    axis === 'rows'
      ? { top: change.index, bottom: last, left: 0, right: sheet.columnCount - 1 }
      : { top: 0, bottom: sheet.rowCount - 1, left: change.index, right: last };
  const builder = new EditBuilder(sheet);
  for (const [row, col] of sheet.cellsIn(lines)) builder.setInput(row, col, null);
  for (const [row, col] of sheet.formatsIn(lines)) builder.setFormat(row, col, undefined);
  const sizes = [];
  const hidden = [];
  for (let index = change.index; index <= last; index++) {
    const size = sheet.sizeOverride(axis, index);
    if (size !== undefined) sizes.push({ axis, index, before: size, after: undefined });
    if (sheet.isHidden(axis, index)) hidden.push({ axis, index, before: true, after: false });
  }
  const notes = [...sheet.notesIn(lines)].map(([row, col, note]) => ({
    row,
    col,
    before: note,
    after: undefined,
  }));
  const threads = [...sheet.commentsIn(lines)].map(([row, col, thread]) => ({
    row,
    col,
    before: thread,
    after: undefined,
  }));
  return builder.build({ sizes, hidden, notes, threads }) ?? undefined;
}

/*
 * Where a sheet's merges, rules, charts, frozen lines and filter go when rows or columns are
 * inserted, deleted or moved (for structureEdits, and for rebasing edits not yet saved).
 */

export function mapMerges(merges: readonly CellRange[], change: StructureChange): CellRange[] {
  const map = lineMap(change);
  const size = (range: CellRange) =>
    change.axis === 'rows' ? range.bottom - range.top : range.right - range.left;
  return merges.flatMap((merge) => {
    const mapped = mapRange(merge, change.axis, map);
    // A merge stays whole: one split by a move, or reduced to a single cell, goes.
    if (!mapped || (change.kind === 'move' && size(mapped) !== size(merge))) return [];
    return mapped.top === mapped.bottom && mapped.left === mapped.right ? [] : [mapped];
  });
}

/** `sheetName`: the sheet's name, for the references in custom-formula rules. */
export function mapConditionalFormats(
  formats: readonly ConditionalFormat[],
  change: StructureChange,
  sheetName: string,
): ConditionalFormat[] {
  const { axis } = change;
  const map = lineMap(change);
  return formats.flatMap((format) => {
    const ranges = format.ranges.flatMap((range) => mapRange(range, axis, map) ?? []);
    if (ranges.length === 0) return [];
    const { rule } = format;
    return [
      {
        ...format,
        ranges,
        rule:
          rule.kind === 'condition'
            ? {
                ...rule,
                values: rule.values.map((v) => remapFormula(v, sheetName, sheetName, axis, map)),
              }
            : rule,
      },
    ];
  });
}

export function mapValidations(
  validations: readonly Validation[],
  change: StructureChange,
): Validation[] {
  const map = lineMap(change);
  return validations.flatMap((validation) => {
    const ranges = validation.ranges.flatMap((range) => mapRange(range, change.axis, map) ?? []);
    return ranges.length > 0 ? [{ ...validation, ranges }] : [];
  });
}

/** Charts keep their data (what survives of it) and stay by their cell. */
export function mapCharts(charts: readonly SheetChart[], change: StructureChange): SheetChart[] {
  const { axis } = change;
  const map = lineMap(change);
  return charts.flatMap((chart) => {
    const range = mapRange(chart.range, axis, map);
    if (!range) return [];
    const at = axis === 'rows' ? chart.anchor.row : chart.anchor.col;
    const moved = mapSpan(map, at, at)?.[0] ?? map(at - 1) ?? at;
    const anchor =
      axis === 'rows' ? { ...chart.anchor, row: moved } : { ...chart.anchor, col: moved };
    return [{ ...chart, range, anchor }];
  });
}

/** Frozen rows and columns: inserting inside them adds to them, deleting them takes away. */
export function mapFrozen(frozen: [number, number], change: StructureChange): [number, number] {
  const count = change.axis === 'rows' ? frozen[0] : frozen[1];
  const after =
    change.kind === 'insert' && change.index < count
      ? count + change.count
      : change.kind === 'delete'
        ? count - Math.max(0, Math.min(count, change.index + change.count) - change.index)
        : count;
  return change.axis === 'rows' ? [after, frozen[1]] : [frozen[0], after];
}

/** The filter's range follows, as do its columns' hidden values. */
export function mapFilter(filter: SheetFilter | null, change: StructureChange): SheetFilter | null {
  const map = lineMap(change);
  const range = filter && mapRange(filter.range, change.axis, map);
  if (!filter || !range) return null;
  return {
    range,
    hidden:
      change.axis === 'rows'
        ? filter.hidden
        : Object.fromEntries(
            Object.entries(filter.hidden).flatMap(([col, values]) => {
              const to = map(Number(col));
              return to === null ? [] : [[to, values]];
            }),
          ),
  };
}

/**
 * The workbook step for inserting, deleting or moving rows or columns of `sheet`: the lines'
 * contents, sizes and hidden flags move (deleted ones are kept for undo), and so do merges,
 * conditional formatting and frozen lines, and every formula in the workbook that refers to them.
 * `select` is what to select afterwards (and when the step is undone or redone).
 */
export function structureEdits(
  sheet: SheetModel,
  change: StructureChange,
  select?: CellRange,
): Step['edits'] {
  const { axis } = change;
  const map = lineMap(change);
  const edits: Step['edits'] = [];
  const along = (row: number, col: number) => (axis === 'rows' ? row : col);

  for (const target of sheet.workbook.sheets) {
    const cells = [];
    for (const [row, col, input] of target.allCells()) {
      if (!(input instanceof Formula)) continue;
      const moved = target === sheet ? map(along(row, col)) : along(row, col);
      if (moved === null) continue;
      const text = remapFormula(input.text, target.name, sheet.name, axis, map);
      if (text === input.text) continue;
      const [r, c] =
        target === sheet && axis === 'rows'
          ? [moved, col]
          : target === sheet
            ? [row, moved]
            : [row, col];
      cells.push({ row: r, col: c, before: input, after: new Formula(text) });
    }
    if (target !== sheet) {
      if (cells.length > 0) edits.push({ sheet: target, edit: { cells } });
      continue;
    }
    const frozen: [number, number] = [sheet.frozenRows, sheet.frozenColumns];
    edits.unshift({
      sheet,
      edit: {
        structure: { ...change, cleared: clearedLines(sheet, change) },
        filter: sheet.filter
          ? { before: sheet.filter, after: mapFilter(sheet.filter, change) }
          : undefined,
        cells,
        merges: { before: [...sheet.merges], after: mapMerges(sheet.merges, change) },
        conditionalFormats: {
          before: [...sheet.conditionalFormats],
          after: mapConditionalFormats(sheet.conditionalFormats, change, sheet.name),
        },
        validations: {
          before: [...sheet.validations],
          after: mapValidations(sheet.validations, change),
        },
        charts: { before: [...sheet.charts], after: mapCharts(sheet.charts, change) },
        frozen: { before: frozen, after: mapFrozen(frozen, change) },
        range: select,
      },
    });
  }
  return edits;
}

/**
 * The workbook step for dragging the cells `source` so their top-left lands on `to`: their contents
 * and formats move (formulas unchanged, as with cut and paste), the cells left behind are cleared,
 * merges inside move with them, and references to the moved cells anywhere follow them.
 */
export function moveCellsEdits(
  sheet: SheetModel,
  source: CellRange,
  to: CellPosition,
): Step['edits'] {
  const dRow = to.row - source.top;
  const dCol = to.col - source.left;
  const target = {
    top: to.row,
    left: to.col,
    bottom: source.bottom + dRow,
    right: source.right + dCol,
  };
  const rewrite = (input: CellInput | null, own: SheetModel) =>
    input instanceof Formula
      ? new Formula(moveReferences(input.text, own.name, sheet.name, source, dRow, dCol))
      : input;
  const edits: Step['edits'] = [];
  for (const other of sheet.workbook.sheets) {
    if (other === sheet) continue;
    const cells = [];
    for (const [row, col, input] of other.allCells()) {
      const after = rewrite(input, other);
      if (!sameInput(input, after)) cells.push({ row, col, before: input, after });
    }
    if (cells.length > 0) edits.push({ sheet: other, edit: { cells } });
  }

  const builder = new EditBuilder(sheet);
  // Formulas elsewhere on the sheet that refer to the moved cells.
  for (const [row, col, input] of sheet.allCells()) {
    const cell = { row, col };
    if (containsCell(source, cell) || containsCell(target, cell)) continue;
    const after = rewrite(input, sheet);
    if (!sameInput(input, after)) builder.setInput(row, col, after);
  }
  // Leave the source empty, then write the moved cells (which may overlap it).
  for (const [row, col] of sheet.cellsIn(source)) builder.setInput(row, col, null);
  for (const [row, col] of sheet.formatsIn(source)) builder.setFormat(row, col, undefined);
  for (let row = source.top; row <= source.bottom; row++) {
    for (let col = source.left; col <= source.right; col++) {
      builder.setInput(row + dRow, col + dCol, rewrite(sheet.getInput(row, col), sheet));
      builder.setFormat(row + dRow, col + dCol, sheet.formatAt(row, col));
    }
  }
  const merges = sheet.merges.flatMap((merge) => {
    const inside =
      merge.top >= source.top &&
      merge.bottom <= source.bottom &&
      merge.left >= source.left &&
      merge.right <= source.right;
    if (inside) {
      return [
        {
          top: merge.top + dRow,
          bottom: merge.bottom + dRow,
          left: merge.left + dCol,
          right: merge.right + dCol,
        },
      ];
    }
    return intersects(merge, target) ? [] : [merge];
  });
  // Notes move with their cells.
  const notes = new Map<string, NoteChange>();
  const note = (row: number, col: number, after: string | undefined) =>
    notes.set(`${row}:${col}`, {
      row,
      col,
      before: notes.get(`${row}:${col}`)?.before ?? sheet.noteAt(row, col),
      after,
    });
  const moving = [...sheet.notesIn(source)];
  for (const [row, col] of moving) note(row, col, undefined);
  for (const [row, col] of sheet.notesIn(target)) note(row, col, undefined);
  for (const [row, col, text] of moving) note(row + dRow, col + dCol, text);
  const edit = builder.build({
    merges: { before: [...sheet.merges], after: merges },
    notes: [...notes.values()].filter((change) => change.before !== change.after),
    range: target,
  });
  return edit ? [{ sheet, edit }, ...edits] : edits;
}

/** Sheets' ascending order: numbers, then text (ignoring case), then booleans, then errors. */
function sortRank(value: unknown): number {
  if (typeof value === 'number') return 0;
  if (typeof value === 'string') return 1;
  if (typeof value === 'boolean') return 2;
  return 3;
}

const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

/**
 * Sorts the rows of `range` by their values in column `col`, ascending or descending, with blank
 * cells last either way (as in Sheets). Contents and formats move with their rows; relative
 * references in moved formulas move with them. Refuses ranges with merged cells.
 */
export function sortEdit(
  model: SheetModel,
  range: CellRange,
  col: number,
  ascending: boolean,
): Edit | null {
  if (model.merges.some((merge) => intersects(merge, range))) return null;
  const rows = Array.from({ length: range.bottom - range.top + 1 }, (_, i) => range.top + i);
  const keyed = rows.map((row) => {
    const value = model.getValue(row, col);
    return { row, value, blank: value === null || value === '' };
  });
  keyed.sort((a, b) => {
    if (a.blank || b.blank) return Number(a.blank) - Number(b.blank);
    const order =
      sortRank(a.value) - sortRank(b.value) ||
      (typeof a.value === 'number' && typeof b.value === 'number'
        ? a.value - b.value
        : collator.compare(String(a.value), String(b.value)));
    return ascending ? order : -order;
  });
  const builder = new EditBuilder(model);
  keyed.forEach(({ row: source }, i) => {
    const target = range.top + i;
    if (source === target) return;
    for (let c = range.left; c <= range.right; c++) {
      builder.setInput(target, c, shiftInput(model.getInput(source, c), target - source, 0));
      builder.setFormat(target, c, model.formatAt(source, c));
    }
  });
  return builder.build({ range });
}
