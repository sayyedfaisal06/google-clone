import { dateToSerial, serialFromDate, serialToDate } from '../format.ts';
import { parseInput } from '../input.ts';
import { textFormat } from './text-format.ts';
import {
  arrayValue,
  compareValues,
  FormulaError,
  isRange,
  scalar,
  toBoolean,
  toNumber,
  toText,
} from './values.ts';
import type { Argument, EvalContext, RangeValue, Value } from './values.ts';

interface FunctionDefinition {
  min: number;
  max: number;
  /** A value, or an array (which spills when it's a formula's result). */
  call: (args: Argument[], ctx: EvalContext) => Argument;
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

/** A range argument, or a single value as a one-cell array. */
function asRange(value: Argument): RangeValue {
  return isRange(value) ? value : arrayValue([[value]]);
}

/** The part of a range `rows` × `cols` from (`top`, `left`), read through it lazily. */
function subRange(
  range: RangeValue,
  top: number,
  left: number,
  rows: number,
  cols: number,
): RangeValue {
  return {
    kind: 'range',
    rows,
    cols,
    *entries() {
      for (const [r, c, value] of range.entries()) {
        if (r >= top && r < top + rows && c >= left && c < left + cols)
          yield [r - top, c - left, value];
      }
    },
    at: (r, c) => range.at(top + r, left + c),
  };
}

/** A one-row or one-column range's values in order, or #VALUE! for a block. */
function line(range: RangeValue): Value[] | FormulaError {
  if (range.rows !== 1 && range.cols !== 1) {
    return new FormulaError('#VALUE!', 'Expected a single row or column');
  }
  const length = Math.max(range.rows, range.cols);
  return Array.from({ length }, (_, i) => (range.rows === 1 ? range.at(0, i) : range.at(i, 0)));
}

/** Text, number or boolean: values of different kinds never match in lookups. */
function kind(value: Value): number {
  return typeof value === 'number' ? 0 : typeof value === 'string' ? 1 : 2;
}

/**
 * Whether a lookup value equals the key: text ignoring case, and with `wildcards`, `*` and `?` in
 * a text key matching any text / one character. Blank cells never match.
 */
function lookupMatcher(key: Value, wildcards: boolean): (candidate: Value) => boolean {
  if (wildcards && typeof key === 'string' && /[*?]/.test(key)) {
    const pattern = new RegExp(
      `^${key
        .replace(/[.+^${}()|[\]\\]/g, '\\$&')
        .replace(/\*/g, '.*')
        .replace(/\?/g, '.')}$`,
      'i',
    );
    return (candidate) => typeof candidate === 'string' && pattern.test(candidate);
  }
  return (candidate) =>
    candidate !== null && kind(candidate) === kind(key) && compareValues(candidate, key) === 0;
}

/**
 * In values sorted ascending (or `descending`), the index of the last that is ≤ the key (≥ when
 * descending), as Sheets' sorted lookups find it; -1 if none.
 */
function sortedIndex(values: Value[], key: Value, descending = false): number {
  let found = -1;
  for (let i = 0; i < values.length; i++) {
    const value = values[i];
    if (value === null || kind(value) !== kind(key)) continue;
    const order = compareValues(value, key);
    if (descending ? order < 0 : order > 0) break;
    found = i;
  }
  return found;
}

/** The criteria pairs of SUMIFS/COUNTIFS/AVERAGEIFS, checked to be the same size as `shape`. */
function criteriaPairs(
  args: Argument[],
  shape: RangeValue | null,
): { range: RangeValue; matches: (value: Value) => boolean }[] | FormulaError {
  const pairs = [];
  for (let i = 0; i < args.length; i += 2) {
    const range = rangeArg(args[i]);
    if (range instanceof FormulaError) return range;
    const size = shape ?? pairs[0]?.range ?? range;
    if (range.rows !== size.rows || range.cols !== size.cols) {
      return new FormulaError('#VALUE!', 'Criteria ranges must be the same size');
    }
    pairs.push({ range, matches: criterion(scalar(args[i + 1])) });
  }
  return pairs;
}

/** Cells (row, col offsets) where every criterion matches. */
function* matchingCells(
  pairs: { range: RangeValue; matches: (value: Value) => boolean }[],
): Generator<[number, number]> {
  const { rows, cols } = pairs[0].range;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (pairs.every(({ range, matches }) => matches(range.at(r, c)))) yield [r, c];
    }
  }
}

/** A date argument as a serial number: a number, or text that reads as a date. */
function dateArg(value: Argument): number | FormulaError {
  const v = scalar(value);
  if (typeof v === 'string') {
    const parsed = parseInput(v).value;
    return typeof parsed === 'number'
      ? parsed
      : new FormulaError('#VALUE!', `"${v}" can't be read as a date`);
  }
  return toNumber(v);
}

function datePart(part: (date: Date) => number) {
  return (args: Argument[]) => {
    const serial = dateArg(args[0]);
    if (serial instanceof FormulaError) return serial;
    if (serial < 0) return new FormulaError('#NUM!', 'Dates before 1899-12-30 are not supported');
    return part(serialToDate(serial));
  };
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
  // The cell shows the label (or the address) and links to the address (see FormulaEngine.link).
  HYPERLINK: {
    min: 1,
    max: 2,
    call: (args) => {
      const url = arg(args[0], toText);
      if (url instanceof FormulaError || args.length < 2) return url;
      return scalar(args[1]);
    },
  },
  VLOOKUP: {
    min: 3,
    max: 4,
    call: (args) => lookup(args, 'vertical'),
  },
  HLOOKUP: {
    min: 3,
    max: 4,
    call: (args) => lookup(args, 'horizontal'),
  },
  MATCH: {
    min: 2,
    max: 3,
    call: (args) => {
      const key = scalar(args[0]);
      const values = line(asRange(args[1]));
      if (values instanceof FormulaError) return values;
      const type = arg(args[2], toNumber, 1);
      if (type instanceof FormulaError) return type;
      const index =
        type === 0
          ? values.findIndex(lookupMatcher(key, true))
          : sortedIndex(values, key, type < 0);
      return index === -1 ? new FormulaError('#N/A', 'No match') : index + 1;
    },
  },
  INDEX: {
    min: 1,
    max: 3,
    call: (args) => {
      const range = asRange(args[0]);
      const row = arg(args[1], toNumber, 0);
      if (row instanceof FormulaError) return row;
      const col = arg(args[2], toNumber, 0);
      if (col instanceof FormulaError) return col;
      const [r, c] = [Math.trunc(row), Math.trunc(col)];
      if (r < 0 || c < 0 || r > range.rows || c > range.cols) {
        return new FormulaError('#REF!', 'Row or column outside the range');
      }
      // 0 means the whole row or column, which may spill.
      return subRange(
        range,
        r === 0 ? 0 : r - 1,
        c === 0 ? 0 : c - 1,
        r === 0 ? range.rows : 1,
        c === 0 ? range.cols : 1,
      );
    },
  },
  XLOOKUP: {
    min: 3,
    max: 6,
    call: (args) => {
      const key = scalar(args[0]);
      const lookupRange = asRange(args[1]);
      const values = line(lookupRange);
      if (values instanceof FormulaError) return values;
      const result = asRange(args[2]);
      const vertical = lookupRange.cols === 1 && lookupRange.rows > 1;
      if ((vertical ? result.rows : result.cols) !== values.length) {
        return new FormulaError('#VALUE!', 'The lookup and result ranges must be the same length');
      }
      const mode = arg(args[4], toNumber, 0);
      if (mode instanceof FormulaError) return mode;
      const search = arg(args[5], toNumber, 1);
      if (search instanceof FormulaError) return search;
      const order = Array.from({ length: values.length }, (_, i) => i);
      if (search < 0) order.reverse();
      const exact = lookupMatcher(key, mode === 2);
      let index = order.find((i) => exact(values[i])) ?? -1;
      if (index === -1 && (mode === -1 || mode === 1)) {
        // The next smaller (or larger) value.
        for (const i of order) {
          const value = values[i];
          if (value === null || kind(value) !== kind(key)) continue;
          const side = compareValues(value, key);
          if (mode === -1 ? side >= 0 : side <= 0) continue;
          if (index === -1 || compareValues(value, values[index]) * mode < 0) index = i;
        }
      }
      if (index === -1) {
        return args[3] !== undefined && args[3] !== null
          ? args[3]
          : new FormulaError('#N/A', 'No match');
      }
      return vertical
        ? subRange(result, index, 0, 1, result.cols)
        : subRange(result, 0, index, result.rows, 1);
    },
  },
  SUMIFS: {
    min: 3,
    max: MANY,
    call: (args) => {
      if (args.length % 2 === 0) return new FormulaError('#N/A', 'Criteria come in pairs');
      const sumRange = rangeArg(args[0]);
      if (sumRange instanceof FormulaError) return sumRange;
      const pairs = criteriaPairs(args.slice(1), sumRange);
      if (pairs instanceof FormulaError) return pairs;
      let total = 0;
      for (const [r, c] of matchingCells(pairs)) {
        const value = sumRange.at(r, c);
        if (value instanceof FormulaError) return value;
        if (typeof value === 'number') total += value;
      }
      return total;
    },
  },
  COUNTIFS: {
    min: 2,
    max: MANY,
    call: (args) => {
      if (args.length % 2 !== 0) return new FormulaError('#N/A', 'Criteria come in pairs');
      const pairs = criteriaPairs(args, null);
      if (pairs instanceof FormulaError) return pairs;
      let count = 0;
      for (const _ of matchingCells(pairs)) count++;
      return count;
    },
  },
  AVERAGEIF: {
    min: 2,
    max: 3,
    call: (args) => {
      const range = rangeArg(args[0]);
      if (range instanceof FormulaError) return range;
      const averageRange = args[2] === undefined ? range : rangeArg(args[2]);
      if (averageRange instanceof FormulaError) return averageRange;
      return average(matchingCells([{ range, matches: criterion(scalar(args[1])) }]), averageRange);
    },
  },
  AVERAGEIFS: {
    min: 3,
    max: MANY,
    call: (args) => {
      if (args.length % 2 === 0) return new FormulaError('#N/A', 'Criteria come in pairs');
      const averageRange = rangeArg(args[0]);
      if (averageRange instanceof FormulaError) return averageRange;
      const pairs = criteriaPairs(args.slice(1), averageRange);
      if (pairs instanceof FormulaError) return pairs;
      return average(matchingCells(pairs), averageRange);
    },
  },
  DATE: {
    min: 3,
    max: 3,
    call: numberFn((year, month, day) => {
      // Years 0–1899 count from 1900, as in Sheets.
      const y = Math.trunc(year) < 1900 ? Math.trunc(year) + 1900 : Math.trunc(year);
      const serial = Math.floor(dateToSerial(y, Math.trunc(month), Math.trunc(day)));
      return serial < 0 ? new FormulaError('#NUM!', 'Date before 1899-12-30') : serial;
    }),
  },
  YEAR: { min: 1, max: 1, call: datePart((date) => date.getUTCFullYear()) },
  MONTH: { min: 1, max: 1, call: datePart((date) => date.getUTCMonth() + 1) },
  DAY: { min: 1, max: 1, call: datePart((date) => date.getUTCDate()) },
  TEXT: {
    min: 2,
    max: 2,
    call: (args) => {
      const value = scalar(args[0]);
      if (value instanceof FormulaError) return value;
      const pattern = arg(args[1], toText);
      if (pattern instanceof FormulaError) return pattern;
      const n = typeof value === 'string' ? toNumber(value) : toNumber(value);
      // Text that isn't a number comes back unchanged.
      return n instanceof FormulaError ? String(value) : textFormat(n, pattern);
    },
  },
  VALUE: {
    min: 1,
    max: 1,
    call: (args) => {
      const value = scalar(args[0]);
      if (value instanceof FormulaError || typeof value === 'number') return value;
      if (value === null) return 0;
      const parsed = parseInput(String(toText(value))).value;
      return typeof parsed === 'number'
        ? parsed
        : new FormulaError('#VALUE!', `"${String(value)}" can't be read as a number`);
    },
  },
  SUBSTITUTE: {
    min: 3,
    max: 4,
    call: (args) => {
      const [text, search, replacement] = [0, 1, 2].map((i) => arg(args[i], toText));
      if (text instanceof FormulaError) return text;
      if (search instanceof FormulaError) return search;
      if (replacement instanceof FormulaError) return replacement;
      if (search === '') return text;
      if (args[3] === undefined) return text.split(search).join(replacement);
      const occurrence = arg(args[3], toNumber);
      if (occurrence instanceof FormulaError) return occurrence;
      if (occurrence < 1) return new FormulaError('#VALUE!', 'Occurrence must be at least 1');
      let at = -1;
      for (let n = 0; n < Math.trunc(occurrence); n++) {
        at = text.indexOf(search, at + 1);
        if (at === -1) return text;
      }
      return text.slice(0, at) + replacement + text.slice(at + search.length);
    },
  },
  SPLIT: {
    min: 2,
    max: 4,
    call: (args) => {
      const text = arg(args[0], toText);
      if (text instanceof FormulaError) return text;
      const delimiter = arg(args[1], toText);
      if (delimiter instanceof FormulaError) return delimiter;
      const each = arg(args[2], toBoolean, true);
      if (each instanceof FormulaError) return each;
      const removeEmpty = arg(args[3], toBoolean, true);
      if (removeEmpty instanceof FormulaError) return removeEmpty;
      if (delimiter === '') return new FormulaError('#VALUE!', 'The delimiter is empty');
      const pattern = each ? new RegExp(`[${delimiter.replace(/[\]\\^-]/g, '\\$&')}]`) : delimiter;
      let parts = text.split(pattern);
      if (removeEmpty) parts = parts.filter((part) => part !== '');
      if (parts.length === 0) return new FormulaError('#VALUE!', 'Nothing to split');
      // Parts that are numbers become numbers, as in Sheets.
      return arrayValue([
        parts.map((part) => {
          const n = toNumber(part);
          return part.trim() !== '' && typeof n === 'number' ? n : part;
        }),
      ]);
    },
  },
  NOW: { min: 0, max: 0, call: (_args, ctx) => serialFromDate(ctx.now()) },
};

/** VLOOKUP / HLOOKUP: find the key in the first column (row) and return the index-th one's value. */
function lookup(args: Argument[], direction: 'vertical' | 'horizontal'): Value {
  const key = scalar(args[0]);
  if (key instanceof FormulaError) return key;
  const range = rangeArg(args[1]);
  if (range instanceof FormulaError) return range;
  const index = arg(args[2], toNumber);
  if (index instanceof FormulaError) return index;
  const sorted = arg(args[3], toBoolean, true);
  if (sorted instanceof FormulaError) return sorted;
  const vertical = direction === 'vertical';
  const offset = Math.trunc(index) - 1;
  if (offset < 0) return new FormulaError('#VALUE!', 'The index must be at least 1');
  if (offset >= (vertical ? range.cols : range.rows)) {
    return new FormulaError('#REF!', 'The index is outside the range');
  }
  const keys = vertical
    ? Array.from({ length: range.rows }, (_, r) => range.at(r, 0))
    : Array.from({ length: range.cols }, (_, c) => range.at(0, c));
  const found = sorted ? sortedIndex(keys, key) : keys.findIndex(lookupMatcher(key, true));
  if (found === -1) return new FormulaError('#N/A', 'No match');
  return vertical ? range.at(found, offset) : range.at(offset, found);
}

/** The average of the numbers at `cells` in `range`. */
function average(cells: Iterable<[number, number]>, range: RangeValue): Value {
  let total = 0;
  let count = 0;
  for (const [r, c] of cells) {
    const value = range.at(r, c);
    if (value instanceof FormulaError) return value;
    if (typeof value !== 'number') continue;
    total += value;
    count++;
  }
  return count === 0 ? new FormulaError('#DIV/0!', 'No numbers matched') : total / count;
}
