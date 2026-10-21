import { MAX_COLUMNS, MAX_ROWS } from '../constants.ts';
import type { ErrorCode } from './values.ts';

interface Span {
  start: number;
  end: number;
}

/** A cell or column reference. `refStart` is where the reference begins after any `Sheet!` prefix. */
interface ReferenceToken extends Span {
  sheet?: string;
  refStart: number;
}

export type Token =
  | (Span & { type: 'number'; value: number })
  | (Span & { type: 'string'; value: string })
  | (Span & { type: 'boolean'; value: boolean })
  | (Span & { type: 'error'; code: ErrorCode })
  | (ReferenceToken & {
      type: 'cell';
      row: number;
      col: number;
      rowAbsolute: boolean;
      colAbsolute: boolean;
    })
  | (ReferenceToken & {
      type: 'rows';
      top: number;
      bottom: number;
      topAbsolute: boolean;
      bottomAbsolute: boolean;
    })
  | (ReferenceToken & {
      type: 'columns';
      left: number;
      right: number;
      leftAbsolute: boolean;
      rightAbsolute: boolean;
    })
  | (Span & { type: 'function'; name: string })
  | (Span & { type: 'name'; name: string })
  | (Span & { type: 'operator'; value: string })
  | (Span & { type: '(' | ')' | ',' | ':' | '{' | '}' | ';' });

export class FormulaSyntaxError extends Error {}

const SPACE = /\s+/y;
const NUMBER = /(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/y;
const STRING = /"((?:[^"]|"")*)"/y;
const ERROR = /#(DIV\/0!|N\/A|NAME\?|NULL!|NUM!|REF!|VALUE!|ERROR!)/iy;
const SHEET = /(?:'((?:[^']|'')+)'|([A-Za-z_][A-Za-z0-9_.]*))!/y;
const COLUMNS = /(\$?)([A-Za-z]{1,3}):(\$?)([A-Za-z]{1,3})(?![A-Za-z0-9_.(])/y;
const ROWS = /(\$?)(\d+):(\$?)(\d+)(?![\w.:(])/y;
const CELL = /(\$?)([A-Za-z]{1,3})(\$?)(\d+)(?![A-Za-z0-9_.(])/y;
const IDENTIFIER = /[A-Za-z_][A-Za-z0-9_.]*/y;
const OPERATOR = /<=|>=|<>|[-+*/^&=<>%]/y;

/** Zero-based index of a column name: A → 0, Z → 25, AA → 26. */
export function columnIndex(letters: string): number {
  let index = 0;
  for (const char of letters.toUpperCase()) index = index * 26 + (char.charCodeAt(0) - 64);
  return index - 1;
}

/**
 * Splits formula source (the text after `=`) into tokens. With `partial`, stops at the first thing
 * it can't read and returns the tokens before it, for a formula that is still being typed.
 */
export function tokenize(source: string, partial = false): Token[] {
  const tokens: Token[] = [];
  let pos = 0;
  const at = (pattern: RegExp) => {
    pattern.lastIndex = pos;
    return pattern.exec(source);
  };

  /** A cell or column reference at `pos`, optionally after a `Sheet!` prefix. */
  const reference = (start: number, sheet?: string): Token | null => {
    const refStart = pos;
    let match = at(ROWS);
    if (match) {
      const top = Number(match[2]) - 1;
      const bottom = Number(match[4]) - 1;
      if (top >= 0 && bottom >= 0 && top < MAX_ROWS && bottom < MAX_ROWS) {
        pos = ROWS.lastIndex;
        return {
          type: 'rows',
          sheet,
          top: Math.min(top, bottom),
          bottom: Math.max(top, bottom),
          topAbsolute: match[1] === '$',
          bottomAbsolute: match[3] === '$',
          start,
          refStart,
          end: pos,
        };
      }
    }
    match = at(COLUMNS);
    if (match) {
      const left = columnIndex(match[2]);
      const right = columnIndex(match[4]);
      if (left < MAX_COLUMNS && right < MAX_COLUMNS) {
        pos = COLUMNS.lastIndex;
        return {
          type: 'columns',
          sheet,
          left: Math.min(left, right),
          right: Math.max(left, right),
          leftAbsolute: match[1] === '$',
          rightAbsolute: match[3] === '$',
          start,
          refStart,
          end: pos,
        };
      }
    }
    match = at(CELL);
    if (match) {
      const col = columnIndex(match[2]);
      const row = Number(match[4]) - 1;
      if (col < MAX_COLUMNS && row >= 0 && row < MAX_ROWS) {
        pos = CELL.lastIndex;
        return {
          type: 'cell',
          sheet,
          row,
          col,
          colAbsolute: match[1] === '$',
          rowAbsolute: match[3] === '$',
          start,
          refStart,
          end: pos,
        };
      }
    }
    return null;
  };

  while (pos < source.length) {
    if (at(SPACE)) {
      pos = SPACE.lastIndex;
      continue;
    }
    const start = pos;
    let match: RegExpExecArray | null;

    // Whole rows (`1:3`) before numbers, which would take the `1`.
    const rows = /^\$?\d/.test(source.slice(pos, pos + 2)) ? reference(start) : null;
    if (rows) {
      tokens.push(rows);
    } else if ((match = at(STRING))) {
      pos = STRING.lastIndex;
      tokens.push({ type: 'string', value: match[1].replace(/""/g, '"'), start, end: pos });
    } else if ((match = at(NUMBER))) {
      pos = NUMBER.lastIndex;
      tokens.push({ type: 'number', value: Number(match[0]), start, end: pos });
    } else if ((match = at(ERROR))) {
      pos = ERROR.lastIndex;
      tokens.push({
        type: 'error',
        code: `#${match[1].toUpperCase()}` as ErrorCode,
        start,
        end: pos,
      });
    } else if ((match = at(SHEET))) {
      pos = SHEET.lastIndex;
      const sheet = match[1]?.replace(/''/g, "'") ?? match[2];
      const token = reference(start, sheet);
      if (!token) {
        if (partial) break;
        throw new FormulaSyntaxError(`Expected a reference after ${match[0]}`);
      }
      tokens.push(token);
    } else {
      const token = reference(start);
      if (token) {
        tokens.push(token);
      } else if ((match = at(IDENTIFIER))) {
        pos = IDENTIFIER.lastIndex;
        const name = match[0];
        SPACE.lastIndex = pos;
        const after = SPACE.exec(source) ? SPACE.lastIndex : pos;
        if (source[after] === '(') tokens.push({ type: 'function', name, start, end: pos });
        else if (/^(true|false)$/i.test(name)) {
          tokens.push({ type: 'boolean', value: name.toUpperCase() === 'TRUE', start, end: pos });
        } else tokens.push({ type: 'name', name, start, end: pos });
      } else if ((match = at(OPERATOR))) {
        pos = OPERATOR.lastIndex;
        tokens.push({ type: 'operator', value: match[0], start, end: pos });
      } else if ('(),:{};'.includes(source[pos])) {
        pos++;
        tokens.push({
          type: source[start] as '(' | ')' | ',' | ':' | '{' | '}' | ';',
          start,
          end: pos,
        });
      } else {
        if (partial) break;
        throw new FormulaSyntaxError(`Unexpected "${source[pos]}"`);
      }
    }
  }
  return tokens;
}
