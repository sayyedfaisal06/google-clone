import { FormulaEngine } from './formula/engine.ts';
import { SheetModel } from './model.ts';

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

  /** Called when sheets are added, removed, renamed or reordered, or another sheet is shown. */
  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  #notify() {
    for (const listener of this.#listeners) listener();
  }
}
