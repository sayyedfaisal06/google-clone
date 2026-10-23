import { MAX_COLUMNS, MAX_ROWS } from '../constants.ts';
import { numberFormat } from '../format.ts';
import type { CellFormat } from '../format.ts';
import { linkTarget } from '../links.ts';
import type { SheetModel } from '../model.ts';
import type { CellRange } from '../selection.ts';
import type { Workbook } from '../workbook.ts';
import { evaluate } from './evaluate.ts';
import { Formula } from './formula.ts';
import type { Node } from './parse.ts';
import { FormulaError, isRange, scalar, toText } from './values.ts';
import type { Argument, EvalContext, RangeValue, Value } from './values.ts';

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

/** An array result spread over the cells from its formula's cell (the anchor) down and right. */
interface Spill {
  sheetId: number;
  top: number;
  left: number;
  values: Value[][];
  /** The anchor watches the covered cells: data typed there blocks the spill. */
  dependency: RangeDependency;
}

/** Most cells one array result may spill into. */
const MAX_SPILL_CELLS = 200_000;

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
  /** Where =HYPERLINK cells link (null: their address isn't a link), worked out when asked. */
  readonly #links = new Map<Key, string | null>();
  readonly #evaluating = new Set<Key>();
  /** Single-cell references: precedent → formulas reading it. */
  readonly #cellDependents = new Map<Key, Set<Key>>();
  readonly #rangeDependencies = new Set<RangeDependency>();
  readonly #registrations = new Map<Key, Registration>();
  readonly #volatile = new Set<Key>();
  /** Formulas referring to a sheet that doesn't exist (yet). */
  readonly #missingSheet = new Set<Key>();
  /** Array results that spilled, by their formula's cell. */
  readonly #spills = new Map<Key, Spill>();
  /** Cells covered by a spill (not its anchor) → the anchor. */
  readonly #spillOwners = new Map<Key, Key>();
  /** Array results that couldn't spill: their formula watches the area, to spill once it's clear. */
  readonly #blocked = new Map<Key, RangeDependency>();
  /** Formulas whose result may be an array; they're evaluated before spills are looked up. */
  readonly #arrayFormulas = new Set<Key>();
  #spillsStale = false;
  #ensuringSpills = false;

  constructor(workbook: Workbook) {
    this.#workbook = workbook;
  }

  /**
   * Computed value of a cell: its literal value, its formula's result, or for an empty cell, a
   * value spilled into it by an array formula nearby.
   */
  value(sheet: SheetModel, row: number, col: number): Value {
    const input = sheet.getInput(row, col);
    if (input === null) return this.#spilledValue(sheet, row, col);
    if (!(input instanceof Formula)) return input;
    const key = keyOf(sheet.id, row, col);
    if (!this.#cache.has(key)) this.#evaluateBottomUp({ sheet, row, col, key });
    return this.#cache.get(key) ?? null;
  }

  /**
   * Where a formula's cell links: the address given to =HYPERLINK(url, label), when the formula is
   * one and its address is a link (read as typed addresses are, so `javascript:` isn't).
   */
  link(sheet: SheetModel, row: number, col: number): string | null {
    const input = sheet.getInput(row, col);
    if (!(input instanceof Formula)) return null;
    const { ast } = input;
    if (ast.type !== 'call' || ast.name !== 'HYPERLINK' || ast.args.length === 0) return null;
    const key = keyOf(sheet.id, row, col);
    let link = this.#links.get(key);
    if (link === undefined) {
      const url = toText(scalar(evaluate(ast.args[0], this.#context(sheet))));
      link = typeof url === 'string' ? linkTarget(url) : null;
      this.#links.set(key, link);
    }
    return link;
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
    this.#links.clear();
    this.#spills.clear();
    this.#blocked.clear();
    this.#spillOwners.clear();
    this.#arrayFormulas.clear();
    this.#spillsStale = true;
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
    // Named ranges read like the ranges they name.
    for (const name of formula.names) {
      const named = this.#workbook.namedRange(name);
      if (!named) continue;
      const dependency = { sheetId: named.sheet.id, range: named.range, dependent: key };
      this.#rangeDependencies.add(dependency);
      registration.ranges.push(dependency);
    }
    if (formula.volatile) this.#volatile.add(key);
    if (formula.mayReturnArray) this.#arrayFormulas.add(key);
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
    this.#arrayFormulas.delete(key);
    this.#clearSpill(key);
  }

  #invalidate(keys: Key[]) {
    const queue = [...keys];
    const seen = new Set(queue);
    this.#spillsStale = true;
    while (queue.length > 0) {
      const key = queue.pop() as Key;
      this.#cache.delete(key);
      this.#links.delete(key);
      // A spill goes with its formula's value: the cells it covered change too.
      for (const covered of this.#clearSpill(key)) {
        if (!seen.has(covered)) {
          seen.add(covered);
          queue.push(covered);
        }
      }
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
    if (input === null) return this.#spilledValue(sheet, row, col);
    if (!(input instanceof Formula)) return input;
    const key = keyOf(sheet.id, row, col);
    if (this.#cache.has(key)) return this.#cache.get(key) ?? null;
    if (this.#evaluating.has(key)) return new FormulaError('#REF!', 'Circular dependency detected');

    this.#evaluating.add(key);
    let value: Value;
    try {
      value = this.#spill(sheet, row, col, key, evaluate(input.ast, this.#context(sheet)));
    } finally {
      this.#evaluating.delete(key);
    }
    this.#cache.set(key, value);
    return value;
  }

  /**
   * A formula's result as its cell's value. An array of several values spills into the cells to
   * the right and below, if they're empty and on the sheet (else #REF!, as in Sheets); the cell
   * shows the first value.
   */
  #spill(sheet: SheetModel, row: number, col: number, key: Key, result: Argument): Value {
    if (!isRange(result)) return result;
    if (result.rows === 0 || result.cols === 0) return new FormulaError('#REF!', 'Empty array');
    if (result.rows === 1 && result.cols === 1) return result.at(0, 0);
    const bottom = row + result.rows - 1;
    const right = col + result.cols - 1;
    if (bottom >= sheet.rowCount || right >= sheet.columnCount) {
      return new FormulaError('#REF!', 'Array result was not expanded: it would go past the sheet');
    }
    if (result.rows * result.cols > MAX_SPILL_CELLS) {
      return new FormulaError('#REF!', 'Array result too large');
    }
    for (let r = row; r <= bottom; r++) {
      for (let c = col; c <= right; c++) {
        if (r === row && c === col) continue;
        const covered = keyOf(sheet.id, r, c);
        const owner = this.#spillOwners.get(covered);
        if (sheet.getInput(r, c) !== null || (owner !== undefined && owner !== key)) {
          this.#clearSpill(key);
          const watch = {
            sheetId: sheet.id,
            range: { top: row, left: col, bottom, right },
            dependent: key,
          };
          this.#blocked.set(key, watch);
          this.#rangeDependencies.add(watch);
          return new FormulaError(
            '#REF!',
            'Array result was not expanded because it would overwrite data',
          );
        }
      }
    }
    const values = Array.from({ length: result.rows }, (_, r) =>
      Array.from({ length: result.cols }, (_, c) => result.at(r, c)),
    );
    const range = { top: row, left: col, bottom, right };
    const dependency = { sheetId: sheet.id, range, dependent: key };
    this.#clearSpill(key);
    this.#spills.set(key, { sheetId: sheet.id, top: row, left: col, values, dependency });
    this.#rangeDependencies.add(dependency);
    for (let r = row; r <= bottom; r++) {
      for (let c = col; c <= right; c++) {
        if (r !== row || c !== col) this.#spillOwners.set(keyOf(sheet.id, r, c), key);
      }
    }
    return values[0][0];
  }

  /** Forgets a formula's spill (or blocked spill); returns the cells it covered. */
  #clearSpill(key: Key): Key[] {
    const watch = this.#blocked.get(key);
    if (watch) {
      this.#blocked.delete(key);
      this.#rangeDependencies.delete(watch);
    }
    const spill = this.#spills.get(key);
    if (!spill) return [];
    this.#spills.delete(key);
    this.#rangeDependencies.delete(spill.dependency);
    const covered: Key[] = [];
    spill.values.forEach((rowValues, r) =>
      rowValues.forEach((_, c) => {
        if (r === 0 && c === 0) return;
        const cell = keyOf(spill.sheetId, spill.top + r, spill.left + c);
        if (this.#spillOwners.get(cell) === key) this.#spillOwners.delete(cell);
        covered.push(cell);
      }),
    );
    return covered;
  }

  /** The value an array formula spilled into an empty cell, or null. */
  #spilledValue(sheet: SheetModel, row: number, col: number): Value {
    this.#ensureSpills();
    const owner = this.#spillOwners.get(keyOf(sheet.id, row, col));
    const spill = owner === undefined ? undefined : this.#spills.get(owner);
    return spill?.values[row - spill.top]?.[col - spill.left] ?? null;
  }

  /** Evaluates formulas that may spill, so every spill is known (once after each change). */
  #ensureSpills() {
    if (!this.#spillsStale || this.#ensuringSpills) return;
    this.#ensuringSpills = true;
    try {
      for (const key of this.#arrayFormulas) {
        if (this.#cache.has(key)) continue;
        const [sheetId, row, col] = decode(key);
        const sheet = this.#workbook.sheetById(sheetId);
        if (sheet) this.value(sheet, row, col);
      }
      this.#spillsStale = false;
    } finally {
      this.#ensuringSpills = false;
    }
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
      name: (name) => {
        const named = this.#workbook.namedRange(name);
        return named
          ? this.#rangeValue(named.sheet, named.range)
          : new FormulaError('#NAME?', `Unknown range name: ${name}`);
      },
    };
  }

  #rangeValue(sheet: SheetModel, range: CellRange): RangeValue {
    const cellValue = (row: number, col: number) => this.#cellValue(sheet, row, col);
    return {
      kind: 'range',
      rows: Math.max(0, range.bottom - range.top + 1),
      cols: Math.max(0, range.right - range.left + 1),
      entries: () => this.#rangeEntries(sheet, range),
      at: (row, col) => cellValue(range.top + row, range.left + col),
    };
  }

  /** A range's filled cells, and cells filled by spills, as `[rowOffset, colOffset, value]`. */
  *#rangeEntries(sheet: SheetModel, range: CellRange): Generator<[number, number, Value]> {
    for (const [row, col] of sheet.cellsIn(range)) {
      yield [row - range.top, col - range.left, this.#cellValue(sheet, row, col)];
    }
    this.#ensureSpills();
    for (const spill of this.#spills.values()) {
      if (spill.sheetId !== sheet.id) continue;
      for (let r = 0; r < spill.values.length; r++) {
        const row = spill.top + r;
        if (row < range.top || row > range.bottom) continue;
        for (let c = 0; c < spill.values[r].length; c++) {
          const col = spill.left + c;
          if ((r === 0 && c === 0) || col < range.left || col > range.right) continue;
          const value = spill.values[r][c];
          if (value !== null) yield [row - range.top, col - range.left, value];
        }
      }
    }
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
