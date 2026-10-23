/** A snapshot of the visible part of the sheet for screen readers. */
export interface MirrorSnapshot {
  label: string;
  rowCount: number;
  columnCount: number;
  rows: number[];
  columns: number[];
  columnLabel: (col: number) => string;
  text: (row: number, col: number) => string;
  selected: (row: number, col: number) => boolean;
}

const UPDATE_DELAY = 100;
const ANNOUNCE_DELAY = 150;

/**
 * Exposes the canvas to assistive technology: a visually hidden ARIA grid of the visible cells
 * (with aria-rowcount/colcount and row/column indexes, so screen readers know where they are in
 * the whole sheet), and a polite live region that announces the active cell as it changes.
 * Both update shortly after changes settle, not on every frame.
 */
export class GridMirror {
  readonly #grid: HTMLElement;
  readonly #announcer: HTMLElement;
  #updateTimer = 0;
  #announceTimer = 0;

  constructor(grid: HTMLElement, announcer: HTMLElement) {
    this.#grid = grid;
    this.#announcer = announcer;
    grid.setAttribute('role', 'grid');
    grid.setAttribute('aria-multiselectable', 'true');
    grid.setAttribute('aria-readonly', 'false');
    announcer.setAttribute('aria-live', 'polite');
    announcer.setAttribute('aria-atomic', 'true');
  }

  scheduleUpdate(snapshot: () => MirrorSnapshot) {
    clearTimeout(this.#updateTimer);
    this.#updateTimer = window.setTimeout(() => this.#build(snapshot()), UPDATE_DELAY);
  }

  announce(text: string) {
    clearTimeout(this.#announceTimer);
    this.#announceTimer = window.setTimeout(() => {
      this.#announcer.textContent = text;
    }, ANNOUNCE_DELAY);
  }

  destroy() {
    clearTimeout(this.#updateTimer);
    clearTimeout(this.#announceTimer);
  }

  #build(snapshot: MirrorSnapshot) {
    const grid = this.#grid;
    grid.setAttribute('aria-label', snapshot.label);
    grid.setAttribute('aria-rowcount', String(snapshot.rowCount + 1));
    grid.setAttribute('aria-colcount', String(snapshot.columnCount + 1));

    const row = (index: number, cells: HTMLElement[]) => {
      const element = document.createElement('div');
      element.setAttribute('role', 'row');
      element.setAttribute('aria-rowindex', String(index));
      element.append(...cells);
      return element;
    };
    const cell = (role: string, colIndex: number, text: string, selected?: boolean) => {
      const element = document.createElement('div');
      element.setAttribute('role', role);
      element.setAttribute('aria-colindex', String(colIndex));
      if (selected !== undefined) element.setAttribute('aria-selected', String(selected));
      element.textContent = text;
      return element;
    };

    const header = row(
      1,
      snapshot.columns.map((col) => cell('columnheader', col + 2, snapshot.columnLabel(col))),
    );
    const body = snapshot.rows.map((r) =>
      row(r + 2, [
        cell('rowheader', 1, String(r + 1)),
        ...snapshot.columns.map((col) =>
          cell('gridcell', col + 2, snapshot.text(r, col), snapshot.selected(r, col)),
        ),
      ]),
    );
    grid.replaceChildren(header, ...body);
  }
}
