import { MAX_HISTORY } from './constants.ts';
import { FormulaEngine } from './formula/engine.ts';
import { Formula } from './formula/formula.ts';
import { renameSheetReferences } from './formula/references.ts';
import { SheetModel } from './model.ts';
import type { CellChange, Edit } from './model.ts';

/**
 * One undoable step: edits to one or more sheets, applied in order and undone in reverse, and
 * changes to the sheets themselves.
 */
export interface Step {
  edits: { sheet: SheetModel; edit: Edit }[];
  /** The tabs, when sheets are added, removed or reordered. */
  sheets?: { before: readonly SheetModel[]; after: readonly SheetModel[] };
  names?: { sheet: SheetModel; before: string; after: string }[];
  /** The sheet to show on each side of the step. */
  show?: { before: SheetModel; after: SheetModel };
}

/**
 * All sheets of a spreadsheet, the formula engine they share (so formulas can refer to other
 * sheets by name, e.g. `='Sheet2'!A1`), and the undo history. Starts with one sheet.
 */
export class Workbook {
  readonly engine: FormulaEngine;
  /** The grid's default font family, used to fit row heights to text (set by the grid view). */
  fontFamily = 'sans-serif';
  #sheets: readonly SheetModel[] = [];
  #activeId = 0;
  #nextId = 1;
  readonly #listeners = new Set<() => void>();
  readonly #undo: Step[] = [];
  readonly #redo: Step[] = [];

  constructor() {
    this.engine = new FormulaEngine(this);
    const first = this.#createSheet('Sheet1');
    this.#sheets = [first];
    this.#activeId = first.id;
  }

  /** The sheets, in tab order. A new array whenever they change (usable as a React snapshot). */
  get sheets(): readonly SheetModel[] {
    return this.#sheets;
  }

  /** The sheet being shown. */
  get activeSheet(): SheetModel {
    return this.sheetById(this.#activeId) ?? this.#sheets[0];
  }

  setActiveSheet(id: number) {
    if (id === this.#activeId || !this.sheetById(id)) return;
    this.#activeId = id;
    this.#notify();
  }

  sheetById(id: number): SheetModel | undefined {
    return this.#sheets.find((sheet) => sheet.id === id);
  }

  /** Sheet names are matched case-insensitively, as in Sheets. */
  sheetByName(name: string): SheetModel | undefined {
    const lower = name.toLowerCase();
    return this.#sheets.find((sheet) => sheet.name.toLowerCase() === lower);
  }

  /** Adds an empty sheet after the others and shows it (undoably). */
  addSheet(): SheetModel {
    let number = this.#sheets.length + 1;
    while (this.sheetByName(`Sheet${number}`)) number++;
    const sheet = this.#createSheet(`Sheet${number}`);
    this.#apply({
      edits: [],
      sheets: { before: this.#sheets, after: [...this.#sheets, sheet] },
      show: { before: this.activeSheet, after: sheet },
    });
    return sheet;
  }

  /** Adds a copy of `sheet` ("Copy of …") right after it and shows it. */
  duplicateSheet(sheet: SheetModel): SheetModel {
    let name = `Copy of ${sheet.name}`;
    for (let n = 2; this.sheetByName(name); n++) name = `Copy of ${sheet.name} ${n}`;
    const copy = sheet.duplicate(this.#nextId++, name);
    const after = [...this.#sheets];
    after.splice(after.indexOf(sheet) + 1, 0, copy);
    this.#apply({
      edits: [],
      sheets: { before: this.#sheets, after },
      show: { before: this.activeSheet, after: copy },
    });
    return copy;
  }

  /** Why `name` can't be `sheet`'s new name, or `null` if it can. */
  nameError(sheet: SheetModel, name: string): string | null {
    const trimmed = name.trim();
    if (!trimmed) return 'Enter a name';
    const other = this.sheetByName(trimmed);
    if (other && other !== sheet) return `A sheet named "${other.name}" already exists`;
    return null;
  }

  /** Renames a sheet; formulas that refer to it are rewritten to the new name. */
  renameSheet(sheet: SheetModel, name: string): boolean {
    const after = name.trim();
    if (this.nameError(sheet, after) || after === sheet.name) return false;
    this.#apply({
      edits: this.#rewriteReferences(sheet.name, after),
      names: [{ sheet, before: sheet.name, after }],
    });
    return true;
  }

  /** Deletes a sheet (never the last one); references to it become #REF!. */
  deleteSheet(sheet: SheetModel): boolean {
    const index = this.#sheets.indexOf(sheet);
    if (index === -1 || this.#sheets.length === 1) return false;
    const after = this.#sheets.filter((s) => s !== sheet);
    const active = this.activeSheet;
    this.#apply({
      edits: this.#rewriteReferences(sheet.name, null, sheet),
      sheets: { before: this.#sheets, after },
      show: { before: active, after: active === sheet ? after[Math.max(0, index - 1)] : active },
    });
    return true;
  }

  /** Moves a sheet's tab to `index`. */
  moveSheet(sheet: SheetModel, index: number) {
    const from = this.#sheets.indexOf(sheet);
    const to = Math.max(0, Math.min(this.#sheets.length - 1, index));
    if (from === -1 || from === to) return;
    const after = this.#sheets.filter((s) => s !== sheet);
    after.splice(to, 0, sheet);
    this.#apply({ edits: [], sheets: { before: this.#sheets, after } });
  }

  /** Applies edits to sheets as one undoable step. */
  apply(edits: Step['edits']) {
    if (edits.length > 0) this.#apply({ edits });
  }

  /** Reverts the last step and returns it, or `null` if there is nothing to undo. */
  undo(): Step | null {
    const step = this.#undo.pop();
    if (!step) return null;
    this.#write(step, 'before');
    this.#redo.push(step);
    return step;
  }

  redo(): Step | null {
    const step = this.#redo.pop();
    if (!step) return null;
    this.#write(step, 'after');
    this.#undo.push(step);
    return step;
  }

  /** Called when sheets are added, removed, renamed or reordered, or another sheet is shown. */
  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  #createSheet(name: string): SheetModel {
    return new SheetModel(this, this.#nextId++, name);
  }

  /** Every formula's references to sheet `from` changed to `to` (#REF! if null), except on `skip`. */
  #rewriteReferences(from: string, to: string | null, skip?: SheetModel): Step['edits'] {
    const edits: Step['edits'] = [];
    for (const sheet of this.#sheets) {
      if (sheet === skip) continue;
      const cells: CellChange[] = [];
      for (const [row, col, input] of sheet.allCells()) {
        if (!(input instanceof Formula)) continue;
        const text = renameSheetReferences(input.text, from, to);
        if (text !== input.text) cells.push({ row, col, before: input, after: new Formula(text) });
      }
      if (cells.length > 0) edits.push({ sheet, edit: { cells } });
    }
    return edits;
  }

  #apply(step: Step) {
    this.#write(step, 'after');
    this.#undo.push(step);
    if (this.#undo.length > MAX_HISTORY) this.#undo.shift();
    this.#redo.length = 0;
  }

  /**
   * Writes one side of a step. The sheets and their names change first and cell edits after (so
   * formulas name sheets that exist); undoing goes the other way.
   */
  #write(step: Step, side: 'before' | 'after') {
    const writeSheets = () => {
      if (step.sheets) this.#sheets = step.sheets[side];
      for (const change of step.names ?? []) change.sheet.name = change[side];
      // A new array tells React the tabs changed.
      if (step.names && !step.sheets) this.#sheets = [...this.#sheets];
      if (step.show) this.#activeId = step.show[side].id;
    };
    if (side === 'after') writeSheets();
    const edits = side === 'after' ? step.edits : [...step.edits].reverse();
    for (const { sheet, edit } of edits) sheet.write(edit, side);
    if (side === 'before') writeSheets();
    // Cells or sheets moved or were renamed: every formula's dependencies change.
    if (step.sheets || step.names || step.edits.some(({ edit }) => edit.structure)) {
      this.engine.rebuild();
    }
    for (const sheet of new Set(step.edits.map((e) => e.sheet))) sheet.notify();
    if (step.sheets || step.names || step.show) this.#notify();
  }

  #notify() {
    for (const listener of this.#listeners) listener();
  }
}
