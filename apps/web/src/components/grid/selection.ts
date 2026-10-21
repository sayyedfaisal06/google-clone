import { columnLabel } from './labels.ts';

export interface CellPosition {
  row: number;
  col: number;
}

/** Rectangle of cells; all bounds are inclusive. */
export interface CellRange {
  top: number;
  left: number;
  bottom: number;
  right: number;
}

/**
 * The selected ranges (the last one is the current range), the active cell, and the anchor that
 * Shift+click / Shift+Arrow extend the current range from.
 */
export interface Selection {
  ranges: CellRange[];
  active: CellPosition;
  anchor: CellPosition;
}

export function rangeOf(a: CellPosition, b: CellPosition = a): CellRange {
  return {
    top: Math.min(a.row, b.row),
    left: Math.min(a.col, b.col),
    bottom: Math.max(a.row, b.row),
    right: Math.max(a.col, b.col),
  };
}

export function singleCell(cell: CellPosition): Selection {
  return { ranges: [rangeOf(cell)], active: cell, anchor: cell };
}

export function currentRange(selection: Selection): CellRange {
  return selection.ranges[selection.ranges.length - 1];
}

export function withCurrentRange(selection: Selection, range: CellRange): Selection {
  return { ...selection, ranges: [...selection.ranges.slice(0, -1), range] };
}

export function isSingleCell(range: CellRange): boolean {
  return range.top === range.bottom && range.left === range.right;
}

export function rangesEqual(a: CellRange, b: CellRange): boolean {
  return a.top === b.top && a.left === b.left && a.bottom === b.bottom && a.right === b.right;
}

export function containsCell(range: CellRange, cell: CellPosition): boolean {
  return (
    cell.row >= range.top &&
    cell.row <= range.bottom &&
    cell.col >= range.left &&
    cell.col <= range.right
  );
}

/** The corner of `range` opposite `anchor`: the one Shift+Arrow moves. */
export function movingCorner(range: CellRange, anchor: CellPosition): CellPosition {
  return {
    row: anchor.row === range.top ? range.bottom : range.top,
    col: anchor.col === range.left ? range.right : range.left,
  };
}

/** A1-style address, e.g. `B3`. */
export function cellAddress(cell: CellPosition): string {
  return `${columnLabel(cell.col)}${cell.row + 1}`;
}

export function unionRange(a: CellRange, b: CellRange): CellRange {
  return {
    top: Math.min(a.top, b.top),
    left: Math.min(a.left, b.left),
    bottom: Math.max(a.bottom, b.bottom),
    right: Math.max(a.right, b.right),
  };
}

export function intersects(a: CellRange, b: CellRange): boolean {
  return a.top <= b.bottom && b.top <= a.bottom && a.left <= b.right && b.left <= a.right;
}

/** `range` grown until it fully contains every merged cell it touches. */
export function expandToMerges(range: CellRange, merges: readonly CellRange[]): CellRange {
  let result = range;
  let grown = true;
  while (grown) {
    grown = false;
    for (const merge of merges) {
      if (!intersects(result, merge)) continue;
      const union = unionRange(result, merge);
      if (!rangesEqual(union, result)) {
        result = union;
        grown = true;
      }
    }
  }
  return result;
}

/**
 * `range` without one cell, as up to four rectangles: the rows above, the cells to its left and
 * right, and the rows below (how Sheets splits a range when you Cmd/Ctrl+click inside it).
 */
export function subtractCell(range: CellRange, cell: CellPosition): CellRange[] {
  const pieces: CellRange[] = [];
  if (cell.row > range.top) pieces.push({ ...range, bottom: cell.row - 1 });
  if (cell.col > range.left) {
    pieces.push({ top: cell.row, bottom: cell.row, left: range.left, right: cell.col - 1 });
  }
  if (cell.col < range.right) {
    pieces.push({ top: cell.row, bottom: cell.row, left: cell.col + 1, right: range.right });
  }
  if (cell.row < range.bottom) pieces.push({ ...range, top: cell.row + 1 });
  return pieces;
}

/** Adds `range`, joining it with selected ranges directly beside it that span the same rows. */
export function addRange(ranges: readonly CellRange[], range: CellRange): CellRange[] {
  let added = range;
  let rest = [...ranges];
  for (let joined = true; joined;) {
    joined = false;
    for (const other of rest) {
      const sameRows = other.top === added.top && other.bottom === added.bottom;
      if (sameRows && (other.right === added.left - 1 || other.left === added.right + 1)) {
        added = unionRange(added, other);
        rest = rest.filter((r) => r !== other);
        joined = true;
        break;
      }
    }
  }
  return [...rest, added];
}
