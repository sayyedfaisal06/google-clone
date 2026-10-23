import { addressRange, parseAddress } from './address.ts';
import { inputEdit } from './commands.ts';
import type { SheetChart } from './chart-data.ts';
import type { BorderTarget } from './commands.ts';
import type { ConditionalFormat } from './conditional.ts';
import { findMatches, replaceInCell } from './find.ts';
import type { FindMatch, FindOptions } from './find.ts';
import { printSheet } from './print.ts';
import type { Border, CellFormat, FormatType } from './format.ts';
import type { Axis, SheetModel } from './model.ts';
import type { Direction } from './navigation.ts';
import type { CellPosition, CellRange } from './selection.ts';
import type { Validation } from './validation.ts';
import type { Step, Workbook } from './workbook.ts';

/**
 * A formula being typed for a cell on one sheet while another is shown, to point at cells there
 * (clicking another sheet's tab mid-formula, as in Sheets). The formula bar edits it.
 */
export interface FormulaSession {
  sheet: SheetModel;
  cell: CellPosition;
  text: string;
  caret: number;
  /** The reference last put in by pointing, which the next click replaces. */
  pointed: { start: number; end: number } | null;
}

/** Where someone has selected on a sheet (by gid): the active cell (or its merge) and the range. */
export interface SheetSelection {
  sheet: number;
  active: CellRange;
  range: CellRange;
}

/** Someone else's selection, shown on the grid in their colour (see SyncClient). */
export interface CollaboratorSelection extends SheetSelection {
  name: string;
  color: string;
}

/** Where smart chips find people and files, and how a file chip opens its spreadsheet. */
export interface ChipSources {
  /** People to mention: you, and others with the spreadsheet open or who commented. */
  people(): { id: string; name: string }[];
  /** The other spreadsheets. */
  files(): Promise<{ id: string; title: string }[]>;
  /** Opens a file chip's spreadsheet (in a new tab, as Sheets does). */
  openFile(id: string): void;
}

/** A web page's title and icon (as a `data:` URL), for a link's card; null where it has none. */
export interface PagePreview {
  title: string | null;
  icon: string | null;
}

/** The sections of the smart chips (@) menu, as Sheets names them. */
export type SmartChipSection = 'People' | 'Files' | 'Dates' | 'Dropdowns' | 'Ratings';

/** Side panels that can be open next to the grid. */
export type Panel =
  | 'conditional-formatting'
  | 'named-ranges'
  | 'data-validation'
  | 'chart'
  | 'comments'
  | 'version-history';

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
  /**
   * Sheets' quick sum of the selection, for the bottom bar: Sum, Avg, Min, Max (with numbers),
   * Count (of values, with more than one) and Count Numbers. Empty when there's nothing to sum.
   */
  quickSum: { label: string; value: string }[];
  /** The sheet has a filter. */
  filtered: boolean;
  /** The name box: the active cell or current range, e.g. `B2` or `B2:D5`. */
  address: string;
  /** The formula bar: what the active cell holds as typed (its formula, not its value). */
  content: string;
  /** A cell is being edited (in the cell or the formula bar). */
  editing: boolean;
  /** Paint format is on: the next range selected gets the formats it picked up. */
  painting: boolean;
  /** The side panel that is open, if any. */
  panel: Panel | null;
  /**
   * The data validation rule (by id) the rules panel should open, and a count that goes up with
   * each request (so asking again reopens it).
   */
  editValidation: { id: number; request: number } | null;
  /** The find box (Ctrl+F) or find-and-replace dialog (Ctrl+H), if open. */
  finder: 'find' | 'replace' | null;
  /** What the find box was opened to look for (from the menu search's "Find in document"). */
  finderQuery: string;
  /** A formula being typed for a cell on another sheet (see FormulaSession). */
  session: { text: string; caret: number } | null;
  /** View zoom, 1 = 100%. */
  zoom: number;
  /** The title and menus are hidden, leaving the toolbar (Sheets' "Hide the menus"). */
  menusHidden: boolean;
}

/** How editing from the formula bar ends: commit and move, commit and stay, or cancel. */
export type EditEnd = Direction | 'stay' | 'cancel';

/** Commands a mounted grid accepts from the toolbar and formula bar. */
export interface GridCommands {
  toolbarState(): Omit<
    ToolbarState,
    | 'active'
    | 'panel'
    | 'editValidation'
    | 'finder'
    | 'finderQuery'
    | 'session'
    | 'zoom'
    | 'menusHidden'
  >;
  setFormat(type: FormatType): void;
  changeDecimals(delta: 1 | -1): void;
  /** Sets format properties on the selection; `undefined` values reset them. */
  setStyle(patch: Partial<CellFormat>): void;
  setBorders(target: BorderTarget, border: Border | undefined): void;
  clearFormatting(): void;
  setConditionalFormats(formats: ConditionalFormat[]): void;
  toggleFilter(): void;
  undo(): void;
  redo(): void;
  editNote(): void;
  deleteNote(): void;
  insertComment(): void;
  /**
   * Insert > Link (Ctrl+K): the link box under the active cell, to link it to a web page or a place
   * in the spreadsheet.
   */
  insertLink(): void;
  /** Insert > Smart chips: starts a smart chip in the active cell (the @ menu, at a section). */
  startSmartChip(section: SmartChipSection | null): void;
  paintFormat(): void;
  insertFunction(name: string): void;
  /** Freezes the first `rows` rows and `columns` columns. */
  setFrozen(rows: number, columns: number): void;
  insertCheckbox(): void;
  /** Adds a dropdown to the selection (with these options, or two to fill in); returns its id. */
  insertDropdown(options?: [string, string][]): number;
  setValidations(validations: Validation[]): void;
  insertChart(): void;
  setChart(chart: SheetChart): void;
  removeChart(id: number): void;
  /** Shows a short message in the grid. */
  showMessage(message: string): void;
  insertLines(axis: Axis, after: boolean): void;
  /** Deletes the selected rows or columns. */
  deleteLines(axis: Axis): void;
  /** Sorts by the active cell's column: the selected range, or the whole sheet. */
  sortBy(ascending: boolean, wholeSheet: boolean): void;
  toggleMerge(): void;
  /** Selects a range (growing the sheet if needed) and scrolls it into view. */
  select(range: CellRange): void;
  /** The selection's current range. */
  selectionRange(): CellRange;
  /** The active cell, or the merged cell it's in. */
  activeRange(): CellRange;
  /** Edits the active cell from the formula bar, showing `text` in the cell too. */
  editFromBar(text: string): void;
  finishEdit(end: EditEnd): void;
  /** Whether focus moving to `element` stays in the grid. */
  contains(element: Element): boolean;
  focus(): void;
  /** Keeps the selection and scroll position in the sheet's model (as when it's hidden). */
  keepView(): void;
}

const INACTIVE: ToolbarState = {
  active: false,
  format: undefined,
  merged: false,
  canMerge: false,
  quickSum: [],
  filtered: false,
  address: '',
  content: '',
  editing: false,
  painting: false,
  panel: null,
  editValidation: null,
  finder: null,
  finderQuery: '',
  session: null,
  zoom: 1,
  menusHidden: false,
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
  #finderQuery = '';
  #editValidation: ToolbarState['editValidation'] = null;
  #session: FormulaSession | null = null;
  #zoom = 1;
  #menusHidden = false;
  /** The chart the chart editor panel edits. */
  #chartId: number | null = null;
  /** Focus the next grid to attach (after going to another sheet). */
  #focusOnAttach = false;
  #collaborators: readonly CollaboratorSelection[] = [];
  #chipSources: ChipSources | null = null;
  #pagePreviews: ((url: string) => Promise<PagePreview | null>) | null = null;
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
    const session = this.#session && { text: this.#session.text, caret: this.#session.caret };
    const shared = {
      panel: this.#panel,
      editValidation: this.#editValidation,
      finder: this.#finder,
      finderQuery: this.#finderQuery,
      session,
      zoom: this.#zoom,
      menusHidden: this.#menusHidden,
    };
    const next: ToolbarState = this.#grid
      ? { active: true, ...this.#grid.toolbarState(), ...shared }
      : { ...INACTIVE, ...shared };
    if (JSON.stringify(next) === JSON.stringify(this.#state)) return;
    this.#state = next;
    for (const listener of this.#listeners) listener();
  }

  getState = (): ToolbarState => this.#state;

  /** Where this session has selected, for others to see (null when no grid is showing). */
  selection(): SheetSelection | null {
    const grid = this.#grid;
    if (!grid) return null;
    const sheet = this.#workbook.activeSheet.gid;
    return { sheet, active: grid.activeRange(), range: grid.selectionRange() };
  }

  /** Others' selections, drawn by the grid showing their sheet. */
  get collaborators(): readonly CollaboratorSelection[] {
    return this.#collaborators;
  }

  setCollaborators(collaborators: readonly CollaboratorSelection[]) {
    this.#collaborators = collaborators;
    for (const listener of this.#listeners) listener();
  }

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  focusGrid() {
    this.#grid?.focus();
  }

  /** Keeps the shown sheet's selection and scroll position in its model. */
  keepView() {
    this.#grid?.keepView();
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

  undo() {
    this.#grid?.undo();
    this.#grid?.focus();
  }

  /** Insert > Note: opens the active cell's note to write in. */
  editNote() {
    this.#grid?.editNote();
  }

  deleteNote() {
    this.#grid?.deleteNote();
    this.#grid?.focus();
  }

  /** Insert > Comment: opens the active cell's comments to write one. */
  insertComment() {
    this.#grid?.insertComment();
  }

  insertLink() {
    this.#grid?.insertLink();
  }

  /** Where smart chips find people and files (set by the page). */
  get chipSources(): ChipSources | null {
    return this.#chipSources;
  }

  setChipSources(sources: ChipSources | null) {
    this.#chipSources = sources;
  }

  /** Where links' cards get web pages' titles and icons (set by the page). */
  get pagePreviews(): ((url: string) => Promise<PagePreview | null>) | null {
    return this.#pagePreviews;
  }

  setPagePreviews(previews: ((url: string) => Promise<PagePreview | null>) | null) {
    this.#pagePreviews = previews;
  }

  /** Insert > Smart chips: the @ menu in the active cell, at a section (or all of them). */
  startSmartChip(section: SmartChipSection | null = null) {
    this.#grid?.startSmartChip(section);
  }

  paintFormat() {
    this.#grid?.paintFormat();
    this.#grid?.focus();
  }

  /** Insert > Function: starts a formula with the function in the active cell. */
  insertFunction(name: string) {
    this.#grid?.insertFunction(name);
  }

  /**
   * View > Freeze: the first `count` rows or columns, or (`'selection'`) up to the active cell's.
   * The other axis stays as it is.
   */
  freeze(axis: Axis, count: number | 'selection') {
    const grid = this.#grid;
    if (!grid) return;
    const sheet = this.#workbook.activeSheet;
    const active = grid.activeRange();
    const lines =
      count !== 'selection' ? count : axis === 'rows' ? active.bottom + 1 : active.right + 1;
    if (axis === 'rows') grid.setFrozen(lines, sheet.frozenColumns);
    else grid.setFrozen(sheet.frozenRows, lines);
    grid.focus();
  }

  insertCheckbox() {
    this.#grid?.insertCheckbox();
    this.#grid?.focus();
  }

  /** Insert > Dropdown: adds one to the selection and opens the rules to edit its options. */
  /**
   * Insert > Dropdown: adds one to the selection and opens it in the rules panel to fill in its
   * options, as Sheets does; a preset (Project status, Priority, …) comes with its options.
   */
  insertDropdown(options?: [string, string][]) {
    const id = this.#grid?.insertDropdown(options);
    if (id !== undefined && !options) this.editValidation(id);
    else this.#grid?.focus();
  }

  /** Opens a data validation rule in the rules panel (the dropdown list's pencil). */
  editValidation(id: number) {
    this.#editValidation = { id, request: (this.#editValidation?.request ?? 0) + 1 };
    this.openPanel('data-validation');
  }

  setValidations(validations: Validation[]) {
    this.#grid?.setValidations(validations);
  }

  insertChart() {
    this.#grid?.insertChart();
  }

  /** File > Print: the shown sheet. */
  print() {
    printSheet(this.#workbook.activeSheet);
  }

  showMessage(message: string) {
    this.#grid?.showMessage(message);
  }

  get chartId(): number | null {
    return this.#chartId;
  }

  openChartEditor(id: number) {
    this.#chartId = id;
    this.openPanel('chart');
  }

  setChart(chart: SheetChart) {
    this.#grid?.setChart(chart);
  }

  removeChart(id: number) {
    this.#grid?.removeChart(id);
    this.closePanel();
  }

  redo() {
    this.#grid?.redo();
    this.#grid?.focus();
  }

  insertLines(axis: Axis, after: boolean) {
    this.#grid?.insertLines(axis, after);
    this.#grid?.focus();
  }

  sortBy(ascending: boolean, wholeSheet: boolean) {
    this.#grid?.sortBy(ascending, wholeSheet);
    this.#grid?.focus();
  }

  openPanel(panel: Panel) {
    this.#panel = panel;
    this.refresh();
  }

  closePanel() {
    this.#panel = null;
    this.#editValidation = null;
    this.refresh();
    this.#grid?.focus();
  }

  /** View zoom (1 = 100%), as View > Zoom in Sheets. */
  get zoom(): number {
    return this.#zoom;
  }

  setZoom(zoom: number) {
    this.#zoom = Math.min(4, Math.max(0.25, zoom));
    this.refresh();
    this.#grid?.focus();
  }

  /** Hides or shows the title and menus (Ctrl+Shift+F, or the toolbar's arrow). */
  toggleMenus() {
    this.#menusHidden = !this.#menusHidden;
    this.refresh();
  }

  deleteLines(axis: Axis) {
    this.#grid?.deleteLines(axis);
    this.#grid?.focus();
  }

  get session(): FormulaSession | null {
    return this.#session;
  }

  /** Keeps typing a formula while other sheets are shown. */
  startSession(session: FormulaSession) {
    this.#session = session;
    this.refresh();
  }

  updateSession(text: string, caret: number, pointed: FormulaSession['pointed'] = null) {
    if (!this.#session) return;
    this.#session = { ...this.#session, text, caret, pointed };
    this.refresh();
  }

  /** Ends the session without writing it (its own sheet's grid is taking the edit back). */
  endSession() {
    this.#session = null;
    this.refresh();
  }

  /** Writes the formula to its cell and goes back to it, selecting the cell below (as Enter). */
  commitSession() {
    const session = this.#session;
    if (!session) return;
    this.#session = null;
    const { sheet, cell } = session;
    const edit = inputEdit(sheet, cell, session.text);
    if (edit) this.#workbook.apply([{ sheet, edit }]);
    const below = Math.min(cell.row + 1, sheet.rowCount - 1);
    this.showSheet(sheet, { top: below, bottom: below, left: cell.col, right: cell.col });
    this.refresh();
  }

  /** Drops the formula and goes back to its cell. */
  cancelSession() {
    const session = this.#session;
    if (!session) return;
    this.#session = null;
    const { cell } = session;
    this.showSheet(session.sheet, {
      top: cell.row,
      bottom: cell.row,
      left: cell.col,
      right: cell.col,
    });
    this.refresh();
  }

  /** Opens the find box (or find and replace), looking for `query` if given. */
  openFinder(mode: 'find' | 'replace', query = '') {
    this.#finder = mode;
    this.#finderQuery = query;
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
    if (!address) return this.#goToName(text.trim());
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
   * Goes to a named range; or, for a new valid name, names the selection with it (as typing a
   * name in Excel's name box does). Returns false if the text can't be a name.
   */
  #goToName(name: string): boolean {
    const workbook = this.#workbook;
    const named = workbook.namedRange(name);
    if (named) {
      if (named.sheet === workbook.activeSheet) {
        this.#grid?.select(named.range);
        this.#grid?.focus();
      } else this.showSheet(named.sheet, named.range);
      return true;
    }
    const grid = this.#grid;
    if (!grid || workbook.rangeNameError(name)) return false;
    workbook.setNamedRanges([
      ...workbook.namedRanges,
      { name, sheet: workbook.activeSheet, range: grid.selectionRange() },
    ]);
    grid.focus();
    return true;
  }

  /** The selection's current range, if a grid is showing. */
  selectionRange(): CellRange | null {
    return this.#grid?.selectionRange() ?? null;
  }

  /**
   * Shows another sheet, with `range` selected and scrolled into view if given; its grid takes
   * focus unless `focus` is false (finding keeps typing in the find box).
   */
  showSheet(sheet: SheetModel, range?: CellRange, focus = true) {
    // Already showing: select there.
    if (sheet === this.#workbook.activeSheet && this.#grid) {
      if (range) this.#grid.select(range);
      if (focus) this.#grid.focus();
      return;
    }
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
