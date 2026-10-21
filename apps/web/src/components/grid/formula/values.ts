import { generalNumber } from '../number-text.ts';

export type ErrorCode =
  '#DIV/0!' | '#N/A' | '#NAME?' | '#NULL!' | '#NUM!' | '#REF!' | '#VALUE!' | '#ERROR!';

/** An error result such as `#DIV/0!`. Errors propagate through most operations. */
export class FormulaError {
  readonly code: ErrorCode;
  readonly message: string | undefined;

  constructor(code: ErrorCode, message?: string) {
    this.code = code;
    this.message = message;
  }
}

/** A computed cell value. `null` is a blank cell. */
export type Value = number | string | boolean | FormulaError | null;

const NUMERIC = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;

export function toNumber(value: Value): number | FormulaError {
  if (value instanceof FormulaError || typeof value === 'number') return value;
  if (value === null) return 0;
  if (typeof value === 'boolean') return value ? 1 : 0;
  const text = value.trim();
  if (text === '') return 0;
  return NUMERIC.test(text)
    ? Number(text)
    : new FormulaError('#VALUE!', `"${value}" is text and cannot be treated as a number`);
}

export function toText(value: Value): string | FormulaError {
  if (value instanceof FormulaError) return value;
  if (value === null) return '';
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  if (typeof value === 'number') return generalNumber(value);
  return value;
}

export function toBoolean(value: Value): boolean | FormulaError {
  if (value instanceof FormulaError || typeof value === 'boolean') return value;
  if (value === null) return false;
  if (typeof value === 'number') return value !== 0;
  const text = value.trim().toUpperCase();
  if (text === 'TRUE') return true;
  if (text === 'FALSE') return false;
  return new FormulaError('#VALUE!', `"${value}" is text and cannot be treated as a boolean`);
}

/**
 * Orders two values as Sheets does: numbers < text < booleans; text compares case-insensitively;
 * a blank compares as 0, "" or FALSE depending on the other side.
 */
export function compareValues(a: Value, b: Value): number {
  if (a === null) a = typeof b === 'string' ? '' : typeof b === 'boolean' ? false : 0;
  if (b === null) b = typeof a === 'string' ? '' : typeof a === 'boolean' ? false : 0;
  const rank = (v: Value) => (typeof v === 'number' ? 0 : typeof v === 'string' ? 1 : 2);
  if (rank(a) !== rank(b)) return rank(a) - rank(b);
  if (typeof a === 'string' && typeof b === 'string') {
    return a.localeCompare(b, undefined, { sensitivity: 'base' });
  }
  return Number(a) - Number(b);
}

/** A range argument: its size, and lazy access to its (computed) cells. */
export interface RangeValue {
  kind: 'range';
  rows: number;
  cols: number;
  /** Filled cells as `[rowOffset, colOffset, value]`, in no particular order. */
  entries(): Iterable<[number, number, Value]>;
  at(rowOffset: number, colOffset: number): Value;
}

export interface EvalContext {
  /** Computed value of a cell; `sheet` is a sheet name, or undefined for the formula's own sheet. */
  cell(sheet: string | undefined, row: number, col: number): Value;
  range(
    sheet: string | undefined,
    top: number,
    left: number,
    bottom: number,
    right: number,
  ): RangeValue | FormulaError;
  now(): Date;
  /** A named range's cells, or #NAME? if there's no such name. */
  name?(name: string): RangeValue | FormulaError;
}

export type Argument = Value | RangeValue;

/** An array of values (from `{1,2;3,4}`, ARRAYFORMULA or a function), usable like a range. */
export function arrayValue(rows: Value[][]): RangeValue {
  const cols = rows.length > 0 ? rows[0].length : 0;
  return {
    kind: 'range',
    rows: rows.length,
    cols,
    *entries() {
      for (let r = 0; r < rows.length; r++) {
        for (let c = 0; c < cols; c++) {
          const value = rows[r][c];
          if (value !== null) yield [r, c, value];
        }
      }
    },
    at: (r, c) => rows[r]?.[c] ?? null,
  };
}

/** A range or array's values, row by row. */
export function valuesOf(range: RangeValue): Value[][] {
  return Array.from({ length: range.rows }, (_, r) =>
    Array.from({ length: range.cols }, (_, c) => range.at(r, c)),
  );
}

export function isRange(value: Argument): value is RangeValue {
  return value !== null && typeof value === 'object' && 'kind' in value;
}

/** A range used where one value is expected: its only cell, or #VALUE!. */
export function scalar(value: Argument): Value {
  if (!isRange(value)) return value;
  if (value.rows === 1 && value.cols === 1) return value.at(0, 0);
  return new FormulaError('#VALUE!', 'A range was used where a single value was expected');
}
