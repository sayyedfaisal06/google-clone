import { addressRange, parseAddress } from './address.ts';
import { conditionMet } from './conditional.ts';
import type { ConditionType } from './conditional.ts';
import { toText } from './formula/values.ts';
import type { Value } from './formula/values.ts';
import type { SheetModel } from './model.ts';
import type { CellRange } from './selection.ts';

/** How a dropdown's cells look (Advanced options > Display style in Sheets). */
export type DropdownStyle = 'chip' | 'arrow' | 'plain';

/** What a dropdown has besides its options: their colours, its style, and multiple selection. */
export interface DropdownLook {
  /** Each option's chip colour (a background from CHIP_COLORS), by value; others are grey. */
  colors?: Record<string, string>;
  /** Absent: chips, as Sheets' new dropdowns. */
  style?: DropdownStyle;
  /** Several options can be chosen (chips only); the cell holds them as "A, B". */
  multiple?: boolean;
}

/** What data validation allows in its cells (Data > Data validation in Sheets). */
export type ValidationRule =
  /** A dropdown of these values. */
  | ({ kind: 'list'; values: string[] } & DropdownLook)
  /** A dropdown of the values in a range, e.g. `Sheet2!A1:A10`. */
  | ({ kind: 'range'; source: string } & DropdownLook)
  /**
   * A checkbox: TRUE or FALSE, or (with custom cell values) `checked` and `unchecked`, e.g. "Yes"
   * and "No".
   */
  | { kind: 'checkbox'; checked?: string; unchecked?: string }
  /** A condition, as conditional formatting's (text, numbers, a custom formula). */
  | { kind: 'condition'; condition: ConditionType; values: string[] };

export type DropdownRule = Extract<ValidationRule, { kind: 'list' | 'range' }>;

export function isDropdown(rule: ValidationRule | undefined): rule is DropdownRule {
  return rule?.kind === 'list' || rule?.kind === 'range';
}

/**
 * Sheets' dropdown chip colours: eight light backgrounds, then eight dark ones, each with the text
 * colour Sheets draws on it.
 */
export const CHIP_COLORS: readonly { fill: string; text: string }[] = [
  { fill: '#e6e6e6', text: '#3d3d3d' },
  { fill: '#ffcfc9', text: '#b10202' },
  { fill: '#ffc8aa', text: '#753800' },
  { fill: '#ffe5a0', text: '#473821' },
  { fill: '#d4edbc', text: '#11734b' },
  { fill: '#bfe1f6', text: '#0a53a8' },
  { fill: '#c6dbe1', text: '#215a6c' },
  { fill: '#e6cff2', text: '#5a3286' },
  { fill: '#3d3d3d', text: '#e5e5e5' },
  { fill: '#b10202', text: '#ffcfc9' },
  { fill: '#753800', text: '#ffc8aa' },
  { fill: '#473822', text: '#ffe5a0' },
  { fill: '#11734b', text: '#d4edbc' },
  { fill: '#0a53a8', text: '#bfe0f6' },
  { fill: '#215a6c', text: '#c6dbe1' },
  { fill: '#5a3286', text: '#e5cff2' },
];

/** A chip with no colour of its own. */
export const DEFAULT_CHIP = { fill: '#e8eaed', text: '#000000' };

/** The text colours of the "Size" preset's own chip colours. */
const PRESET_TEXT: Record<string, string> = {
  '#e6f0ff': '#383a3c',
  '#ebe6db': '#4c535e',
  '#dacdbb': '#444d5f',
  '#acc6de': '#363f32',
  '#5d7684': '#f5f8ff',
  '#58584e': '#d4dcdb',
};

/** A chip's colours for a background: Sheets' pair, or dark or light text by its lightness. */
export function chipColors(fill: string | undefined): { fill: string; text: string } {
  if (!fill) return DEFAULT_CHIP;
  const lower = fill.toLowerCase();
  const known = CHIP_COLORS.find((c) => c.fill === lower)?.text ?? PRESET_TEXT[lower];
  if (known) return { fill, text: known };
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(lower.slice(i, i + 2), 16) || 0);
  return { fill, text: r * 0.299 + g * 0.587 + b * 0.114 > 150 ? '#1f1f1f' : '#ffffff' };
}

/** Insert > Dropdown's ready-made dropdowns in Sheets, with their colours. */
export const DROPDOWN_PRESETS: readonly { name: string; options: [string, string][] }[] = [
  {
    name: 'Project status',
    options: [
      ['Not started', '#e6e6e6'],
      ['Blocked', '#ffcfc9'],
      ['In progress', '#ffe5a0'],
      ['Completed', '#d4edbc'],
    ],
  },
  {
    name: 'Review status',
    options: [
      ['Not started', '#e6e6e6'],
      ['Under review', '#bfe1f6'],
      ['Approved', '#d4edbc'],
    ],
  },
  {
    name: 'Priority',
    options: [
      ['Critical', '#ffcfc9'],
      ['High', '#ffc8aa'],
      ['Normal', '#ffe5a0'],
      ['Low', '#d4edbc'],
    ],
  },
  {
    name: 'Size',
    options: [
      ['XS', '#e6f0ff'],
      ['S', '#ebe6db'],
      ['M', '#dacdbb'],
      ['L', '#acc6de'],
      ['XL', '#5d7684'],
      ['XXL', '#58584e'],
    ],
  },
  {
    name: 'Yes/No',
    options: [
      ['Yes', '#d4edbc'],
      ['No', '#ffcfc9'],
    ],
  },
];

/** The options chosen in a dropdown cell (several, comma-separated, if it allows that). */
export function chosenValues(rule: DropdownRule, value: Value): string[] {
  if (value === null || value === '') return [];
  const text = String(toText(value));
  return rule.multiple
    ? text
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean)
    : [text];
}

/** Whether a checkbox cell is ticked: TRUE, or its custom checked value. */
export function isChecked(rule: Extract<ValidationRule, { kind: 'checkbox' }>, value: Value) {
  if (rule.checked === undefined) return value === true;
  return value !== null && String(toText(value)) === rule.checked;
}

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
      if (rule.checked === undefined) return typeof value === 'boolean';
      return [rule.checked, rule.unchecked ?? ''].includes(String(toText(value)));
    case 'list':
    case 'range': {
      const options = dropdownOptions(model, rule);
      return chosenValues(rule, value).every((text) => options.includes(text));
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
    case 'checkbox': {
      const { checked, unchecked } = validation.rule;
      return checked === undefined
        ? 'Input must be TRUE or FALSE.'
        : `Input must be "${checked}" or "${unchecked ?? ''}".`;
    }
    case 'list':
    case 'range':
      return 'Input must be an item on the specified list.';
    default:
      return 'Input must meet the data validation rule.';
  }
}
