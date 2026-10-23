import { FUNCTIONS } from './functions.ts';
import type { BinaryOperator, Node } from './parse.ts';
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
import type { Argument, EvalContext, Value } from './values.ts';

/** Most cells an array result may have. */
const MAX_ARRAY_CELLS = 200_000;

/**
 * Evaluates a node. Ranges stay ranges (functions take them, and a formula whose result is one
 * spills it into the cells around it). In `array` mode (inside ARRAYFORMULA), operators, IF and
 * IFERROR work value by value on ranges, as in Sheets.
 */
export function evaluate(node: Node, ctx: EvalContext, array = false): Argument {
  switch (node.type) {
    case 'number':
    case 'string':
    case 'boolean':
      return node.value;
    case 'error':
      return new FormulaError(node.code);
    case 'blank':
      return null;
    case 'name':
      return ctx.name?.(node.name) ?? new FormulaError('#NAME?', `Unknown name: ${node.name}`);
    case 'cell':
      return ctx.cell(node.sheet, node.row, node.col);
    case 'range':
      return ctx.range(node.sheet, node.top, node.left, node.bottom, node.right);
    case 'array':
      return arrayValue(node.rows.map((row) => row.map((cell) => scalar(evaluate(cell, ctx)))));
    case 'unary':
      return zip([evaluate(node.operand, ctx, array)], array, (operand) => {
        const value = toNumber(operand);
        if (value instanceof FormulaError) return value;
        return node.operator === '-' ? -value : value;
      });
    case 'percent':
      return zip([evaluate(node.operand, ctx, array)], array, (operand) => {
        const value = toNumber(operand);
        return value instanceof FormulaError ? value : value / 100;
      });
    case 'binary':
      return zip(
        [evaluate(node.left, ctx, array), evaluate(node.right, ctx, array)],
        array,
        (left, right) => binary(node.operator, left, right),
      );
    case 'call':
      return call(node.name, node.args, ctx, array);
  }
}

/**
 * Applies `fn` to the arguments' values. Outside array mode each argument must be one value (a
 * range of several is #VALUE!). In array mode ranges go value by value; a single value, or a range
 * one row or column wide, is repeated to match the others (as Sheets broadcasts).
 */
function zip(args: Argument[], array: boolean, fn: (...values: Value[]) => Value): Argument {
  if (!array || !args.some(isRange)) return fn(...args.map(scalar));
  const ranges = args.map((arg) => (isRange(arg) ? arg : arrayValue([[arg]])));
  const rows = Math.max(...ranges.map((range) => range.rows));
  const cols = Math.max(...ranges.map((range) => range.cols));
  if (ranges.some((r) => (r.rows !== rows && r.rows !== 1) || (r.cols !== cols && r.cols !== 1))) {
    return new FormulaError('#VALUE!', 'Array arguments are of different sizes');
  }
  if (rows * cols > MAX_ARRAY_CELLS) return new FormulaError('#VALUE!', 'Array result too large');
  return arrayValue(
    Array.from({ length: rows }, (_, r) =>
      Array.from({ length: cols }, (_, c) =>
        fn(...ranges.map((range) => range.at(range.rows === 1 ? 0 : r, range.cols === 1 ? 0 : c))),
      ),
    ),
  );
}

function binary(operator: BinaryOperator, left: Value, right: Value): Value {
  if (left instanceof FormulaError) return left;
  if (right instanceof FormulaError) return right;

  if (operator === '&') {
    return (toText(left) as string) + (toText(right) as string);
  }
  if (['=', '<>', '<', '>', '<=', '>='].includes(operator)) {
    const order = compareValues(left, right);
    switch (operator) {
      case '=':
        return order === 0;
      case '<>':
        return order !== 0;
      case '<':
        return order < 0;
      case '>':
        return order > 0;
      case '<=':
        return order <= 0;
      default:
        return order >= 0;
    }
  }

  const a = toNumber(left);
  if (a instanceof FormulaError) return a;
  const b = toNumber(right);
  if (b instanceof FormulaError) return b;
  switch (operator) {
    case '+':
      return a + b;
    case '-':
      return a - b;
    case '*':
      return a * b;
    case '/':
      return b === 0 ? new FormulaError('#DIV/0!', 'Division by zero') : a / b;
    default: {
      const result = a ** b;
      return Number.isFinite(result) ? result : new FormulaError('#NUM!', 'Result is not a number');
    }
  }
}

/** Functions evaluated in call() itself, because they only evaluate the arguments they need. */
const LAZY_FUNCTIONS = ['ARRAYFORMULA', 'IF', 'IFERROR', 'IFS'];

/** Every function a formula can call, in order. */
export const FUNCTION_NAMES = [...Object.keys(FUNCTIONS), ...LAZY_FUNCTIONS].sort();

function call(name: string, args: Node[], ctx: EvalContext, array: boolean): Argument {
  switch (name) {
    case 'ARRAYFORMULA':
      return args.length === 1 ? evaluate(args[0], ctx, true) : wrongArgs(name);
    case 'IF': {
      if (args.length < 2 || args.length > 3) return wrongArgs(name);
      const condition = evaluate(args[0], ctx, array);
      if (array && isRange(condition)) {
        const otherwise = args[2] ? evaluate(args[2], ctx, true) : false;
        return zip([condition, evaluate(args[1], ctx, true), otherwise], true, (test, yes, no) => {
          const pass = toBoolean(test);
          return pass instanceof FormulaError ? pass : pass ? yes : no;
        });
      }
      const pass = toBoolean(scalar(condition));
      if (pass instanceof FormulaError) return pass;
      const branch = pass ? args[1] : args[2];
      return branch ? evaluate(branch, ctx, array) : false;
    }
    case 'IFERROR': {
      if (args.length < 1 || args.length > 2) return wrongArgs(name);
      const value = evaluate(args[0], ctx, array);
      if (array && isRange(value)) {
        const fallback = args[1] ? evaluate(args[1], ctx, true) : null;
        return zip([value, fallback], true, (v, f) => (v instanceof FormulaError ? f : v));
      }
      if (!(value instanceof FormulaError)) return value;
      return args[1] ? evaluate(args[1], ctx, array) : null;
    }
    case 'IFS': {
      if (args.length < 2 || args.length % 2 !== 0) return wrongArgs(name);
      for (let i = 0; i < args.length; i += 2) {
        const pass = toBoolean(scalar(evaluate(args[i], ctx)));
        if (pass instanceof FormulaError) return pass;
        if (pass) return evaluate(args[i + 1], ctx, array);
      }
      return new FormulaError('#N/A', 'No condition was true');
    }
  }

  const fn = FUNCTIONS[name];
  if (!fn) return new FormulaError('#NAME?', `Unknown function: ${name}`);
  if (args.length < fn.min || args.length > fn.max) return wrongArgs(name);
  // A cell reference argument acts as a one-cell range, so e.g. SUM(A1) ignores text in A1 (as in
  // Sheets) while SUM("a") is an error. Functions that need one value unwrap it with scalar().
  return fn.call(
    args.map((arg) =>
      arg.type === 'cell'
        ? ctx.range(arg.sheet, arg.row, arg.col, arg.row, arg.col)
        : evaluate(arg, ctx, array),
    ),
    ctx,
  );
}

function wrongArgs(name: string): FormulaError {
  return new FormulaError('#N/A', `Wrong number of arguments to ${name}`);
}
