import styles from './Grid.module.css';
import type { GridLayout } from './layout.ts';
import { cellCorner } from './overlays.ts';
import type { CellRange } from './selection.ts';

/** Which handles to show: the fill handle for mouse/pen, corner handles for touch. */
export type HandleMode = 'mouse' | 'touch' | 'none';

/**
 * Draggable handles above the scroll layer (so they get pointer events, and with
 * `touch-action: none` a touch drag on them doesn't scroll): the fill handle at the selection's
 * bottom-right, and on touch screens round handles on its top-left and bottom-right corners.
 */
export class GridControls {
  readonly fillHandle: HTMLDivElement;
  readonly startHandle: HTMLDivElement;
  readonly endHandle: HTMLDivElement;

  constructor(root: HTMLElement) {
    this.fillHandle = this.#create(root, styles.fillHandle, 'Fill handle');
    this.startHandle = this.#create(root, styles.touchHandle, 'Selection start handle');
    this.endHandle = this.#create(root, styles.touchHandle, 'Selection end handle');
  }

  #create(root: HTMLElement, className: string, label: string): HTMLDivElement {
    const handle = document.createElement('div');
    handle.className = className;
    handle.setAttribute('aria-label', label);
    handle.hidden = true;
    root.append(handle);
    return handle;
  }

  update(layout: GridLayout, range: CellRange, mode: HandleMode) {
    const end = cellCorner(layout, range.bottom, range.right, 'bottom-right');
    const start = cellCorner(layout, range.top, range.left, 'top-left');
    place(this.fillHandle, mode === 'mouse' ? end : null);
    place(this.startHandle, mode === 'touch' ? start : null);
    place(this.endHandle, mode === 'touch' ? end : null);
  }

  destroy() {
    this.fillHandle.remove();
    this.startHandle.remove();
    this.endHandle.remove();
  }
}

/** Centres a handle on a point (the gridline just before it), or hides it. */
function place(handle: HTMLElement, point: { x: number; y: number } | null) {
  handle.hidden = !point;
  if (!point) return;
  handle.style.left = `${point.x - 1}px`;
  handle.style.top = `${point.y - 1}px`;
}
