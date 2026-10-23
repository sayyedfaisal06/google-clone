import { HEADER_HEIGHT, HEADER_WIDTH } from './constants.ts';
import type { AxisSizes } from './sizes.ts';

export type HitArea = 'corner' | 'column-header' | 'row-header' | 'cell' | 'outside';

/** What is under a point. `row`/`col` are -1 where they don't apply (e.g. `col` on a row header). */
export interface Hit {
  area: HitArea;
  row: number;
  col: number;
}

/** One of the four quadrants of cells: frozen or scrolling rows × frozen or scrolling columns. */
export interface Pane {
  scrolledX: boolean;
  scrolledY: boolean;
  /** Visible rows and columns, `[start, end)`. */
  rowStart: number;
  rowEnd: number;
  colStart: number;
  colEnd: number;
  /** Columns this pane can show at all; overflowing text never spills across a pane boundary. */
  colDomainStart: number;
  colDomainEnd: number;
  /** Clip rectangle in CSS px. Zero-sized when there are no frozen rows/columns. */
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Geometry for one frame: where rows and columns are on screen given the viewport size, scroll
 * position and frozen rows/columns. All coordinates are CSS px relative to the grid's top-left.
 */
export class GridLayout {
  readonly rows: AxisSizes;
  readonly columns: AxisSizes;
  readonly width: number;
  readonly height: number;
  /** Content offset of the scrolling part, excluding frozen rows/columns. */
  readonly scrollLeft: number;
  readonly scrollTop: number;
  readonly frozenRows: number;
  readonly frozenColumns: number;
  readonly frozenWidth: number;
  readonly frozenHeight: number;
  /** Top-left of the scrolling cell area. */
  readonly bodyLeft: number;
  readonly bodyTop: number;

  constructor(
    rows: AxisSizes,
    columns: AxisSizes,
    frozenRows: number,
    frozenColumns: number,
    width: number,
    height: number,
    scrollLeft: number,
    scrollTop: number,
  ) {
    this.rows = rows;
    this.columns = columns;
    this.width = width;
    this.height = height;
    this.scrollLeft = scrollLeft;
    this.scrollTop = scrollTop;
    this.frozenRows = Math.min(frozenRows, rows.count);
    this.frozenColumns = Math.min(frozenColumns, columns.count);
    this.frozenWidth = columns.offset(this.frozenColumns);
    this.frozenHeight = rows.offset(this.frozenRows);
    this.bodyLeft = HEADER_WIDTH + this.frozenWidth;
    this.bodyTop = HEADER_HEIGHT + this.frozenHeight;
  }

  /** Size of the scrolling cell area. */
  get viewWidth(): number {
    return Math.max(0, this.width - this.bodyLeft);
  }

  get viewHeight(): number {
    return Math.max(0, this.height - this.bodyTop);
  }

  /** Left edge of `col` as laid out in a scrolling (or frozen) pane. */
  paneX(col: number, scrolled: boolean): number {
    return HEADER_WIDTH + this.columns.offset(col) - (scrolled ? this.scrollLeft : 0);
  }

  paneY(row: number, scrolled: boolean): number {
    return HEADER_HEIGHT + this.rows.offset(row) - (scrolled ? this.scrollTop : 0);
  }

  /** Left edge of `col` in the pane that shows it. */
  colX(col: number): number {
    return this.paneX(col, col >= this.frozenColumns);
  }

  rowY(row: number): number {
    return this.paneY(row, row >= this.frozenRows);
  }

  /** Visible scrolling rows, `[start, end)`. No overscan. */
  visibleRows(): [number, number] {
    return visible(this.rows, this.frozenRows, this.frozenHeight + this.scrollTop, this.viewHeight);
  }

  visibleColumns(): [number, number] {
    return visible(
      this.columns,
      this.frozenColumns,
      this.frozenWidth + this.scrollLeft,
      this.viewWidth,
    );
  }

  /** Column under `x`, clamped to the sheet. */
  columnAt(x: number): number {
    return indexAt(
      this.columns,
      this.frozenColumns,
      this.frozenWidth,
      this.scrollLeft,
      x - HEADER_WIDTH,
    );
  }

  rowAt(y: number): number {
    return indexAt(
      this.rows,
      this.frozenRows,
      this.frozenHeight,
      this.scrollTop,
      y - HEADER_HEIGHT,
    );
  }

  hitTest(x: number, y: number): Hit {
    const inColumnHeader = y < HEADER_HEIGHT;
    const inRowHeader = x < HEADER_WIDTH;
    if (inColumnHeader && inRowHeader) return { area: 'corner', row: -1, col: -1 };
    const pastLastColumn = !inRowHeader && x >= this.colX(this.columns.count);
    const pastLastRow = !inColumnHeader && y >= this.rowY(this.rows.count);
    if (pastLastColumn || pastLastRow) return { area: 'outside', row: -1, col: -1 };
    return {
      area: inColumnHeader ? 'column-header' : inRowHeader ? 'row-header' : 'cell',
      row: inColumnHeader ? -1 : this.rowAt(y),
      col: inRowHeader ? -1 : this.columnAt(x),
    };
  }

  /** The four panes, frozen ones first. */
  panes(): Pane[] {
    const [rowStart, rowEnd] = this.visibleRows();
    const [colStart, colEnd] = this.visibleColumns();
    const ys = [
      {
        scrolled: false,
        start: 0,
        end: this.frozenRows,
        from: HEADER_HEIGHT,
        size: Math.min(this.frozenHeight, Math.max(0, this.height - HEADER_HEIGHT)),
      },
      { scrolled: true, start: rowStart, end: rowEnd, from: this.bodyTop, size: this.viewHeight },
    ];
    const xs = [
      {
        scrolled: false,
        start: 0,
        end: this.frozenColumns,
        domainStart: 0,
        domainEnd: this.frozenColumns,
        from: HEADER_WIDTH,
        size: Math.min(this.frozenWidth, Math.max(0, this.width - HEADER_WIDTH)),
      },
      {
        scrolled: true,
        start: colStart,
        end: colEnd,
        domainStart: this.frozenColumns,
        domainEnd: this.columns.count,
        from: this.bodyLeft,
        size: this.viewWidth,
      },
    ];
    return ys.flatMap((y) =>
      xs.map((x) => ({
        scrolledX: x.scrolled,
        scrolledY: y.scrolled,
        rowStart: y.start,
        rowEnd: y.end,
        colStart: x.start,
        colEnd: x.end,
        colDomainStart: x.domainStart,
        colDomainEnd: x.domainEnd,
        x: x.from,
        y: y.from,
        width: x.size,
        height: y.size,
      })),
    );
  }
}

function visible(
  sizes: AxisSizes,
  frozen: number,
  start: number,
  extent: number,
): [number, number] {
  if (sizes.count <= frozen || extent <= 0) return [frozen, frozen];
  return [
    Math.max(frozen, sizes.indexAt(start)),
    Math.min(sizes.count, sizes.indexAt(start + extent) + 1),
  ];
}

/** Index at `offset` px into the cell area, where the first `frozen` items don't scroll. */
function indexAt(
  sizes: AxisSizes,
  frozen: number,
  frozenSize: number,
  scroll: number,
  offset: number,
): number {
  if (frozen > 0 && offset < frozenSize) {
    return Math.min(sizes.indexAt(Math.max(0, offset)), frozen - 1);
  }
  return Math.min(sizes.count - 1, Math.max(frozen, sizes.indexAt(offset + scroll)));
}
