import { FormulaSyntaxError, tokenize } from './tokenize.ts';
import type { Token } from './tokenize.ts';
import type { ErrorCode } from './values.ts';

export type BinaryOperator =
  '=' | '<>' | '<' | '>' | '<=' | '>=' | '&' | '+' | '-' | '*' | '/' | '^';

export type Node =
  | { type: 'number'; value: number }
  | { type: 'string'; value: string }
  | { type: 'boolean'; value: boolean }
  | { type: 'error'; code: ErrorCode }
  | { type: 'blank' }
  | { type: 'cell'; sheet?: string; row: number; col: number }
  /** `bottom` is Infinity for whole columns (`A:C`), `right` for whole rows (`1:3`). */
  | { type: 'range'; sheet?: string; top: number; left: number; bottom: number; right: number }
  | { type: 'name'; name: string }
  | { type: 'unary'; operator: '+' | '-'; operand: Node }
  | { type: 'percent'; operand: Node }
  | { type: 'binary'; operator: BinaryOperator; left: Node; right: Node }
  | { type: 'call'; name: string; args: Node[] }
  /** An array literal, `{1, 2; 3, 4}`: rows split by `;`, columns by `,`. */
  | { type: 'array'; rows: Node[][] };

/** Lowest to highest. Unary minus binds tighter than `^`, so -2^2 = 4 (as in Sheets and Excel). */
const PRECEDENCE: Record<BinaryOperator, number> = {
  '=': 1,
  '<>': 1,
  '<': 1,
  '>': 1,
  '<=': 1,
  '>=': 1,
  '&': 2,
  '+': 3,
  '-': 3,
  '*': 4,
  '/': 4,
  '^': 5,
};

/** Parses a formula without its leading `=`. Throws FormulaSyntaxError. */
export function parse(source: string): Node {
  const parser = new Parser(tokenize(source));
  return parser.formula();
}

class Parser {
  readonly #tokens: Token[];
  #pos = 0;

  constructor(tokens: Token[]) {
    this.#tokens = tokens;
  }

  formula(): Node {
    if (this.#tokens.length === 0) throw new FormulaSyntaxError('Empty formula');
    const node = this.#expression(1);
    if (this.#pos < this.#tokens.length) throw new FormulaSyntaxError('Unexpected input');
    return node;
  }

  #peek(): Token | undefined {
    return this.#tokens[this.#pos];
  }

  #expect(type: Token['type']): Token {
    const token = this.#tokens[this.#pos];
    if (token?.type !== type) throw new FormulaSyntaxError(`Expected ${type}`);
    this.#pos++;
    return token;
  }

  #expression(minPrecedence: number): Node {
    let left = this.#unary();
    for (;;) {
      const token = this.#peek();
      if (token?.type !== 'operator' || !(token.value in PRECEDENCE)) return left;
      const operator = token.value as BinaryOperator;
      const precedence = PRECEDENCE[operator];
      if (precedence < minPrecedence) return left;
      this.#pos++;
      // Left-associative, so 2^3^2 = 64 and 8-2-1 = 5.
      const right = this.#expression(precedence + 1);
      left = { type: 'binary', operator, left, right };
    }
  }

  #unary(): Node {
    const token = this.#peek();
    if (token?.type === 'operator' && (token.value === '-' || token.value === '+')) {
      this.#pos++;
      return { type: 'unary', operator: token.value, operand: this.#unary() };
    }
    let node = this.#primary();
    while (this.#peek()?.type === 'operator' && (this.#peek() as { value: string }).value === '%') {
      this.#pos++;
      node = { type: 'percent', operand: node };
    }
    return node;
  }

  #primary(): Node {
    const token = this.#tokens[this.#pos++];
    if (!token) throw new FormulaSyntaxError('Unexpected end of formula');
    switch (token.type) {
      case 'number':
      case 'string':
      case 'boolean':
        return { type: token.type, value: token.value } as Node;
      case 'error':
        return { type: 'error', code: token.code };
      case 'name':
        return { type: 'name', name: token.name };
      case 'rows':
        return {
          type: 'range',
          sheet: token.sheet,
          top: token.top,
          bottom: token.bottom,
          left: 0,
          right: Infinity,
        };
      case 'columns':
        return {
          type: 'range',
          sheet: token.sheet,
          top: 0,
          bottom: Infinity,
          left: token.left,
          right: token.right,
        };
      case 'cell': {
        if (this.#peek()?.type !== ':') {
          return { type: 'cell', sheet: token.sheet, row: token.row, col: token.col };
        }
        this.#pos++;
        const end = this.#expect('cell');
        if (end.type !== 'cell') throw new FormulaSyntaxError('Expected a cell');
        return {
          type: 'range',
          sheet: token.sheet,
          top: Math.min(token.row, end.row),
          bottom: Math.max(token.row, end.row),
          left: Math.min(token.col, end.col),
          right: Math.max(token.col, end.col),
        };
      }
      case 'function': {
        this.#expect('(');
        const args: Node[] = [];
        if (this.#peek()?.type === ')') {
          this.#pos++;
          return { type: 'call', name: token.name.toUpperCase(), args };
        }
        for (;;) {
          const next = this.#peek()?.type;
          args.push(next === ',' || next === ')' ? { type: 'blank' } : this.#expression(1));
          const separator = this.#tokens[this.#pos++];
          if (separator?.type === ')') break;
          if (separator?.type !== ',') throw new FormulaSyntaxError('Expected , or )');
        }
        return { type: 'call', name: token.name.toUpperCase(), args };
      }
      case '(': {
        const node = this.#expression(1);
        this.#expect(')');
        return node;
      }
      case '{': {
        const rows: Node[][] = [[]];
        for (;;) {
          rows[rows.length - 1].push(this.#expression(1));
          const separator = this.#tokens[this.#pos++];
          if (separator?.type === '}') break;
          if (separator?.type === ';') rows.push([]);
          else if (separator?.type !== ',') throw new FormulaSyntaxError('Expected , ; or }');
        }
        if (rows.some((row) => row.length !== rows[0].length)) {
          throw new FormulaSyntaxError('Array rows must be the same length');
        }
        return { type: 'array', rows };
      }
      default:
        throw new FormulaSyntaxError(`Unexpected ${token.type}`);
    }
  }
}
