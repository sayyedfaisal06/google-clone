import { serialFromDate } from '../format.ts';
import {
  compareValues,
  FormulaError,
  isRange,
  scalar,
  toBoolean,
  toNumber,
  toText,
} from './values.ts';
import type { Argument, EvalContext, Value } from './values.ts';

interface FunctionDefinition {
  min: number;
  max: number;
  call: (args: Argument[], ctx: EvalContext) => Value;
}

const MANY = Infinity;

/**
 * Numbers from function arguments, as aggregate functions read them: in ranges only numbers
 * count (text, booleans and blanks are skipped); direct arguments are converted, so text that
 * isn't a number is #VALUE!. Errors propagate.
 */
function numbers(args: Argument[]): number[] | FormulaError {
  const result: number[] = [];
  for (const arg of args) {
    if (isRange(arg)) {
      for (const [, , value] of arg.entries()) {
        if (value instanceof FormulaError) return value;
        if (typeof value === 'number') result.push(value);
      }
    } else if (arg !== null) {
      const value = toNumber(arg);
      if (value instanceof FormulaError) return value;
      result.push(value);
    }
  }
  return result;
}

/** Applies `fn` to the numbers in `args`. */
function aggregate(fn: (values: number[]) => Value) {
  return (args: Argument[]) => {
    const values = numbers(args);
    return values instanceof FormulaError ? values : fn(values);
  };
}

/** A scalar argument converted with `convert`, or the error it produced. */
function arg<T>(
  value: Argument | undefined,
  convert: (v: Value) => T | FormulaError,
  fallback?: T,
) {
  if (value === undefined && fallback !== undefined) return fallback;
  return convert(scalar(value ?? null));
}

function numberFn(fn: (...values: number[]) => Value, defaults: number[] = []) {
  return (args: Argument[]) => {
    const values: number[] = [];
    for (let i = 0; i < Math.max(args.length, defaults.length); i++) {
      const value = arg(args[i], toNumber, defaults[i]);
      if (value instanceof FormulaError) return value;
      values.push(value);
    }
    return fn(...values);
  };
}

function textFn(fn: (text: string, ...numbers: number[]) => Value, defaults: number[] = []) {
  return (args: Argument[]) => {
    const text = arg(args[0], toText);
    if (text instanceof FormulaError) return text;
    const rest: number[] = [];
    for (let i = 1; i < Math.max(args.length, defaults.length + 1); i++) {
      const value = arg(args[i], toNumber, defaults[i - 1]);
      if (value instanceof FormulaError) return value;
      rest.push(value);
    }
    return fn(text, ...rest);
  };
}

/** Rounds half away from zero to `digits` decimal places (negative digits round to tens etc.). */
function roundTo(value: number, digits: number, mode: 'round' | 'up' | 'down'): number {
  const round = mode === 'round' ? Math.round : mode === 'up' ? Math.ceil : Math.floor;
  const d = Math.trunc(digits);
  const scaled = Number(`${Math.abs(value)}e${d}`);
  return Math.sign(value) * Number(`${round(scaled)}e${-d}`);
}

/** Booleans from AND/OR arguments: ranges contribute their booleans and numbers. */
function booleans(args: Argument[]): boolean[] | FormulaError {
  const result: boolean[] = [];
  for (const a of args) {
    if (isRange(a)) {
      for (const [, , value] of a.entries()) {
        if (value instanceof FormulaError) return value;
        if (typeof value === 'boolean') result.push(value);
        else if (typeof value === 'number') result.push(value !== 0);
      }
    } else if (a !== null) {
      const value = toBoolean(a);
      if (value instanceof FormulaError) return value;
      result.push(value);
    }
  }
  return result.length > 0 ? result : new FormulaError('#VALUE!', 'No logical values');
}

/** A COUNTIF/SUMIF criterion like `">5"`, `"<>x"`, `"a*"` or `3`, as a predicate. */
function criterion(value: Value): (candidate: Value) => boolean {
  if (typeof value !== 'string') return (candidate) => compareValues(candidate, value) === 0;
  const [, operator = '=', operand] = /^(<=|>=|<>|<|>|=)?(.*)$/s.exec(value) ?? [];
  const number = operand.trim() === '' ? null : toNumber(operand);
  if (typeof number === 'number') {
    return (candidate) => {
      if (typeof candidate !== 'number') return operator === '<>';
      return compare(operator, candidate - number);
    };
  }
  if (operator === '=' || operator === '<>') {
    const pattern = new RegExp(
      `^${operand
        .replace(/[.+^${}()|[\]\\]/g, '\\$&')
        .replace(/\*/g, '.*')
        .replace(/\?/g, '.')}$`,
      'i',
    );
    return (candidate) => {
      const text = candidate === null ? '' : String(toText(candidate));
      return pattern.test(text) === (operator === '=');
    };
  }
  return (candidate) =>
    typeof candidate === 'string' && compare(operator, compareValues(candidate, operand));
}

function compare(operator: string, order: number): boolean {
  switch (operator) {
    case '<':
      return order < 0;
    case '>':
      return order > 0;
    case '<=':
      return order <= 0;
    case '>=':
      return order >= 0;
    case '<>':
      return order !== 0;
    default:
      return order === 0;
  }
}

/** Range argument of COUNTIF/SUMIF, or #VALUE! for a non-range. */
function rangeArg(value: Argument) {
  return isRange(value) ? value : new FormulaError('#VALUE!', 'Expected a range, e.g. A1:A10');
}

export const FUNCTIONS: Record<string, FunctionDefinition> = {
  SUM: { min: 1, max: MANY, call: aggregate((v) => v.reduce((a, b) => a + b, 0)) },
  PRODUCT: { min: 1, max: MANY, call: aggregate((v) => v.reduce((a, b) => a * b, 1)) },
  AVERAGE: {
    min: 1,
    max: MANY,
    call: aggregate((v) =>
      v.length === 0
        ? new FormulaError('#DIV/0!', 'AVERAGE of no numbers')
        : v.reduce((a, b) => a + b, 0) / v.length,
    ),
  },
  MIN: { min: 1, max: MANY, call: aggregate((v) => (v.length ? Math.min(...v) : 0)) },
  MAX: { min: 1, max: MANY, call: aggregate((v) => (v.length ? Math.max(...v) : 0)) },
  COUNT: {
    min: 1,
    max: MANY,
    call: (args) => {
      let count = 0;
      for (const a of args) {
        if (isRange(a)) {
          for (const [, , value] of a.entries()) if (typeof value === 'number') count++;
        } else if (
          typeof a === 'number' ||
          (typeof a === 'string' && typeof toNumber(a) === 'number')
        ) {
          count++;
        }
      }
      return count;
    },
  },
  COUNTA: {
    min: 1,
    max: MANY,
    call: (args) => {
      let count = 0;
      for (const a of args) {
        if (isRange(a)) {
          for (const [, , value] of a.entries()) if (value !== null && value !== '') count++;
        } else if (a !== null) count++;
      }
      return count;
    },
  },
  COUNTIF: {
    min: 2,
    max: 2,
    call: (args) => {
      const range = rangeArg(args[0]);
      if (range instanceof FormulaError) return range;
      const matches = criterion(scalar(args[1]));
      let count = 0;
      for (const [, , value] of range.entries()) if (matches(value)) count++;
      // Blank cells match criteria that accept blanks (e.g. "" or "<>x").
      const filled = [...range.entries()].length;
      if (matches(null)) count += range.rows * range.cols - filled;
      return count;
    },
  },
  SUMIF: {
    min: 2,
    max: 3,
    call: (args) => {
      const range = rangeArg(args[0]);
      if (range instanceof FormulaError) return range;
      const sumRange = args[2] === undefined ? range : rangeArg(args[2]);
      if (sumRange instanceof FormulaError) return sumRange;
      const matches = criterion(scalar(args[1]));
      let total = 0;
      for (const [row, col, value] of range.entries()) {
        if (!matches(value)) continue;
        const add = sumRange.at(row, col);
        if (add instanceof FormulaError) return add;
        if (typeof add === 'number') total += add;
      }
      return total;
    },
  },
  ROUND: { min: 1, max: 2, call: numberFn((x, d) => roundTo(x, d, 'round'), [0, 0]) },
  ROUNDUP: { min: 1, max: 2, call: numberFn((x, d) => roundTo(x, d, 'up'), [0, 0]) },
  ROUNDDOWN: { min: 1, max: 2, call: numberFn((x, d) => roundTo(x, d, 'down'), [0, 0]) },
  INT: { min: 1, max: 1, call: numberFn(Math.floor) },
  ABS: { min: 1, max: 1, call: numberFn(Math.abs) },
  SQRT: {
    min: 1,
    max: 1,
    call: numberFn((x) =>
      x < 0 ? new FormulaError('#NUM!', 'SQRT of a negative number') : Math.sqrt(x),
    ),
  },
  POWER: {
    min: 2,
    max: 2,
    call: numberFn((x, y) => {
      const result = x ** y;
      return Number.isFinite(result) ? result : new FormulaError('#NUM!', 'Result is not a number');
    }),
  },
  MOD: {
    min: 2,
    max: 2,
    call: numberFn((x, y) =>
      y === 0 ? new FormulaError('#DIV/0!', 'Division by zero') : x - y * Math.floor(x / y),
    ),
  },
  AND: {
    min: 1,
    max: MANY,
    call: (args) => {
      const values = booleans(args);
      return values instanceof FormulaError ? values : values.every(Boolean);
    },
  },
  OR: {
    min: 1,
    max: MANY,
    call: (args) => {
      const values = booleans(args);
      return values instanceof FormulaError ? values : values.some(Boolean);
    },
  },
  NOT: {
    min: 1,
    max: 1,
    call: (args) => {
      const value = arg(args[0], toBoolean);
      return value instanceof FormulaError ? value : !value;
    },
  },
  TRUE: { min: 0, max: 0, call: () => true },
  FALSE: { min: 0, max: 0, call: () => false },
  LEN: { min: 1, max: 1, call: textFn((text) => text.length) },
  LEFT: {
    min: 1,
    max: 2,
    call: textFn(
      (text, n) => (n < 0 ? new FormulaError('#VALUE!', 'Negative length') : text.slice(0, n)),
      [1],
    ),
  },
  RIGHT: {
    min: 1,
    max: 2,
    call: textFn(
      (text, n) =>
        n < 0 ? new FormulaError('#VALUE!', 'Negative length') : n === 0 ? '' : text.slice(-n),
      [1],
    ),
  },
  MID: {
    min: 3,
    max: 3,
    call: textFn((text, start, n) =>
      start < 1 || n < 0
        ? new FormulaError('#VALUE!', 'Start must be at least 1 and length not negative')
        : text.slice(start - 1, start - 1 + n),
    ),
  },
  UPPER: { min: 1, max: 1, call: textFn((text) => text.toUpperCase()) },
  LOWER: { min: 1, max: 1, call: textFn((text) => text.toLowerCase()) },
  TRIM: { min: 1, max: 1, call: textFn((text) => text.trim().replace(/ {2,}/g, ' ')) },
  CONCATENATE: {
    min: 1,
    max: MANY,
    call: (args) => {
      let result = '';
      for (const a of args) {
        const values = isRange(a)
          ? [...a.entries()]
              .sort(([r1, c1], [r2, c2]) => r1 - r2 || c1 - c2)
              .map(([, , value]) => value)
          : [a];
        for (const value of values) {
          const text = toText(value);
          if (text instanceof FormulaError) return text;
          result += text;
        }
      }
      return result;
    },
  },
  CONCAT: {
    min: 2,
    max: 2,
    call: (args) => {
      const a = arg(args[0], toText);
      if (a instanceof FormulaError) return a;
      const b = arg(args[1], toText);
      return b instanceof FormulaError ? b : a + b;
    },
  },
  TODAY: { min: 0, max: 0, call: (_args, ctx) => Math.floor(serialFromDate(ctx.now())) },
  NOW: { min: 0, max: 0, call: (_args, ctx) => serialFromDate(ctx.now()) },
};
