import type { CellPosition, CellRange } from './selection.ts';

export type Direction = 'up' | 'down' | 'left' | 'right';

export const DELTAS: Record<Direction, [row: number, col: number]> = {
  up: [-1, 0],
  down: [1, 0],
  left: [0, -1],
  right: [0, 1],
};

export interface NavContext {
  rowCount: number;
  columnCount: number;
  isEmpty: (row: number, col: number) => boolean;
  /** Hidden rows and columns are skipped by every move. */
  isHidden?: (row: number) => boolean;
  isColumnHidden?: (col: number) => boolean;
  mergeAt?: (row: number, col: number) => CellRange | null;
}

/** One step from (row, col), skipping hidden rows; null past the sheet's edge. */
function step(row: number, col: number, dRow: number, dCol: number, ctx: NavContext) {
  let r = row + dRow;
  while (dRow !== 0 && r >= 0 && r < ctx.rowCount && ctx.isHidden?.(r)) r += dRow;
  let c = col + dCol;
  while (dCol !== 0 && c >= 0 && c < ctx.columnCount && ctx.isColumnHidden?.(c)) c += dCol;
  return r >= 0 && r < ctx.rowCount && c >= 0 && c < ctx.columnCount ? { row: r, col: c } : null;
}

/**
 * Arrow-key move: one visible cell, leaving a merged cell from its far edge and landing on a merged
 * cell's top-left (as in Sheets). Stays put at the sheet's edge.
 */
export function moveCell(
  from: CellPosition,
  dRow: number,
  dCol: number,
  ctx: NavContext,
): CellPosition {
  const merge = ctx.mergeAt?.(from.row, from.col);
  let { row, col } = from;
  if (merge) {
    if (dRow > 0) row = merge.bottom;
    if (dRow < 0) row = merge.top;
    if (dCol > 0) col = merge.right;
    if (dCol < 0) col = merge.left;
  }
  const to = step(row, col, dRow, dCol, ctx);
  if (!to) return from;
  const landing = ctx.mergeAt?.(to.row, to.col);
  return landing ? { row: landing.top, col: landing.left } : to;
}

/** One step for extending a range (Shift+Arrow): no merge snapping; null past the edge. */
export function stepCell(
  from: CellPosition,
  dRow: number,
  dCol: number,
  ctx: NavContext,
): CellPosition {
  return step(from.row, from.col, dRow, dCol, ctx) ?? from;
}

export function clampCell(cell: CellPosition, ctx: NavContext): CellPosition {
  return {
    row: Math.min(Math.max(cell.row, 0), ctx.rowCount - 1),
    col: Math.min(Math.max(cell.col, 0), ctx.columnCount - 1),
  };
}

/**
 * Ctrl/Cmd+Arrow target: from a filled cell with a filled neighbour, the end of that run;
 * otherwise the next filled cell, or the sheet edge if there is none (as in Sheets and Excel).
 */
export function dataEdge(
  from: CellPosition,
  dRow: number,
  dCol: number,
  ctx: NavContext,
): CellPosition {
  const filled = (cell: CellPosition) => !ctx.isEmpty(cell.row, cell.col);
  const next = (cell: CellPosition) => step(cell.row, cell.col, dRow, dCol, ctx);

  let cell = next(from);
  if (!cell) return from;
  if (filled(from) && filled(cell)) {
    for (let after = next(cell); after && filled(after); after = next(after)) cell = after;
    return cell;
  }
  for (let after = next(cell); !filled(cell) && after; after = next(after)) cell = after;
  return cell;
}

/** The block of filled cells connected to `cell`, including diagonally (Excel's "current region"). */
export function dataRegion(cell: CellPosition, ctx: NavContext): CellRange {
  const region = { top: cell.row, left: cell.col, bottom: cell.row, right: cell.col };
  const rowHasData = (row: number, from: number, to: number) => {
    for (let col = from; col <= to; col++) if (!ctx.isEmpty(row, col)) return true;
    return false;
  };
  const colHasData = (col: number, from: number, to: number) => {
    for (let row = from; row <= to; row++) if (!ctx.isEmpty(row, col)) return true;
    return false;
  };

  let grown = true;
  while (grown) {
    grown = false;
    const left = Math.max(0, region.left - 1);
    const right = Math.min(ctx.columnCount - 1, region.right + 1);
    while (region.top > 0 && rowHasData(region.top - 1, left, right)) {
      region.top--;
      grown = true;
    }
    while (region.bottom < ctx.rowCount - 1 && rowHasData(region.bottom + 1, left, right)) {
      region.bottom++;
      grown = true;
    }
    const top = Math.max(0, region.top - 1);
    const bottom = Math.min(ctx.rowCount - 1, region.bottom + 1);
    while (region.left > 0 && colHasData(region.left - 1, top, bottom)) {
      region.left--;
      grown = true;
    }
    while (region.right < ctx.columnCount - 1 && colHasData(region.right + 1, top, bottom)) {
      region.right++;
      grown = true;
    }
  }
  return region;
}

/**
 * Next active cell when Tab/Enter move within a multi-cell range: Tab goes row by row, Enter
 * column by column, wrapping around at the end (as in Sheets).
 */
export function cycleWithin(
  range: CellRange,
  cell: CellPosition,
  direction: Direction,
): CellPosition {
  const forward = direction === 'right' || direction === 'down';
  let { row, col } = cell;
  if (direction === 'left' || direction === 'right') {
    col += forward ? 1 : -1;
    if (col > range.right) {
      col = range.left;
      row = row + 1 > range.bottom ? range.top : row + 1;
    } else if (col < range.left) {
      col = range.right;
      row = row - 1 < range.top ? range.bottom : row - 1;
    }
  } else {
    row += forward ? 1 : -1;
    if (row > range.bottom) {
      row = range.top;
      col = col + 1 > range.right ? range.left : col + 1;
    } else if (row < range.top) {
      row = range.bottom;
      col = col - 1 < range.left ? range.right : col - 1;
    }
  }
  return { row, col };
}
