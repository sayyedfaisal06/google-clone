import { MAX_COLUMNS, MAX_ROWS } from '../constants.ts';
import { columnLabel } from '../labels.ts';
import { tokenize } from './tokenize.ts';

/**
 * Formula text with its relative references moved by `dRow`/`dCol`, as when a formula is copied,
 * pasted or filled. `$`-anchored parts stay put; references pushed off the sheet become #REF!.
 */
export function shiftFormula(text: string, dRow: number, dCol: number): string {
  if ((dRow === 0 && dCol === 0) || !text.startsWith('=')) return text;
  const source = text.slice(1);
  let tokens;
  try {
    tokens = tokenize(source);
  } catch {
    return text;
  }

  let result = '';
  let copied = 0;
  for (const token of tokens) {
    let replacement: string | null = null;
    if (token.type === 'cell') {
      const row = token.rowAbsolute ? token.row : token.row + dRow;
      const col = token.colAbsolute ? token.col : token.col + dCol;
      replacement =
        row < 0 || row >= MAX_ROWS || col < 0 || col >= MAX_COLUMNS
          ? '#REF!'
          : source.slice(token.start, token.refStart) +
            cellReference(row, col, token.rowAbsolute, token.colAbsolute);
    } else if (token.type === 'columns') {
      const left = token.leftAbsolute ? token.left : token.left + dCol;
      const right = token.rightAbsolute ? token.right : token.right + dCol;
      replacement =
        left < 0 || right >= MAX_COLUMNS
          ? '#REF!'
          : `${source.slice(token.start, token.refStart)}${token.leftAbsolute ? '$' : ''}${columnLabel(left)}:${token.rightAbsolute ? '$' : ''}${columnLabel(right)}`;
    }
    if (replacement === null) continue;
    result += source.slice(copied, token.start) + replacement;
    copied = token.end;
  }
  return `=${result}${source.slice(copied)}`;
}

export function cellReference(
  row: number,
  col: number,
  rowAbsolute = false,
  colAbsolute = false,
): string {
  return `${colAbsolute ? '$' : ''}${columnLabel(col)}${rowAbsolute ? '$' : ''}${row + 1}`;
}
