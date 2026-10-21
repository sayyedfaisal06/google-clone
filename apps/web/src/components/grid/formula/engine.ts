import { MAX_COLUMNS, MAX_ROWS } from '../constants.ts';
import { numberFormat } from '../format.ts';
import type { CellFormat } from '../format.ts';
import type { SheetModel } from '../model.ts';
import type { CellRange } from '../selection.ts';
import type { Workbook } from '../workbook.ts';
import { evaluate } from './evaluate.ts';
import { Formula } from './formula.ts';
import type { Node } from './parse.ts';
import { FormulaError, scalar } from './values.ts';
import type { EvalContext, RangeValue, Value } from './values.ts';

/** A cell anywhere in the workbook, packed into one number. */
type Key = number;

function keyOf(sheetId: number, row: number, col: number): Key {
  return (sheetId * MAX_ROWS + row) * MAX_COLUMNS + col;
}

function decode(key: Key): [sheetId: number, row: number, col: number] {
  const col = key % MAX_COLUMNS;
  const rest = (key - col) / MAX_COLUMNS;
  const row = rest % MAX_ROWS;
  return [(rest - row) / MAX_ROWS, row, col];
}

interface RangeDependency {
  sheetId: number;
  range: CellRange;
  dependent: Key;
}

/** What one formula cell reads, so it can be unregistered when the cell changes. */
interface Registration {
  cells: Key[];
  ranges: RangeDependency[];
}

interface CellAddress {
  sheet: SheetModel;
  row: number;
  col: number;
  key: Key;
}

/** Functions whose result has the format of their first argument (e.g. SUM of currency is currency). */
const FORMAT_FROM_FIRST_ARG = new Set([
  'SUM',
  'AVERAGE',
  'MIN',
  'MAX',
  'ROUND',
  'ROUNDUP',
  'ROUNDDOWN',
  'ABS',
  'INT',
  'PRODUCT',
]);

/**
 * Evaluates formulas across the workbook. Values are cached; when cells change, every formula that
 * (transitively) reads them is invalidated and recomputed lazily the next time it's read.
 */
export class FormulaEngine {
  readonly #workbook: Workbook;
  readonly #cache = new Map<Key, Value>();
  readonly #evaluating = new Set<Key>();
  /** Single-cell references: precedent → formulas reading it. */
  readonly #cellDependents = new Map<Key, Set<Key>>();
  readonly #rangeDependencies = new Set<RangeDependency>();
  readonly #registrations = new Map<Key, Registration>();
  readonly #volatile = new Set<Key>();
  /** Formulas referring to a sheet that doesn't exist (yet). */
  readonly #missingSheet = new Set<Key>();

  constructor(workbook: Workbook) {
    this.#workbook = workbook;
  }

  /** Computed value of a cell: its literal value, or its formula's result. */
  value(sheet: SheetModel, row: number, col: number): Value {
    const input = sheet.getInput(row, col);
    if (!(input instanceof Formula)) return input;
    const key = keyOf(sheet.id, row, col);
    if (!this.#cache.has(key)) this.#evaluateBottomUp({ sheet, row, col, key });
    return this.#cache.get(key) ?? null;
  }

  /** The format a formula's result is shown in when its cell has no format of its own. */
  format(sheet: SheetModel, row: number, col: number, depth: number): CellFormat | undefined {
    const input = sheet.getInput(row, col);
    if (!(input instanceof Formula) || depth > 10) return undefined;
    return this.#inferFormat(input.ast, sheet, depth);
  }

  /** Evaluates a formula that isn't in a cell (a conditional formatting rule) on `sheet`. */
  evaluateFormula(sheet: SheetModel, formula: Formula): Value {
    return scalar(evaluate(formula.ast, this.#context(sheet)));
  }

  /** Call after cells' contents change: re-registers their dependencies and invalidates dependents. */
  cellsChanged(sheet: SheetModel, cells: Iterable<[number, number]>) {
    const changed: Key[] = [];
    for (const [row, col] of cells) {
      const key = keyOf(sheet.id, row, col);
      this.#unregister(key);
      const input = sheet.getInput(row, col);
      if (input instanceof Formula) this.#register(sheet, key, input);
      changed.push(key);
    }
    // NOW() and TODAY() are recalculated on every change, as in Sheets.
    this.#invalidate([...changed, ...this.#volatile]);
  }

  /**
   * Forgets every value and dependency and registers all formulas again: after rows or columns are
   * inserted, deleted or moved, or sheets are renamed or removed, cells' positions have changed.
   */
  rebuild() {
    this.#cache.clear();
    this.#cellDependents.clear();
    this.#rangeDependencies.clear();
    this.#registrations.clear();
    this.#volatile.clear();
    this.#missingSheet.clear();
    for (const sheet of this.#workbook.sheets) {
      for (const [row, col, input] of sheet.allCells()) {
        if (input instanceof Formula) this.#register(sheet, keyOf(sheet.id, row, col), input);
      }
    }
  }

  /** Formulas that referred to the new sheet's name before it existed now resolve. */
  sheetAdded() {
    const pending = [...this.#missingSheet];
    for (const key of pending) {
      const [sheetId, row, col] = decode(key);
      const sheet = this.#workbook.sheetById(sheetId);
      const input = sheet?.getInput(row, col);
      this.#unregister(key);
      if (sheet && input instanceof Formula) this.#register(sheet, key, input);
    }
    this.#invalidate(pending);
  }

  #register(sheet: SheetModel, key: Key, formula: Formula) {
    const registration: Registration = { cells: [], ranges: [] };
    for (const reference of formula.references) {
      const target = this.#resolve(sheet, reference.sheet);
      if (!target) {
        this.#missingSheet.add(key);
        continue;
      }
      const { range } = reference;
      if (range.top === range.bottom && range.left === range.right) {
        const precedent = keyOf(target.id, range.top, range.left);
        let dependents = this.#cellDependents.get(precedent);
        if (!dependents) {
          dependents = new Set();
          this.#cellDependents.set(precedent, dependents);
        }
        dependents.add(key);
        registration.cells.push(precedent);
      } else {
        const dependency = { sheetId: target.id, range, dependent: key };
        this.#rangeDependencies.add(dependency);
        registration.ranges.push(dependency);
      }
    }
    if (formula.volatile) this.#volatile.add(key);
    this.#registrations.set(key, registration);
  }

  #unregister(key: Key) {
    const registration = this.#registrations.get(key);
    if (registration) {
      for (const precedent of registration.cells) {
        const dependents = this.#cellDependents.get(precedent);
        dependents?.delete(key);
        if (dependents?.size === 0) this.#cellDependents.delete(precedent);
      }
      for (const dependency of registration.ranges) this.#rangeDependencies.delete(dependency);
      this.#registrations.delete(key);
    }
    this.#volatile.delete(key);
    this.#missingSheet.delete(key);
  }

  #invalidate(keys: Key[]) {
    const queue = [...keys];
    const seen = new Set(queue);
    while (queue.length > 0) {
      const key = queue.pop() as Key;
      this.#cache.delete(key);
      const [sheetId, row, col] = decode(key);
      const dependents = [...(this.#cellDependents.get(key) ?? [])];
      for (const { sheetId: id, range, dependent } of this.#rangeDependencies) {
        if (
          id === sheetId &&
          row >= range.top &&
          row <= range.bottom &&
          col >= range.left &&
          col <= range.right
        ) {
          dependents.push(dependent);
        }
      }
      for (const dependent of dependents) {
        if (!seen.has(dependent)) {
          seen.add(dependent);
          queue.push(dependent);
        }
      }
    }
  }

  /**
   * Evaluates `start` after the uncached formulas it reads, depth-first without recursion, so long
   * chains (A2 = A1 + 1, A3 = A2 + 1, …) don't overflow the stack.
   */
  #evaluateBottomUp(start: CellAddress) {
    const stack = [{ ...start, expanded: false }];
    const seen = new Set([start.key]);
    while (stack.length > 0) {
      const top = stack[stack.length - 1];
      if (!top.expanded) {
        top.expanded = true;
        for (const precedent of this.#formulaPrecedents(top)) {
          if (this.#cache.has(precedent.key) || seen.has(precedent.key)) continue;
          seen.add(precedent.key);
          stack.push({ ...precedent, expanded: false });
        }
        continue;
      }
      stack.pop();
      this.#cellValue(top.sheet, top.row, top.col);
    }
  }

  *#formulaPrecedents({ sheet, row, col }: CellAddress): Generator<CellAddress> {
    const input = sheet.getInput(row, col);
    if (!(input instanceof Formula)) return;
    for (const reference of input.references) {
      const target = this.#resolve(sheet, reference.sheet);
      if (!target) continue;
      for (const [r, c, value] of target.cellsIn(reference.range)) {
        if (value instanceof Formula)
          yield { sheet: target, row: r, col: c, key: keyOf(target.id, r, c) };
      }
    }
  }

  #cellValue(sheet: SheetModel, row: number, col: number): Value {
    const input = sheet.getInput(row, col);
    if (!(input instanceof Formula)) return input;
    const key = keyOf(sheet.id, row, col);
    if (this.#cache.has(key)) return this.#cache.get(key) ?? null;
    if (this.#evaluating.has(key)) return new FormulaError('#REF!', 'Circular dependency detected');

    this.#evaluating.add(key);
    let value: Value;
    try {
      value = scalar(evaluate(input.ast, this.#context(sheet)));
    } finally {
      this.#evaluating.delete(key);
    }
    this.#cache.set(key, value);
    return value;
  }

  #context(sheet: SheetModel): EvalContext {
    return {
      cell: (name, row, col) => {
        const target = this.#resolve(sheet, name);
        return target ? this.#cellValue(target, row, col) : missingSheet(name);
      },
      range: (name, top, left, bottom, right) => {
        const target = this.#resolve(sheet, name);
        return target
          ? this.#rangeValue(target, {
              top,
              left,
              bottom: Math.min(bottom, target.rowCount - 1),
              right: Math.min(right, target.columnCount - 1),
            })
          : missingSheet(name);
      },
      now: () => new Date(),
    };
  }

  #rangeValue(sheet: SheetModel, range: CellRange): RangeValue {
    const cellValue = (row: number, col: number) => this.#cellValue(sheet, row, col);
    return {
      kind: 'range',
      rows: Math.max(0, range.bottom - range.top + 1),
      cols: Math.max(0, range.right - range.left + 1),
      *entries() {
        for (const [row, col] of sheet.cellsIn(range)) {
          yield [row - range.top, col - range.left, cellValue(row, col)];
        }
      },
      at: (row, col) => cellValue(range.top + row, range.left + col),
    };
  }

  #resolve(sheet: SheetModel, name: string | undefined): SheetModel | undefined {
    return name === undefined ? sheet : this.#workbook.sheetByName(name);
  }

  #inferFormat(node: Node, sheet: SheetModel, depth: number): CellFormat | undefined {
    switch (node.type) {
      case 'cell':
      case 'range': {
        const target = this.#resolve(sheet, node.sheet);
        const row = node.type === 'cell' ? node.row : node.top;
        const col = node.type === 'cell' ? node.col : node.left;
        // Only the number format carries over (not bold, colours, …).
        return numberFormat(target?.effectiveFormat(row, col, depth + 1));
      }
      case 'unary':
        return this.#inferFormat(node.operand, sheet, depth);
      case 'binary':
        return ['+', '-', '*', '/'].includes(node.operator)
          ? (this.#inferFormat(node.left, sheet, depth) ??
              this.#inferFormat(node.right, sheet, depth))
          : undefined;
      case 'call':
        if (node.name === 'TODAY') return { type: 'date' };
        if (node.name === 'NOW') return { type: 'datetime' };
        if (node.name === 'IF' && node.args[1])
          return this.#inferFormat(node.args[1], sheet, depth);
        if (FORMAT_FROM_FIRST_ARG.has(node.name) && node.args[0]) {
          return this.#inferFormat(node.args[0], sheet, depth);
        }
        return undefined;
      default:
        return undefined;
    }
  }
}

function missingSheet(name: string | undefined): FormulaError {
  return new FormulaError('#REF!', `Unresolved sheet name '${name}'`);
}
