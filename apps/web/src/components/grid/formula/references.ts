import { MAX_COLUMNS, MAX_ROWS } from '../constants.ts';
import { columnLabel } from '../labels.ts';
import type { Axis } from '../model.ts';
import { mapSpan } from '../structure.ts';
import type { LineMap } from '../structure.ts';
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
    } else if (token.type === 'rows') {
      const top = token.topAbsolute ? token.top : token.top + dRow;
      const bottom = token.bottomAbsolute ? token.bottom : token.bottom + dRow;
      replacement =
        top < 0 || bottom >= MAX_ROWS
          ? '#REF!'
          : source.slice(token.start, token.refStart) + rowsReference(top, bottom, token);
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

/**
 * Formula text after rows or columns of sheet `target` were inserted, deleted or moved (`map` gives
 * each line's new place). The formula is on sheet `own`; references without a sheet name are to
 * it. References follow their cells; one to a deleted cell becomes #REF!, and a range keeps the
 * part of it that survives (as in Sheets). `$` doesn't pin references here.
 */
export function remapFormula(
  text: string,
  own: string,
  target: string,
  axis: Axis,
  map: LineMap,
): string {
  if (!text.startsWith('=')) return text;
  const source = text.slice(1);
  let tokens;
  try {
    tokens = tokenize(source);
  } catch {
    return text;
  }
  const isTarget = (sheet: string | undefined) =>
    (sheet ?? own).toLowerCase() === target.toLowerCase();

  let result = '';
  let copied = 0;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    let replacement: string | null = null;
    let end = token.end;
    if (token.type === 'cell') {
      const prefix = source.slice(token.start, token.refStart);
      const next = tokens[i + 2];
      const isRange = tokens[i + 1]?.type === ':' && next?.type === 'cell' && !next.sheet;
      if (!isTarget(token.sheet)) {
        // A range's second end has no sheet name of its own; skip it with the first.
        if (isRange) i += 2;
        continue;
      }
      if (isRange && next.type === 'cell') {
        // A range: its ends move together along `axis`.
        const [start, stop] = axis === 'rows' ? [token.row, next.row] : [token.col, next.col];
        const span = mapSpan(map, Math.min(start, stop), Math.max(start, stop));
        if (!span) {
          replacement = '#REF!';
        } else {
          const at = (cell: typeof token, line: number) =>
            axis === 'rows'
              ? cellReference(line, cell.col, cell.rowAbsolute, cell.colAbsolute)
              : cellReference(cell.row, line, cell.rowAbsolute, cell.colAbsolute);
          const [first, last] = start <= stop ? span : [span[1], span[0]];
          replacement = `${prefix}${at(token, first)}:${at(next, last)}`;
        }
        end = next.end;
        i += 2;
      } else {
        const moved = map(axis === 'rows' ? token.row : token.col);
        replacement =
          moved === null
            ? '#REF!'
            : prefix +
              (axis === 'rows'
                ? cellReference(moved, token.col, token.rowAbsolute, token.colAbsolute)
                : cellReference(token.row, moved, token.rowAbsolute, token.colAbsolute));
      }
    } else if (token.type === 'rows' && axis === 'rows' && isTarget(token.sheet)) {
      const span = mapSpan(map, token.top, token.bottom);
      replacement = span
        ? source.slice(token.start, token.refStart) + rowsReference(span[0], span[1], token)
        : '#REF!';
    } else if (token.type === 'columns' && axis === 'columns' && isTarget(token.sheet)) {
      const span = mapSpan(map, token.left, token.right);
      replacement = span
        ? `${source.slice(token.start, token.refStart)}${token.leftAbsolute ? '$' : ''}${columnLabel(span[0])}:${token.rightAbsolute ? '$' : ''}${columnLabel(span[1])}`
        : '#REF!';
    }
    if (replacement === null) continue;
    result += source.slice(copied, token.start) + replacement;
    copied = end;
  }
  const remapped = `=${result}${source.slice(copied)}`;
  return remapped === text ? text : remapped;
}

/**
 * Formula text after the cells `source` on sheet `target` moved by `dRow`/`dCol` (dragged to a new
 * place): references to cells inside it, and ranges wholly inside it, follow them (as in Sheets).
 * The formula is on sheet `own`.
 */
export function moveReferences(
  text: string,
  own: string,
  target: string,
  source: { top: number; left: number; bottom: number; right: number },
  dRow: number,
  dCol: number,
): string {
  if (!text.startsWith('=')) return text;
  const body = text.slice(1);
  let tokens;
  try {
    tokens = tokenize(body);
  } catch {
    return text;
  }
  const inSource = (row: number, col: number) =>
    row >= source.top && row <= source.bottom && col >= source.left && col <= source.right;
  const moved = (cell: { row: number; col: number; rowAbsolute: boolean; colAbsolute: boolean }) =>
    cellReference(cell.row + dRow, cell.col + dCol, cell.rowAbsolute, cell.colAbsolute);

  let result = '';
  let copied = 0;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.type !== 'cell') continue;
    const next = tokens[i + 2];
    const isRange = tokens[i + 1]?.type === ':' && next?.type === 'cell' && !next.sheet;
    const onTarget = (token.sheet ?? own).toLowerCase() === target.toLowerCase();
    const prefix = body.slice(token.start, token.refStart);
    let replacement: string | null = null;
    let end = token.end;
    if (isRange && next.type === 'cell') {
      if (onTarget && inSource(token.row, token.col) && inSource(next.row, next.col)) {
        replacement = `${prefix}${moved(token)}:${moved(next)}`;
      }
      end = next.end;
      i += 2;
    } else if (onTarget && inSource(token.row, token.col)) {
      replacement = prefix + moved(token);
    }
    if (replacement === null) continue;
    result += body.slice(copied, token.start) + replacement;
    copied = end;
  }
  return copied === 0 ? text : `=${result}${body.slice(copied)}`;
}

/** A sheet name as written in a reference: bare if it can be, else quoted (`'My sheet'`). */
export function quoteSheetName(name: string): string {
  const bare = /^[A-Za-z_][\w.]*$/.test(name) && !/^[A-Za-z]{1,3}\d+$/.test(name);
  return bare ? name : `'${name.replace(/'/g, "''")}'`;
}

/**
 * Formula text with its references to sheet `from` (by name, ignoring case) rewritten: to sheet
 * `to` when it's renamed, or to #REF! when it's deleted (`to` is null).
 */
export function renameSheetReferences(text: string, from: string, to: string | null): string {
  if (!text.startsWith('=')) return text;
  const body = text.slice(1);
  let tokens;
  try {
    tokens = tokenize(body);
  } catch {
    return text;
  }
  let result = '';
  let copied = 0;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (
      (token.type !== 'cell' && token.type !== 'columns' && token.type !== 'rows') ||
      !token.sheet
    ) {
      continue;
    }
    if (token.sheet.toLowerCase() !== from.toLowerCase()) continue;
    const next = tokens[i + 2];
    const isRange =
      token.type === 'cell' && tokens[i + 1]?.type === ':' && next?.type === 'cell' && !next.sheet;
    const end = isRange ? next.end : token.end;
    if (isRange) i += 2;
    result +=
      body.slice(copied, token.start) +
      (to === null ? '#REF!' : `${quoteSheetName(to)}!${body.slice(token.refStart, end)}`);
    copied = end;
  }
  return copied === 0 ? text : `=${result}${body.slice(copied)}`;
}

/** How whole rows are written, keeping `$` where the original had it: `2:5`, `$2:$5`. */
function rowsReference(
  top: number,
  bottom: number,
  absolute: { topAbsolute: boolean; bottomAbsolute: boolean },
): string {
  return `${absolute.topAbsolute ? '$' : ''}${top + 1}:${absolute.bottomAbsolute ? '$' : ''}${bottom + 1}`;
}
