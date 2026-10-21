import styles from './Grid.module.css';
import type { GridLayout, Pane } from './layout.ts';
import type { Axis } from './model.ts';
import { isSingleCell } from './selection.ts';
import type { CellRange, Selection } from './selection.ts';

/** Boxes may extend this far past a pane's edge, so borders on clipped sides stay hidden. */
const MARGIN = 4;
/**
 * Panes clip this much further left and up, so the left/top border of the first visible column/row
 * (drawn on the gridline before it: the header border or freeze line) isn't cut off.
 */
const BLEED = 1;

export interface OverlayState {
  selection: Selection;
  /** The active cell, or the merged cell it belongs to. */
  activeRange: CellRange;
  /** Shown with a dashed border after copy/cut (until Escape). */
  copyRange: CellRange | null;
  /** Where a fill-handle drag would fill. */
  fillRange: CellRange | null;
  /** Where dragged cells would land. */
  moveRange: CellRange | null;
  /** Ranges referenced by the formula being edited, outlined in their colours. */
  references: readonly OverlayReference[];
}

export interface OverlayReference {
  range: CellRange;
  /** Index into the `--grid-ref-N` colours. */
  color: number;
  /** Just put in by clicking a cell: dashed, as in Sheets. */
  pointing: boolean;
}

/**
 * Selection, copy border, fill preview and resize preview, drawn as DOM boxes above the canvas so
 * changing the selection never repaints cells (as in Sheets). There is one clipping box per pane,
 * so ranges are split across frozen rows/columns.
 */
export class SelectionOverlays {
  readonly #panes: HTMLDivElement[];
  readonly #resizeLine: HTMLDivElement;

  constructor(root: HTMLElement) {
    this.#panes = Array.from({ length: 4 }, () => {
      const pane = document.createElement('div');
      pane.className = styles.pane;
      root.append(pane);
      return pane;
    });
    this.#resizeLine = document.createElement('div');
    this.#resizeLine.className = styles.resizeLine;
    this.#resizeLine.hidden = true;
    root.append(this.#resizeLine);
  }

  update(layout: GridLayout, state: OverlayState) {
    const { selection, activeRange, copyRange, fillRange, moveRange, references } = state;
    layout.panes().forEach((pane, i) => {
      const element = this.#panes[i];
      element.hidden = pane.width <= 0 || pane.height <= 0;
      if (element.hidden) return;
      Object.assign(element.style, {
        left: `${pane.x - BLEED}px`,
        top: `${pane.y - BLEED}px`,
        width: `${pane.width + BLEED}px`,
        height: `${pane.height + BLEED}px`,
      });

      const boxes: [className: string, range: CellRange, color?: number][] = [];
      for (const { range, color, pointing } of references) {
        boxes.push([
          pointing ? `${styles.reference} ${styles.pointing}` : styles.reference,
          range,
          color,
        ]);
      }
      // A single cell shows only the active-cell border; anything more also gets a tint.
      if (selection.ranges.length > 1 || !isSingleCell(selection.ranges[0])) {
        for (const range of selection.ranges) {
          if (selection.ranges.length > 1 || range !== activeRange)
            boxes.push([styles.range, range]);
        }
      }
      if (copyRange) boxes.push([styles.copy, copyRange]);
      if (fillRange) boxes.push([styles.fill, fillRange]);
      if (moveRange) boxes.push([styles.move, moveRange]);
      boxes.push([styles.active, activeRange]);

      let count = 0;
      for (const [className, range, color] of boxes) {
        const rect = boxRect(layout, pane, range);
        if (!rect) continue;
        const box = (element.children[count] ??
          element.appendChild(document.createElement('div'))) as HTMLDivElement;
        box.className = className;
        if (color === undefined) box.style.removeProperty('--ref');
        else box.style.setProperty('--ref', `var(--grid-ref-${color})`);
        Object.assign(box.style, {
          left: `${rect.x + BLEED}px`,
          top: `${rect.y + BLEED}px`,
          width: `${rect.width}px`,
          height: `${rect.height}px`,
        });
        count++;
      }
      while (element.children.length > count) element.lastElementChild?.remove();
    });
  }

  /** Shows the line marking where a row/column boundary will be dropped. */
  showResizeLine(axis: Axis, position: number, layout: GridLayout) {
    const line = this.#resizeLine;
    const vertical = axis === 'columns';
    Object.assign(line.style, {
      left: vertical ? `${position - 1}px` : '0px',
      top: vertical ? '0px' : `${position - 1}px`,
      width: vertical ? '2px' : `${layout.width}px`,
      height: vertical ? `${layout.height}px` : '2px',
    });
    line.hidden = false;
  }

  hideResizeLine() {
    this.#resizeLine.hidden = true;
  }

  destroy() {
    for (const pane of this.#panes) pane.remove();
    this.#resizeLine.remove();
  }
}

/**
 * A range's box in pane coordinates, covering the gridlines around it (they sit in the last pixel
 * before each boundary), or `null` if it is outside the pane.
 */
function boxRect(layout: GridLayout, pane: Pane, range: CellRange) {
  let x1 = layout.paneX(range.left, pane.scrolledX) - pane.x - 1;
  let x2 = layout.paneX(range.right + 1, pane.scrolledX) - pane.x;
  let y1 = layout.paneY(range.top, pane.scrolledY) - pane.y - 1;
  let y2 = layout.paneY(range.bottom + 1, pane.scrolledY) - pane.y;
  if (x2 < -MARGIN || x1 > pane.width + MARGIN || y2 < -MARGIN || y1 > pane.height + MARGIN) {
    return null;
  }
  // Clamp so huge ranges (whole columns of a long sheet) don't create huge elements.
  x1 = Math.max(x1, -MARGIN);
  y1 = Math.max(y1, -MARGIN);
  x2 = Math.min(x2, pane.width + MARGIN);
  y2 = Math.min(y2, pane.height + MARGIN);
  return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
}

/** Where a cell's top-left or bottom-right corner is on screen, if it's inside the cell's pane. */
export function cellCorner(
  layout: GridLayout,
  row: number,
  col: number,
  corner: 'top-left' | 'bottom-right',
): { x: number; y: number } | null {
  const scrolledX = col >= layout.frozenColumns;
  const scrolledY = row >= layout.frozenRows;
  const x = layout.paneX(corner === 'top-left' ? col : col + 1, scrolledX);
  const y = layout.paneY(corner === 'top-left' ? row : row + 1, scrolledY);
  const pane = layout.panes().find((p) => p.scrolledX === scrolledX && p.scrolledY === scrolledY);
  if (!pane || pane.width <= 0 || pane.height <= 0) return null;
  const inside =
    x >= pane.x - 1 &&
    x <= pane.x + pane.width + 1 &&
    y >= pane.y - 1 &&
    y <= pane.y + pane.height + 1;
  return inside ? { x, y } : null;
}
