import { addressRange, parseAddress } from './address.ts';
import { conditionMet } from './conditional.ts';
import type { ConditionType } from './conditional.ts';
import { toText } from './formula/values.ts';
import type { Value } from './formula/values.ts';
import type { SheetModel } from './model.ts';
import type { CellRange } from './selection.ts';

/** What data validation allows in its cells (Data > Data validation in Sheets). */
export type ValidationRule =
  /** A dropdown of these values. */
  | { kind: 'list'; values: string[] }
  /** A dropdown of the values in a range, e.g. `Sheet2!A1:A10`. */
  | { kind: 'range'; source: string }
  /** A checkbox: TRUE or FALSE. */
  | { kind: 'checkbox' }
  /** A condition, as conditional formatting's (text, numbers, a custom formula). */
  | { kind: 'condition'; condition: ConditionType; values: string[] };

export interface Validation {
  id: number;
  ranges: CellRange[];
  rule: ValidationRule;
  /** Reject input that breaks the rule; otherwise it's accepted and the cell is marked. */
  reject: boolean;
  /** Shown when input is rejected. */
  helpText?: string;
}

/** The first rule covering a cell, if any. */
export function validationAt(model: SheetModel, row: number, col: number): Validation | undefined {
  return model.validations.find((validation) =>
    validation.ranges.some(
      (r) => row >= r.top && row <= r.bottom && col >= r.left && col <= r.right,
    ),
  );
}

/** A dropdown's options: its list, or the different values shown in its source range. */
export function dropdownOptions(model: SheetModel, rule: ValidationRule): string[] {
  if (rule.kind === 'list') return rule.values;
  if (rule.kind !== 'range') return [];
  const address = parseAddress(rule.source);
  const sheet = address?.sheet ? model.workbook.sheetByName(address.sheet) : model;
  if (!address || !sheet) return [];
  const range = addressRange(address, sheet.rowCount, sheet.columnCount);
  const options = new Set<string>();
  for (let row = range.top; row <= range.bottom; row++) {
    for (let col = range.left; col <= range.right; col++) {
      const text = sheet.getDisplay(row, col)?.text;
      if (text) options.add(text);
    }
  }
  return [...options];
}

/** Whether a value is allowed in a cell. Blank cells are always allowed, as in Sheets. */
export function isValid(
  model: SheetModel,
  validation: Validation,
  row: number,
  col: number,
  value: Value,
): boolean {
  if (value === null || value === '') return true;
  const { rule } = validation;
  switch (rule.kind) {
    case 'checkbox':
      return typeof value === 'boolean';
    case 'list':
    case 'range': {
      const text = String(toText(value));
      return dropdownOptions(model, rule).includes(text);
    }
    case 'condition': {
      const anchor = { row: validation.ranges[0].top, col: validation.ranges[0].left };
      return conditionMet(model, anchor, rule.condition, rule.values, value, row, col);
    }
  }
}

/** What a rejection says, if the rule has no help text of its own. */
export function invalidMessage(validation: Validation): string {
  if (validation.helpText) return validation.helpText;
  switch (validation.rule.kind) {
    case 'checkbox':
      return 'Input must be TRUE or FALSE.';
    case 'list':
    case 'range':
      return 'Input must be an item on the specified list.';
    default:
      return 'Input must meet the data validation rule.';
  }
}
