import { FUNCTIONS } from './functions.ts';
import type { BinaryOperator, Node } from './parse.ts';
import { compareValues, FormulaError, scalar, toBoolean, toNumber, toText } from './values.ts';
import type { Argument, EvalContext, Value } from './values.ts';

export function evaluate(node: Node, ctx: EvalContext): Argument {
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
      return new FormulaError('#NAME?', `Unknown name: ${node.name}`);
    case 'cell':
      return ctx.cell(node.sheet, node.row, node.col);
    case 'range':
      return ctx.range(node.sheet, node.top, node.left, node.bottom, node.right);
    case 'unary': {
      const value = toNumber(scalar(evaluate(node.operand, ctx)));
      if (value instanceof FormulaError) return value;
      return node.operator === '-' ? -value : value;
    }
    case 'percent': {
      const value = toNumber(scalar(evaluate(node.operand, ctx)));
      return value instanceof FormulaError ? value : value / 100;
    }
    case 'binary':
      return binary(
        node.operator,
        scalar(evaluate(node.left, ctx)),
        scalar(evaluate(node.right, ctx)),
      );
    case 'call':
      return call(node.name, node.args, ctx);
  }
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

/** Every function a formula can call (IF and IFERROR are handled in call()), in order. */
export const FUNCTION_NAMES = [...Object.keys(FUNCTIONS), 'IF', 'IFERROR'].sort();

function call(name: string, args: Node[], ctx: EvalContext): Value {
  // IF and IFERROR evaluate only the branch they need.
  if (name === 'IF') {
    if (args.length < 2 || args.length > 3) return wrongArgs(name);
    const condition = toBoolean(scalar(evaluate(args[0], ctx)));
    if (condition instanceof FormulaError) return condition;
    const branch = condition ? args[1] : args[2];
    return branch ? scalar(evaluate(branch, ctx)) : false;
  }
  if (name === 'IFERROR') {
    if (args.length < 1 || args.length > 2) return wrongArgs(name);
    const value = scalar(evaluate(args[0], ctx));
    if (!(value instanceof FormulaError)) return value;
    return args[1] ? scalar(evaluate(args[1], ctx)) : null;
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
        : evaluate(arg, ctx),
    ),
    ctx,
  );
}

function wrongArgs(name: string): FormulaError {
  return new FormulaError('#N/A', `Wrong number of arguments to ${name}`);
}
