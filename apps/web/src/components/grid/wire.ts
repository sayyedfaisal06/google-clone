import type { SheetChart } from './chart-data.ts';
import { clearedLines } from './commands.ts';
import type { CommentChange, CommentThread } from './comments.ts';
import type { ConditionalFormat } from './conditional.ts';
import type { CellFormat } from './format.ts';
import { inputFromJson, inputToJson } from './model.ts';
import type {
  Axis,
  Edit,
  InputJson,
  SheetFilter,
  SheetModel,
  SheetSnapshot,
  TabLook,
} from './model.ts';
import type { CellRange } from './selection.ts';
import { inverseChange } from './structure.ts';
import type { StructureChange } from './structure.ts';
import type { Validation } from './validation.ts';
import type { Step } from './workbook.ts';

/** The whole workbook as JSON (what the server keeps as a snapshot or version). */
export interface WorkbookSnapshot {
  version: 1;
  /** In tab order. */
  sheets: SheetSnapshot[];
  namedRanges: { name: string; sheet: number; range: CellRange }[];
}

/**
 * A change to a workbook as JSON, sent to the server and on to other sessions (like Sheets'
 * commands). Sheets are named by gid. Each op sets values, so applying it again changes nothing.
 */
export type WireOp =
  | { t: 'cells'; s: number; v: [number, number, InputJson][] }
  | { t: 'formats'; s: number; v: [number, number, CellFormat | null][] }
  | { t: 'notes'; s: number; v: [number, number, string | null][] }
  | { t: 'sizes'; s: number; axis: Axis; v: [number, number | null][] }
  | { t: 'hidden'; s: number; axis: Axis; v: [number, boolean][] }
  | { t: 'merges'; s: number; v: CellRange[] }
  | { t: 'cf'; s: number; v: ConditionalFormat[] }
  | { t: 'validations'; s: number; v: Validation[] }
  | { t: 'charts'; s: number; v: SheetChart[] }
  | { t: 'filter'; s: number; v: SheetFilter | null }
  | { t: 'frozen'; s: number; v: [number, number] }
  | { t: 'structure'; s: number; v: StructureChange }
  /** The tabs in order (gids), with any sheet new to them in full. */
  | { t: 'sheets'; v: { order: number[]; added: SheetSnapshot[] } }
  | { t: 'rename'; s: number; v: string }
  /** A tab's colour and whether the sheet is hidden. */
  | { t: 'tab'; s: number; v: TabLook }
  | { t: 'names'; v: WorkbookSnapshot['namedRanges'] }
  | { t: 'comment'; s: number; row: number; col: number; v: CommentChange }
  /**
   * Sets cells' comments outright: comments of deleted rows or columns coming back with them, and
   * taking back a comment change. Comments people write are sent as 'comment', which merge.
   */
  | { t: 'threads'; s: number; v: [number, number, CommentThread | null][] }
  /** Replaces everything (restoring a version). */
  | { t: 'restore'; v: WorkbookSnapshot };

/** The ops for one side of an edit's changes (not its structure), in the order the model writes them. */
function changeOps(gid: number, edit: Edit, side: 'before' | 'after'): WireOp[] {
  const ops: WireOp[] = [];
  if (edit.cells?.length) {
    ops.push({
      t: 'cells',
      s: gid,
      v: edit.cells.map((c) => [c.row, c.col, inputToJson(c[side])]),
    });
  }
  if (edit.formats?.length) {
    ops.push({ t: 'formats', s: gid, v: edit.formats.map((f) => [f.row, f.col, f[side] ?? null]) });
  }
  if (edit.notes?.length) {
    ops.push({ t: 'notes', s: gid, v: edit.notes.map((n) => [n.row, n.col, n[side] ?? null]) });
  }
  if (edit.threads?.length) {
    ops.push({ t: 'threads', s: gid, v: edit.threads.map((c) => [c.row, c.col, c[side] ?? null]) });
  }
  for (const axis of ['rows', 'columns'] as const) {
    const sizes = edit.sizes?.filter((change) => change.axis === axis) ?? [];
    if (sizes.length) {
      ops.push({ t: 'sizes', s: gid, axis, v: sizes.map((c) => [c.index, c[side] ?? null]) });
    }
    const hidden = edit.hidden?.filter((change) => change.axis === axis) ?? [];
    if (hidden.length) {
      ops.push({ t: 'hidden', s: gid, axis, v: hidden.map((c) => [c.index, c[side]]) });
    }
  }
  if (edit.merges) ops.push({ t: 'merges', s: gid, v: edit.merges[side] });
  if (edit.frozen) ops.push({ t: 'frozen', s: gid, v: edit.frozen[side] });
  if (edit.filter) ops.push({ t: 'filter', s: gid, v: edit.filter[side] });
  if (edit.conditionalFormats) ops.push({ t: 'cf', s: gid, v: edit.conditionalFormats[side] });
  if (edit.validations) ops.push({ t: 'validations', s: gid, v: edit.validations[side] });
  if (edit.charts) ops.push({ t: 'charts', s: gid, v: edit.charts[side] });
  return ops;
}

/** One side of an edit as ops: a structure change, then the rest, or for undo the other way. */
export function editOps(gid: number, edit: Edit, side: 'before' | 'after'): WireOp[] {
  const { structure } = edit;
  if (!structure) return changeOps(gid, edit, side);
  const { cleared: _cleared, ...change } = structure;
  if (side === 'after') {
    // Deleted lines' contents go with them; no need to clear them first.
    return [{ t: 'structure', s: gid, v: change }, ...changeOps(gid, edit, side)];
  }
  return [
    ...changeOps(gid, edit, side),
    { t: 'structure', s: gid, v: inverseChange(change) },
    ...(structure.cleared ? changeOps(gid, structure.cleared, side) : []),
  ];
}

/** What a step did (`after`, when applied or redone) or undid (`before`), as ops in order. */
export function stepOps(step: Step, side: 'before' | 'after'): WireOp[] {
  const sheetOps: WireOp[] = [];
  if (step.sheets) {
    const before = new Set(step.sheets[side === 'after' ? 'before' : 'after']);
    sheetOps.push({
      t: 'sheets',
      v: {
        order: step.sheets[side].map((sheet) => sheet.gid),
        added: step.sheets[side].filter((sheet) => !before.has(sheet)).map((s) => s.toSnapshot()),
      },
    });
  }
  for (const change of step.names ?? []) {
    sheetOps.push({ t: 'rename', s: change.sheet.gid, v: change[side] });
  }
  for (const change of step.tabs ?? []) {
    sheetOps.push({ t: 'tab', s: change.sheet.gid, v: change[side] });
  }
  if (step.namedRanges) {
    sheetOps.push({
      t: 'names',
      v: step.namedRanges[side].map(({ name, sheet, range }) => ({
        name,
        sheet: sheet.gid,
        range,
      })),
    });
  }
  const edits = side === 'after' ? step.edits : [...step.edits].reverse();
  const cellOps = edits.flatMap(({ sheet, edit }) => editOps(sheet.gid, edit, side));
  return side === 'after' ? [...sheetOps, ...cellOps] : [...cellOps, ...sheetOps];
}

/**
 * An op as an edit to write to a sheet as it is now (its `before` values read from it), for
 * applying others' changes. `null` for ops that aren't about a sheet's cells.
 */
export function opEdit(sheet: SheetModel, op: WireOp): Edit | null {
  switch (op.t) {
    case 'cells':
      return {
        cells: op.v.map(([row, col, input]) => ({
          row,
          col,
          before: sheet.getInput(row, col),
          after: inputFromJson(input),
        })),
      };
    case 'formats':
      return {
        formats: op.v.map(([row, col, format]) => ({
          row,
          col,
          before: sheet.formatAt(row, col),
          after: format ?? undefined,
        })),
      };
    case 'notes':
      return {
        notes: op.v.map(([row, col, note]) => ({
          row,
          col,
          before: sheet.noteAt(row, col),
          after: note ?? undefined,
        })),
      };
    case 'threads':
      return {
        threads: op.v.map(([row, col, thread]) => ({
          row,
          col,
          before: sheet.commentAt(row, col),
          after: thread ?? undefined,
        })),
      };
    case 'sizes':
      return {
        sizes: op.v.map(([index, size]) => ({
          axis: op.axis,
          index,
          before: sheet.sizeOverride(op.axis, index),
          after: size ?? undefined,
        })),
      };
    case 'hidden':
      return {
        hidden: op.v.map(([index, hidden]) => ({
          axis: op.axis,
          index,
          before: sheet.isHidden(op.axis, index),
          after: hidden,
        })),
      };
    case 'merges':
      return { merges: { before: [...sheet.merges], after: op.v } };
    case 'cf':
      return { conditionalFormats: { before: [...sheet.conditionalFormats], after: op.v } };
    case 'validations':
      return { validations: { before: [...sheet.validations], after: op.v } };
    case 'charts':
      return { charts: { before: [...sheet.charts], after: op.v } };
    case 'filter':
      return { filter: { before: sheet.filter, after: op.v } };
    case 'frozen':
      return { frozen: { before: [sheet.frozenRows, sheet.frozenColumns], after: op.v } };
    case 'structure':
      // What deleted lines held, so the edit can be taken back.
      return { structure: { ...op.v, cleared: clearedLines(sheet, op.v) } };
    default:
      return null;
  }
}
