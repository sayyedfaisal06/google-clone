import { MAX_COLUMNS, MAX_ROWS } from '../constants.ts';
import { rangeOf } from '../selection.ts';
import type { CellPosition, CellRange } from '../selection.ts';
import { FUNCTION_NAMES } from './evaluate.ts';
import { columnLabel } from '../labels.ts';
import { cellReference } from './references.ts';
import { tokenize } from './tokenize.ts';
import type { Token } from './tokenize.ts';

/*
 * Helpers for the text of a formula while it is being typed in the cell editor: finding its
 * references (to colour them), where a clicked cell's reference goes, and function-name
 * suggestions. Offsets are into the whole text, including the leading `=`.
 */

/** A cell, range or column reference in formula text. */
export interface TextReference {
  start: number;
  end: number;
  sheet?: string;
  range: CellRange;
  /** Where the reference starts from (its first cell), which Shift+click extends from. */
  anchor: CellPosition;
}

function formulaTokens(text: string): Token[] | null {
  return text.startsWith('=') ? tokenize(text.slice(1), true) : null;
}

/** The references in a formula, in order (`A1:B2` is one reference). Empty if it isn't a formula. */
export function formulaReferences(text: string): TextReference[] {
  const tokens = formulaTokens(text) ?? [];
  const references: TextReference[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.type === 'rows') {
      references.push({
        start: token.start + 1,
        end: token.end + 1,
        sheet: token.sheet,
        range: { top: token.top, bottom: token.bottom, left: 0, right: MAX_COLUMNS - 1 },
        anchor: { row: token.top, col: 0 },
      });
    } else if (token.type === 'columns') {
      references.push({
        start: token.start + 1,
        end: token.end + 1,
        sheet: token.sheet,
        range: { top: 0, bottom: MAX_ROWS - 1, left: token.left, right: token.right },
        anchor: { row: 0, col: token.left },
      });
    } else if (token.type === 'cell') {
      const to = tokens[i + 1]?.type === ':' ? tokens[i + 2] : undefined;
      const last = to?.type === 'cell' && !to.sheet ? to : token;
      if (last !== token) i += 2;
      references.push({
        start: token.start + 1,
        end: last.end + 1,
        sheet: token.sheet,
        range: rangeOf(token, last),
        anchor: { row: token.row, col: token.col },
      });
    }
  }
  return references;
}

/**
 * Where clicking a cell puts its reference, with the caret at `caret` (as in Sheets): over the
 * reference at the caret, or at the caret if a reference can start there (right after `=`, an
 * operator, `(`, `,` or `:`). `null` if neither, so the click ends editing instead.
 */
export function referenceTarget(
  text: string,
  caret: number,
): { start: number; end: number; anchor?: CellPosition } | null {
  const tokens = formulaTokens(text);
  if (!tokens) return null;
  const at = formulaReferences(text).find((ref) => ref.start <= caret && caret <= ref.end);
  if (at) return at;
  const before = tokens.findLast((token) => token.end + 1 <= caret);
  // Only spaces may come between that token and the caret.
  if (text.slice(before ? before.end + 1 : 1, caret).trim()) return null;
  const opens =
    !before ||
    before.type === '(' ||
    before.type === ',' ||
    before.type === ':' ||
    (before.type === 'operator' && before.value !== '%');
  return opens ? { start: caret, end: caret } : null;
}

/** How whole columns or rows are written in a formula: `B:D`, `3:5`. */
export function lineReferenceText(axis: 'rows' | 'columns', start: number, end: number): string {
  const [from, to] = [Math.min(start, end), Math.max(start, end)];
  return axis === 'rows' ? `${from + 1}:${to + 1}` : `${columnLabel(from)}:${columnLabel(to)}`;
}

/** How a range is written in a formula: `A1`, or `A1:C3`. */
export function referenceText(range: CellRange): string {
  const first = cellReference(range.top, range.left);
  return range.top === range.bottom && range.left === range.right
    ? first
    : `${first}:${cellReference(range.bottom, range.right)}`;
}

/**
 * Functions (then named ranges, from `rangeNames`) whose names start with the word being typed
 * before the caret, and where that word starts. `null` outside a formula, inside a string, or
 * when nothing matches.
 */
export function functionSuggestions(
  text: string,
  caret: number,
  rangeNames: readonly string[] = [],
): { start: number; names: string[] } | null {
  if (!text.startsWith('=')) return null;
  const before = text.slice(0, caret);
  const match = /[A-Za-z_][A-Za-z0-9_.]*$/.exec(before);
  if (!match) return null;
  const start = match.index;
  // Not part of a longer name, a number, a sheet name or a reference.
  if (/[\w.$!'"]/.test(text[start - 1]) || /[\w.]/.test(text[caret] ?? '')) return null;
  if (before.slice(0, start).split('"').length % 2 === 0) return null;
  const prefix = match[0].toUpperCase();
  const names = [...FUNCTION_NAMES, ...rangeNames].filter((name) =>
    name.toUpperCase().startsWith(prefix),
  );
  return names.length > 0 ? { start, names } : null;
}

/**
 * A colour (index into a palette of `count`) for each reference: references to the same cells get
 * the same colour, and new ones take the next colour, as in Sheets.
 */
export function referenceColors(references: readonly TextReference[], count: number): number[] {
  const colors = new Map<string, number>();
  return references.map(({ sheet, range }) => {
    const key = `${sheet?.toLowerCase() ?? ''}!${range.top},${range.left},${range.bottom},${range.right}`;
    let color = colors.get(key);
    if (color === undefined) {
      color = colors.size % count;
      colors.set(key, color);
    }
    return color;
  });
}
