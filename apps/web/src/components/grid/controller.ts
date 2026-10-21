import { addressRange, parseAddress } from './address.ts';
import type { BorderTarget } from './commands.ts';
import type { ConditionalFormat } from './conditional.ts';
import { findMatches, replaceInCell } from './find.ts';
import type { FindMatch, FindOptions } from './find.ts';
import type { Border, CellFormat, FormatType } from './format.ts';
import type { SheetModel } from './model.ts';
import type { Direction } from './navigation.ts';
import type { CellRange } from './selection.ts';
import type { Step, Workbook } from './workbook.ts';

/** Side panels that can be open next to the grid. */
export type Panel = 'conditional-formatting';

/** What the toolbar and formula bar show for the current selection. */
export interface ToolbarState {
  /** A grid is mounted and can take commands. */
  active: boolean;
  /** Format of the active cell (number format and styles). */
  format: CellFormat | undefined;
  /** The current range is (or contains) merged cells. */
  merged: boolean;
  /** The current range can be merged (more than one cell, not across frozen rows/columns). */
  canMerge: boolean;
  /** The sheet has a filter. */
  filtered: boolean;
  /** The name box: the active cell or current range, e.g. `B2` or `B2:D5`. */
  address: string;
  /** The formula bar: what the active cell holds as typed (its formula, not its value). */
  content: string;
  /** A cell is being edited (in the cell or the formula bar). */
  editing: boolean;
  /** The side panel that is open, if any. */
  panel: Panel | null;
  /** The find box (Ctrl+F) or find-and-replace dialog (Ctrl+H), if open. */
  finder: 'find' | 'replace' | null;
}

/** How editing from the formula bar ends: commit and move, commit and stay, or cancel. */
export type EditEnd = Direction | 'stay' | 'cancel';

/** Commands a mounted grid accepts from the toolbar and formula bar. */
export interface GridCommands {
  toolbarState(): Omit<ToolbarState, 'active' | 'panel' | 'finder'>;
  setFormat(type: FormatType): void;
  changeDecimals(delta: 1 | -1): void;
  /** Sets format properties on the selection; `undefined` values reset them. */
  setStyle(patch: Partial<CellFormat>): void;
  setBorders(target: BorderTarget, border: Border | undefined): void;
  clearFormatting(): void;
  setConditionalFormats(formats: ConditionalFormat[]): void;
  toggleFilter(): void;
  toggleMerge(): void;
  /** Selects a range (growing the sheet if needed) and scrolls it into view. */
  select(range: CellRange): void;
  /** Edits the active cell from the formula bar, showing `text` in the cell too. */
  editFromBar(text: string): void;
  finishEdit(end: EditEnd): void;
  /** Whether focus moving to `element` stays in the grid. */
  contains(element: Element): boolean;
  focus(): void;
}

const INACTIVE: ToolbarState = {
  active: false,
  format: undefined,
  merged: false,
  canMerge: false,
  filtered: false,
  address: '',
  content: '',
  editing: false,
  panel: null,
  finder: null,
};

/**
 * Connects the toolbar and formula bar (in the page layout) to the grid (in the page content):
 * the mounted grid attaches itself and reports changes; they read the state and send commands.
 */
export class GridController {
  readonly #workbook: Workbook;
  #grid: GridCommands | null = null;
  #state: ToolbarState = INACTIVE;
  #panel: Panel | null = null;
  #finder: ToolbarState['finder'] = null;
  /** Focus the next grid to attach (after going to another sheet). */
  #focusOnAttach = false;
  readonly #listeners = new Set<() => void>();

  constructor(workbook: Workbook) {
    this.#workbook = workbook;
  }

  attach(grid: GridCommands) {
    this.#grid = grid;
    this.refresh();
    if (this.#focusOnAttach) {
      this.#focusOnAttach = false;
      grid.focus();
    }
  }

  detach(grid: GridCommands) {
    if (this.#grid !== grid) return;
    this.#grid = null;
    this.refresh();
  }

  /** Re-reads the grid's state; listeners are notified only if it changed. */
  refresh() {
    const shared = { panel: this.#panel, finder: this.#finder };
    const next: ToolbarState = this.#grid
      ? { active: true, ...this.#grid.toolbarState(), ...shared }
      : { ...INACTIVE, ...shared };
    if (JSON.stringify(next) === JSON.stringify(this.#state)) return;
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

  focusGrid() {
    this.#grid?.focus();
  }

  setFormat(type: FormatType) {
    this.#grid?.setFormat(type);
    this.#grid?.focus();
  }

  changeDecimals(delta: 1 | -1) {
    this.#grid?.changeDecimals(delta);
    this.#grid?.focus();
  }

  setStyle(patch: Partial<CellFormat>) {
    this.#grid?.setStyle(patch);
    this.#grid?.focus();
  }

  setBorders(target: BorderTarget, border: Border | undefined) {
    this.#grid?.setBorders(target, border);
    this.#grid?.focus();
  }

  clearFormatting() {
    this.#grid?.clearFormatting();
    this.#grid?.focus();
  }

  toggleMerge() {
    this.#grid?.toggleMerge();
    this.#grid?.focus();
  }

  toggleFilter() {
    this.#grid?.toggleFilter();
    this.#grid?.focus();
  }

  openPanel(panel: Panel) {
    this.#panel = panel;
    this.refresh();
  }

  closePanel() {
    this.#panel = null;
    this.refresh();
    this.#grid?.focus();
  }

  openFinder(mode: 'find' | 'replace') {
    this.#finder = mode;
    this.refresh();
  }

  closeFinder() {
    this.#finder = null;
    this.refresh();
    this.#grid?.focus();
  }

  findMatches(query: string, options: FindOptions): FindMatch[] {
    return findMatches(this.#workbook, query, options);
  }

  /** Selects a found cell, showing its sheet if it's another one. */
  revealMatch(match: FindMatch) {
    const range = { top: match.row, bottom: match.row, left: match.col, right: match.col };
    if (match.sheet === this.#workbook.activeSheet) this.#grid?.select(range);
    else this.showSheet(match.sheet, range, false);
  }

  /** Replaces the query in the given cells as one undoable step; returns how many changed. */
  replace(matches: FindMatch[], query: string, replacement: string, options: FindOptions): number {
    const edits: Step['edits'] = [];
    let count = 0;
    for (const sheet of new Set(matches.map((m) => m.sheet))) {
      const cells = [];
      for (const { row, col } of matches.filter((m) => m.sheet === sheet)) {
        const after = replaceInCell(sheet, row, col, query, replacement, options);
        if (after === undefined) continue;
        cells.push({ row, col, before: sheet.getInput(row, col), after });
      }
      count += cells.length;
      if (cells.length > 0) edits.push({ sheet, edit: { cells } });
    }
    this.#workbook.apply(edits);
    return count;
  }

  /** Replaces the shown sheet's conditional formatting rules. */
  setConditionalFormats(formats: ConditionalFormat[]) {
    this.#grid?.setConditionalFormats(formats);
  }

  /**
   * Goes to an address typed in the name box (e.g. `C10`, `B2:D5`, `B:D`, `Sheet2!A1`), showing
   * its sheet if it's another one. Returns false if the text isn't an address of a sheet.
   */
  goTo(text: string): boolean {
    const address = parseAddress(text);
    const workbook = this.#workbook;
    const sheet = address?.sheet ? workbook.sheetByName(address.sheet) : workbook.activeSheet;
    if (!address || !sheet) return false;
    if (sheet === workbook.activeSheet) {
      this.#grid?.select(addressRange(address, sheet.rowCount, sheet.columnCount));
      this.#grid?.focus();
      return true;
    }
    if (address.kind === 'cells') {
      sheet.ensureSize(address.range.bottom + 1, address.range.right + 1);
    }
    this.showSheet(sheet, addressRange(address, sheet.rowCount, sheet.columnCount));
    return true;
  }

  /**
   * Shows another sheet, with `range` selected and scrolled into view if given; its grid takes
   * focus unless `focus` is false (finding keeps typing in the find box).
   */
  showSheet(sheet: SheetModel, range?: CellRange, focus = true) {
    if (range) {
      const corner = { row: range.top, col: range.left };
      sheet.viewState = {
        scrollLeft: 0,
        scrollTop: 0,
        ...sheet.viewState,
        selection: { ranges: [range], active: corner, anchor: corner },
        reveal: true,
      };
    }
    this.#focusOnAttach = focus;
    this.#workbook.setActiveSheet(sheet.id);
  }

  editFromBar(text: string) {
    this.#grid?.editFromBar(text);
  }

  /** Ends editing from the formula bar, and returns focus to the grid unless it went elsewhere. */
  finishEdit(end: EditEnd, focusGrid = true) {
    this.#grid?.finishEdit(end);
    if (focusGrid) this.#grid?.focus();
  }

  /** Whether focus moving to `element` stays in the grid (so formula-bar editing continues there). */
  gridContains(element: Element | null): boolean {
    return element !== null && (this.#grid?.contains(element) ?? false);
  }
}
