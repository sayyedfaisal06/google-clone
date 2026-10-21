import { MAX_HISTORY } from './constants.ts';
import { FormulaEngine } from './formula/engine.ts';
import { SheetModel } from './model.ts';
import type { Edit } from './model.ts';

/** One undoable step: edits to one or more sheets, applied in order and undone in reverse. */
export interface Step {
  edits: { sheet: SheetModel; edit: Edit }[];
}

/**
 * All sheets of a spreadsheet, and the formula engine they share (so formulas can refer to other
 * sheets by name, e.g. `='Sheet2'!A1`). Starts with one sheet.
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
    this.#activeId = this.addSheet().id;
  }

  /** The sheets, in tab order. A new array whenever sheets are added (usable as a React snapshot). */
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

  addSheet(): SheetModel {
    const id = this.#nextId++;
    let number = this.#sheets.length + 1;
    while (this.sheetByName(`Sheet${number}`)) number++;
    const sheet = new SheetModel(this, id, `Sheet${number}`);
    this.#sheets = [...this.#sheets, sheet];
    this.engine.sheetAdded();
    this.#notify();
    return sheet;
  }

  sheetById(id: number): SheetModel | undefined {
    return this.#sheets.find((sheet) => sheet.id === id);
  }

  /** Sheet names are matched case-insensitively, as in Sheets. */
  sheetByName(name: string): SheetModel | undefined {
    const lower = name.toLowerCase();
    return this.#sheets.find((sheet) => sheet.name.toLowerCase() === lower);
  }

  /** Applies edits to sheets as one undoable step. */
  apply(edits: Step['edits']) {
    if (edits.length === 0) return;
    const step = { edits };
    this.#write(step, 'after');
    this.#undo.push(step);
    if (this.#undo.length > MAX_HISTORY) this.#undo.shift();
    this.#redo.length = 0;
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

  #write(step: Step, side: 'before' | 'after') {
    const edits = side === 'after' ? step.edits : [...step.edits].reverse();
    for (const { sheet, edit } of edits) sheet.write(edit, side);
    // Cells moved: every formula's position and dependencies change.
    if (step.edits.some(({ edit }) => edit.structure)) this.engine.rebuild();
    for (const sheet of new Set(step.edits.map((e) => e.sheet))) sheet.notify();
  }

  /** Called when sheets are added, removed, renamed or reordered, or another sheet is shown. */
  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  #notify() {
    for (const listener of this.#listeners) listener();
  }
}
