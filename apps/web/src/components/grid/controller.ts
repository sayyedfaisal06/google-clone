import type { CellFormat, FormatType } from './format.ts';

/** What the toolbar shows for the current selection. */
export interface ToolbarState {
  /** A grid is mounted and can take commands. */
  active: boolean;
  /** Format of the active cell. */
  format: CellFormat | undefined;
  /** The current range is (or contains) merged cells. */
  merged: boolean;
  /** The current range can be merged (more than one cell, not across frozen rows/columns). */
  canMerge: boolean;
}

/** Commands a mounted grid accepts from the toolbar. */
export interface GridCommands {
  toolbarState(): Omit<ToolbarState, 'active'>;
  setFormat(type: FormatType): void;
  changeDecimals(delta: 1 | -1): void;
  toggleMerge(): void;
  focus(): void;
}

const INACTIVE: ToolbarState = { active: false, format: undefined, merged: false, canMerge: false };

/**
 * Connects the toolbar (in the page layout) to the grid (in the page content): the mounted grid
 * attaches itself and reports changes; the toolbar reads the state and sends commands.
 */
export class GridController {
  #grid: GridCommands | null = null;
  #state: ToolbarState = INACTIVE;
  readonly #listeners = new Set<() => void>();

  attach(grid: GridCommands) {
    this.#grid = grid;
    this.refresh();
  }

  detach(grid: GridCommands) {
    if (this.#grid !== grid) return;
    this.#grid = null;
    this.refresh();
  }

  /** Re-reads the grid's state; listeners are notified only if it changed. */
  refresh() {
    const next: ToolbarState = this.#grid
      ? { active: true, ...this.#grid.toolbarState() }
      : INACTIVE;
    const current = this.#state;
    if (
      next.active === current.active &&
      next.merged === current.merged &&
      next.canMerge === current.canMerge &&
      next.format?.type === current.format?.type &&
      next.format?.decimals === current.format?.decimals
    ) {
      return;
    }
    this.#state = next;
    for (const listener of this.#listeners) listener();
  }

  getState = (): ToolbarState => this.#state;

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  setFormat(type: FormatType) {
    this.#grid?.setFormat(type);
    this.#grid?.focus();
  }

  changeDecimals(delta: 1 | -1) {
    this.#grid?.changeDecimals(delta);
    this.#grid?.focus();
  }

  toggleMerge() {
    this.#grid?.toggleMerge();
    this.#grid?.focus();
  }
}
