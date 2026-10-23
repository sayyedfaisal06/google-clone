import { Formula } from './formula/formula.ts';
import { editText, parseInput } from './input.ts';
import type { CellInput, SheetModel } from './model.ts';
import type { Workbook } from './workbook.ts';

export interface FindOptions {
  matchCase: boolean;
  /** The whole cell must match, not just part of it. */
  wholeCell: boolean;
  /** The query is a regular expression. */
  regex: boolean;
  /** Search formulas' text instead of their results. */
  formulas: boolean;
  /** Search every sheet, not just the shown one. */
  allSheets: boolean;
}

export interface FindMatch {
  sheet: SheetModel;
  row: number;
  col: number;
}

/** A pattern for the query, or `null` if it's empty or not a valid regular expression. */
export function findPattern(query: string, options: FindOptions): RegExp | null {
  if (!query) return null;
  const source = options.regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  try {
    return new RegExp(
      options.wholeCell ? `^(?:${source})$` : source,
      options.matchCase ? 'g' : 'gi',
    );
  } catch {
    return null;
  }
}

/** The text a cell is searched in: what it shows, or its formula when searching formulas. */
function searchedText(
  sheet: SheetModel,
  row: number,
  col: number,
  input: CellInput,
  formulas: boolean,
) {
  if (formulas && input instanceof Formula) return input.text;
  return sheet.getDisplay(row, col)?.text ?? '';
}

/** Cells matching the query, sheet by sheet (shown sheet first), row by row, as Sheets orders them. */
export function findMatches(workbook: Workbook, query: string, options: FindOptions): FindMatch[] {
  const pattern = findPattern(query, options);
  if (!pattern) return [];
  const active = workbook.activeSheet;
  const sheets = options.allSheets
    ? [active, ...workbook.sheets.filter((sheet) => sheet !== active)]
    : [active];
  const matches: FindMatch[] = [];
  for (const sheet of sheets) {
    const found: FindMatch[] = [];
    for (const [row, col, input] of sheet.allCells()) {
      pattern.lastIndex = 0;
      if (pattern.test(searchedText(sheet, row, col, input, options.formulas))) {
        found.push({ sheet, row, col });
      }
    }
    found.sort((a, b) => a.row - b.row || a.col - b.col);
    matches.push(...found);
  }
  return matches;
}

/**
 * What a cell holds after replacing the query in it, or `undefined` if nothing changes. Formulas
 * change only when searching formulas; other cells are replaced in their text as typed and read
 * again (so "1" → "2" stays a number).
 */
export function replaceInCell(
  sheet: SheetModel,
  row: number,
  col: number,
  query: string,
  replacement: string,
  options: FindOptions,
): CellInput | null | undefined {
  const pattern = findPattern(query, options);
  const input = sheet.getInput(row, col);
  if (!pattern || input === null) return undefined;
  if (input instanceof Formula) {
    if (!options.formulas) return undefined;
    const text = input.text.replace(pattern, replacement);
    return text === input.text ? undefined : new Formula(text);
  }
  const format = sheet.formatAt(row, col);
  const before = editText(input, format);
  const after = before.replace(pattern, replacement);
  if (after === before) return undefined;
  return parseInput(after, format).value;
}
