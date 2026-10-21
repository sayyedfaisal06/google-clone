import { FormulaEngine } from './formula/engine.ts';
import { SheetModel } from './model.ts';

/**
 * All sheets of a spreadsheet, and the formula engine they share (so formulas can refer to other
 * sheets by name, e.g. `='Sheet2'!A1`). Starts with one sheet.
 */
export class Workbook {
  readonly engine: FormulaEngine;
  #sheets: readonly SheetModel[] = [];
  #nextId = 1;
  readonly #listeners = new Set<() => void>();

  constructor() {
    this.engine = new FormulaEngine(this);
    this.addSheet();
  }

  /** The sheets, in tab order. A new array whenever sheets are added (usable as a React snapshot). */
  get sheets(): readonly SheetModel[] {
    return this.#sheets;
  }

  addSheet(): SheetModel {
    const id = this.#nextId++;
    let number = this.#sheets.length + 1;
    while (this.sheetByName(`Sheet${number}`)) number++;
    const sheet = new SheetModel(this, id, `Sheet${number}`);
    this.#sheets = [...this.#sheets, sheet];
    this.engine.sheetAdded();
    for (const listener of this.#listeners) listener();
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

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
}
