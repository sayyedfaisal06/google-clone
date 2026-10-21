import {
  CELL_FONT_SIZE,
  CELL_H_INSET,
  CELL_PADDING,
  HEADER_HEIGHT,
  HEADER_WIDTH,
  MAX_SPILL_COLUMNS,
} from './constants.ts';
import type { Alignment } from './format.ts';
import { columnLabel } from './labels.ts';
import type { GridLayout, Pane } from './layout.ts';
import type { Axis, CellDisplay } from './model.ts';
import type { CellPosition, CellRange, Selection } from './selection.ts';
import type { TextMeasurer } from './text.ts';
import type { GridTheme } from './types.ts';

/*
 * Coordinates:
 * - CSS px: layout and text. Text is drawn under `scale(dpr)`.
 * - Device px: rects and lines, drawn with an identity transform and snapped to whole pixels so
 *   1px gridlines stay crisp. A gridline occupies the last device pixel(s) before its boundary,
 *   i.e. inside the row above / the column to the left.
 */

/** Gridline width in CSS px, which cell content loses at its right and bottom edges. */
const GRIDLINE = 1;
const LINE_HEIGHT = CELL_FONT_SIZE * 1.2;
/** Distance from the top of a text line to its baseline. */
const BASELINE = CELL_FONT_SIZE * 0.96;
/** Width of the line between frozen and scrolling rows/columns, in CSS px. */
const FREEZE_LINE = 2;
/** Size of the triangles marking hidden rows in the row headers. */
export const HIDDEN_MARKER = 5;

export interface PaintInput {
  ctx: CanvasRenderingContext2D;
  dpr: number;
  layout: GridLayout;
  display: (row: number, col: number) => CellDisplay | null;
  merges: readonly CellRange[];
  hiddenRows: ReadonlySet<number>;
  /**
   * The cell open in the editor. It counts as filled, so neighbours' text stops at it, and its own
   * text isn't drawn (the editor shows it).
   */
  editing: CellPosition | null;
  /** Used to highlight the headers of selected rows/columns. */
  selection: Selection;
  theme: GridTheme;
  cellFont: string;
  headerFont: string;
  headerSelectedFont: string;
  cellMeasurer: TextMeasurer;
}

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface TextRun {
  text: string;
  x: number;
  y: number;
  clip: Rect | null;
}

/** Selection state of a row/column header: some of its cells, or all of them, are selected. */
type HeaderState = 'none' | 'partial' | 'full';

export function paintGrid(input: PaintInput): void {
  const { ctx, layout, theme } = input;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = theme.background;
  ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);

  for (const pane of layout.panes()) {
    if (pane.width > 0 && pane.height > 0) paintCells(input, pane);
  }
  paintHeaders(input);
  paintFreezeLines(input);
}

function edges(start: number, end: number, position: (index: number) => number): number[] {
  const result: number[] = [];
  for (let i = start; i <= end; i++) result.push(position(i));
  return result;
}

function paintCells(input: PaintInput, pane: Pane) {
  const { ctx, dpr, layout, theme } = input;
  const px = (cssPx: number) => Math.round(cssPx * dpr);
  const lineWidth = Math.max(1, Math.round(dpr));
  const clipLeft = px(pane.x);
  const clipTop = px(pane.y);
  const clipRight = px(pane.x + pane.width);
  const clipBottom = px(pane.y + pane.height);

  ctx.save();
  ctx.beginPath();
  ctx.rect(clipLeft, clipTop, clipRight - clipLeft, clipBottom - clipTop);
  ctx.clip();

  // Area past the last row/column.
  ctx.fillStyle = theme.outsideBackground;
  const right = px(layout.paneX(layout.columns.count, pane.scrolledX));
  const bottom = px(layout.paneY(layout.rows.count, pane.scrolledY));
  if (right < clipRight) ctx.fillRect(right, clipTop, clipRight - right, clipBottom - clipTop);
  if (bottom < clipBottom)
    ctx.fillRect(clipLeft, bottom, clipRight - clipLeft, clipBottom - bottom);

  if (pane.rowEnd > pane.rowStart && pane.colEnd > pane.colStart) {
    const rowEdges = edges(pane.rowStart, pane.rowEnd, (row) => layout.paneY(row, pane.scrolledY));
    const colEdges = edges(pane.colStart, pane.colEnd, (col) => layout.paneX(col, pane.scrolledX));
    const visible = {
      top: pane.rowStart,
      bottom: pane.rowEnd - 1,
      left: pane.colStart,
      right: pane.colEnd - 1,
    };
    const merges = input.merges.filter(
      (m) =>
        m.top <= visible.bottom &&
        m.bottom >= visible.top &&
        m.left <= visible.right &&
        m.right >= visible.left,
    );
    const mergeAt = (row: number, col: number) =>
      merges.find((m) => row >= m.top && row <= m.bottom && col >= m.left && col <= m.right);

    // Lay out text first: overflowing text hides the gridlines it covers.
    const runs: TextRun[] = [];
    const hiddenBoundaries = new Map<number, Set<number>>();
    for (let r = pane.rowStart; r < pane.rowEnd; r++) {
      const i = r - pane.rowStart;
      const height = rowEdges[i + 1] - rowEdges[i];
      if (height <= 0) continue;
      layoutRow(input, pane, r, rowEdges[i], height, input.merges, { runs, hiddenBoundaries });
    }
    for (const merge of merges) layoutMerge(input, pane, merge, runs);

    const half = lineWidth / 2;
    const gridlines = new Path2D();
    const lineLeft = px(colEdges[0]);
    const lineRight = px(colEdges[colEdges.length - 1]);
    for (let r = pane.rowStart; r < pane.rowEnd; r++) {
      const i = r - pane.rowStart;
      if (rowEdges[i + 1] === rowEdges[i]) continue;
      const y = px(rowEdges[i + 1]) - half;
      // Leave gaps where a merged cell spans this row boundary.
      let x = lineLeft;
      const gaps = merges
        .filter((m) => m.top <= r && m.bottom > r)
        .map((m) => [
          px(layout.paneX(m.left, pane.scrolledX)),
          px(layout.paneX(m.right + 1, pane.scrolledX)),
        ])
        .sort((a, b) => a[0] - b[0]);
      for (const [from, to] of gaps) {
        if (from > x) {
          gridlines.moveTo(x, y);
          gridlines.lineTo(Math.min(from, lineRight), y);
        }
        x = Math.max(x, to);
      }
      if (x < lineRight) {
        gridlines.moveTo(x, y);
        gridlines.lineTo(lineRight, y);
      }
    }
    for (let c = pane.colStart; c < pane.colEnd; c++) {
      const x = px(colEdges[c - pane.colStart + 1]) - half;
      for (let r = pane.rowStart; r < pane.rowEnd; r++) {
        const i = r - pane.rowStart;
        if (rowEdges[i + 1] === rowEdges[i] || hiddenBoundaries.get(r)?.has(c + 1)) continue;
        const merge = mergeAt(r, c);
        if (merge && c < merge.right) continue;
        // Broken at every horizontal line so each semi-transparent junction pixel is painted once.
        gridlines.moveTo(x, px(rowEdges[i]));
        gridlines.lineTo(x, px(rowEdges[i + 1]) - lineWidth);
      }
    }
    ctx.lineWidth = lineWidth;
    ctx.strokeStyle = theme.gridLine;
    ctx.stroke(gridlines);

    paintText(ctx, dpr, runs, input.cellFont, theme.text);
  }
  ctx.restore();
}

/** x for text of `textWidth` in a region, per alignment (centred text doesn't spill). */
function textX(align: Alignment, left: number, width: number, textWidth: number): number {
  if (align === 'right') return left + width - CELL_PADDING.right - GRIDLINE - textWidth;
  if (align === 'center') return left + CELL_PADDING.left + (width - CELL_H_INSET - textWidth) / 2;
  return left + CELL_PADDING.left;
}

/** Baseline for bottom-aligned text; text taller than the region is pushed to the top. */
function baselineIn(top: number, height: number): number {
  return top + Math.max(CELL_PADDING.top, height - LINE_HEIGHT - CELL_PADDING.bottom) + BASELINE;
}

/**
 * Lays out the text of one row. Text that is too wide spills into empty neighbours (left-aligned
 * text to the right, right-aligned to the left) and is clipped at the first non-empty cell.
 * Merged cells are drawn separately (layoutMerge) and, like the cell being edited, block spilling.
 */
function layoutRow(
  input: PaintInput,
  pane: Pane,
  row: number,
  top: number,
  height: number,
  allMerges: readonly CellRange[],
  out: { runs: TextRun[]; hiddenBoundaries: Map<number, Set<number>> },
) {
  const { layout, display, cellMeasurer, editing } = input;
  const { columns } = layout;
  const rowMerges = allMerges.filter((m) => m.top <= row && m.bottom >= row);
  const merged = (column: number) => rowMerges.some((m) => column >= m.left && column <= m.right);
  const isEditing = (column: number) => editing?.row === row && editing.col === column;
  const isEmpty = (column: number) =>
    !merged(column) && !isEditing(column) && display(row, column) === null;
  const inDomain = (column: number) => column >= pane.colDomainStart && column < pane.colDomainEnd;
  // Only the nearest non-empty cell on each side of the view can spill into it.
  const nearestNonEmpty = (from: number, step: 1 | -1) => {
    for (let c = from, n = 0; inDomain(c) && n < MAX_SPILL_COLUMNS; c += step, n++) {
      if (!isEmpty(c)) return c;
    }
    return -1;
  };

  const candidates: number[] = [];
  const before = nearestNonEmpty(pane.colStart - 1, -1);
  if (before !== -1) candidates.push(before);
  for (let c = pane.colStart; c < pane.colEnd; c++) candidates.push(c);
  const after = nearestNonEmpty(pane.colEnd, 1);
  if (after !== -1) candidates.push(after);

  const baseline = baselineIn(top, height);
  const clipVertically = height < LINE_HEIGHT + CELL_PADDING.top + CELL_PADDING.bottom;

  for (const column of candidates) {
    if (merged(column) || isEditing(column)) continue;
    const cell = display(row, column);
    if (!cell) continue;

    const textWidth = cellMeasurer.width(cell.text);
    let start = column;
    let end = column + 1;
    let regionWidth = columns.size(column);
    while (cell.align !== 'center' && textWidth > regionWidth - CELL_H_INSET) {
      const next = cell.align === 'right' ? start - 1 : end;
      if (!inDomain(next) || Math.abs(next - column) > MAX_SPILL_COLUMNS || !isEmpty(next)) break;
      regionWidth += columns.size(next);
      if (cell.align === 'right') start = next;
      else end = next + 1;
    }

    const regionLeft = layout.paneX(start, pane.scrolledX);
    const overflows = textWidth > regionWidth - CELL_H_INSET;
    out.runs.push({
      text: cell.text,
      x: textX(cell.align, regionLeft, regionWidth, textWidth),
      y: baseline,
      clip:
        overflows || clipVertically
          ? { x: regionLeft, y: top, width: regionWidth - GRIDLINE, height: height - GRIDLINE }
          : null,
    });

    if (end - start > 1) {
      let hidden = out.hiddenBoundaries.get(row);
      if (!hidden) {
        hidden = new Set();
        out.hiddenBoundaries.set(row, hidden);
      }
      // Boundary `b` is the left edge of column `b`.
      for (let b = start + 1; b < end; b++) hidden.add(b);
    }
  }
}

/** A merged cell's text: its top-left cell's, aligned within (and clipped to) the whole merge. */
function layoutMerge(input: PaintInput, pane: Pane, merge: CellRange, runs: TextRun[]) {
  if (input.editing?.row === merge.top && input.editing.col === merge.left) return;
  const cell = input.display(merge.top, merge.left);
  if (!cell) return;
  const { layout } = input;
  const left = layout.paneX(merge.left, pane.scrolledX);
  const top = layout.paneY(merge.top, pane.scrolledY);
  const width = layout.paneX(merge.right + 1, pane.scrolledX) - left;
  const height = layout.paneY(merge.bottom + 1, pane.scrolledY) - top;
  const textWidth = input.cellMeasurer.width(cell.text);
  runs.push({
    text: cell.text,
    x: textX(cell.align, left, width, textWidth),
    y: baselineIn(top, height),
    clip: { x: left, y: top, width: width - GRIDLINE, height: height - GRIDLINE },
  });
}

function paintText(
  ctx: CanvasRenderingContext2D,
  dpr: number,
  runs: TextRun[],
  font: string,
  color: string,
) {
  if (runs.length === 0) return;
  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.font = font;
  ctx.fillStyle = color;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  // Unclipped runs share one state; each clipped run needs its own clip.
  for (const run of runs) {
    if (!run.clip) ctx.fillText(run.text, run.x, run.y);
  }
  for (const run of runs) {
    if (!run.clip) continue;
    ctx.save();
    ctx.beginPath();
    ctx.rect(run.clip.x, run.clip.y, run.clip.width, run.clip.height);
    ctx.clip();
    ctx.fillText(run.text, run.x, run.y);
    ctx.restore();
  }
  ctx.restore();
}

/** A run of header labels that scroll together (or stay frozen), and its clip along the axis. */
interface HeaderSegment {
  start: number;
  end: number;
  scrolled: boolean;
  from: number;
  size: number;
}

function paintHeaders(input: PaintInput) {
  const { ctx, dpr, layout, theme } = input;
  const px = (cssPx: number) => Math.round(cssPx * dpr);
  const lineWidth = Math.max(1, Math.round(dpr));
  const half = lineWidth / 2;
  const canvasWidth = ctx.canvas.width;
  const canvasHeight = ctx.canvas.height;
  const left = px(HEADER_WIDTH);
  const top = px(HEADER_HEIGHT);

  ctx.fillStyle = theme.headerBackground;
  ctx.fillRect(0, 0, canvasWidth, top);
  ctx.fillRect(0, top, left, canvasHeight - top);

  const [rowStart, rowEnd] = layout.visibleRows();
  const [colStart, colEnd] = layout.visibleColumns();
  const columnSegments: HeaderSegment[] = [
    {
      start: 0,
      end: layout.frozenColumns,
      scrolled: false,
      from: HEADER_WIDTH,
      size: layout.frozenWidth,
    },
    { start: colStart, end: colEnd, scrolled: true, from: layout.bodyLeft, size: layout.viewWidth },
  ];
  const rowSegments: HeaderSegment[] = [
    {
      start: 0,
      end: layout.frozenRows,
      scrolled: false,
      from: HEADER_HEIGHT,
      size: layout.frozenHeight,
    },
    { start: rowStart, end: rowEnd, scrolled: true, from: layout.bodyTop, size: layout.viewHeight },
  ];
  for (const segment of columnSegments) paintHeaderSegment(input, 'columns', segment);
  for (const segment of rowSegments) paintHeaderSegment(input, 'rows', segment);

  // Borders between the headers and the cells.
  const borders = new Path2D();
  borders.moveTo(0, top - half);
  borders.lineTo(canvasWidth, top - half);
  borders.moveTo(left - half, 0);
  borders.lineTo(left - half, canvasHeight);
  ctx.lineWidth = lineWidth;
  ctx.strokeStyle = theme.headerLine;
  ctx.stroke(borders);
}

function paintHeaderSegment(input: PaintInput, axis: Axis, segment: HeaderSegment) {
  if (segment.end <= segment.start || segment.size <= 0) return;
  const { ctx, dpr, layout, theme, selection, hiddenRows } = input;
  const px = (cssPx: number) => Math.round(cssPx * dpr);
  const lineWidth = Math.max(1, Math.round(dpr));
  const half = lineWidth / 2;
  const columns = axis === 'columns';
  const band = px(columns ? HEADER_HEIGHT : HEADER_WIDTH);
  const otherCount = columns ? layout.rows.count : layout.columns.count;
  const edge = (i: number) =>
    columns ? layout.paneX(i, segment.scrolled) : layout.paneY(i, segment.scrolled);
  const isHidden = (i: number) => !columns && hiddenRows.has(i);
  const clipStart = px(segment.from);
  const clipEnd = px(segment.from + segment.size);

  ctx.save();
  ctx.beginPath();
  if (columns) ctx.rect(clipStart, 0, clipEnd - clipStart, band);
  else ctx.rect(0, clipStart, band, clipEnd - clipStart);
  ctx.clip();

  const states: HeaderState[] = [];
  for (let i = segment.start; i < segment.end; i++) {
    const state = headerState(selection, axis, i, otherCount);
    states.push(state);
    if (state === 'none' || isHidden(i)) continue;
    ctx.fillStyle = state === 'full' ? theme.headerFullBackground : theme.headerSelectedBackground;
    const from = px(edge(i));
    const to = px(edge(i + 1));
    if (columns) ctx.fillRect(from, 0, to - from, band);
    else ctx.fillRect(0, from, band, to - from);
  }

  const separators = new Path2D();
  for (let i = segment.start; i < segment.end; i++) {
    if (isHidden(i)) continue;
    const at = px(edge(i + 1)) - half;
    if (columns) {
      separators.moveTo(at, 0);
      separators.lineTo(at, band);
    } else {
      separators.moveTo(0, at);
      separators.lineTo(band, at);
    }
  }
  ctx.lineWidth = lineWidth;
  ctx.strokeStyle = theme.headerLine;
  ctx.stroke(separators);

  ctx.scale(dpr, dpr);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const markers = new Path2D();
  for (let i = segment.start; i < segment.end; i++) {
    if (isHidden(i)) continue;
    const state = states[i - segment.start];
    ctx.font = state === 'none' ? input.headerFont : input.headerSelectedFont;
    ctx.fillStyle =
      state === 'full'
        ? theme.headerFullText
        : state === 'partial'
          ? theme.headerSelectedText
          : theme.headerText;
    const middle = (edge(i) + edge(i + 1)) / 2;
    if (columns) ctx.fillText(columnLabel(i), middle, HEADER_HEIGHT / 2);
    else ctx.fillText(String(i + 1), HEADER_WIDTH / 2, middle);

    // Triangles pointing at a band of hidden rows (click them to unhide).
    if (!columns && hiddenRows.has(i + 1)) {
      const y = edge(i + 1) - 2;
      markers.moveTo(2, y);
      markers.lineTo(2 + HIDDEN_MARKER * 2, y);
      markers.lineTo(2 + HIDDEN_MARKER, y - HIDDEN_MARKER);
    }
    if (!columns && i > 0 && hiddenRows.has(i - 1)) {
      const y = edge(i) + 2;
      markers.moveTo(2, y);
      markers.lineTo(2 + HIDDEN_MARKER * 2, y);
      markers.lineTo(2 + HIDDEN_MARKER, y + HIDDEN_MARKER);
    }
  }
  ctx.fillStyle = theme.headerText;
  ctx.fill(markers);
  ctx.restore();
}

function headerState(
  selection: Selection,
  axis: Axis,
  index: number,
  otherCount: number,
): HeaderState {
  let state: HeaderState = 'none';
  for (const range of selection.ranges) {
    const [from, to, otherFrom, otherTo] =
      axis === 'columns'
        ? [range.left, range.right, range.top, range.bottom]
        : [range.top, range.bottom, range.left, range.right];
    if (index < from || index > to) continue;
    if (otherFrom === 0 && otherTo === otherCount - 1) return 'full';
    state = 'partial';
  }
  return state;
}

/** Lines between frozen and scrolling rows/columns, across the headers too. */
function paintFreezeLines(input: PaintInput) {
  const { ctx, dpr, layout, theme } = input;
  const width = Math.max(2, Math.round(FREEZE_LINE * dpr));
  ctx.fillStyle = theme.freezeLine;
  if (layout.frozenColumns > 0) {
    ctx.fillRect(Math.round(layout.bodyLeft * dpr) - width, 0, width, ctx.canvas.height);
  }
  if (layout.frozenRows > 0) {
    ctx.fillRect(0, Math.round(layout.bodyTop * dpr) - width, ctx.canvas.width, width);
  }
}
