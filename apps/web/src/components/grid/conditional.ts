import type { TextStyle } from './format.ts';
import { Formula } from './formula/formula.ts';
import { shiftFormula } from './formula/references.ts';
import { FormulaError, toBoolean } from './formula/values.ts';
import type { Value } from './formula/values.ts';
import type { SheetModel } from './model.ts';
import type { CellRange } from './selection.ts';

/** What a single-colour rule checks, as in Sheets' "Format cells if…" list. */
export type ConditionType =
  | 'empty'
  | 'notEmpty'
  | 'textContains'
  | 'textNotContains'
  | 'textStartsWith'
  | 'textEndsWith'
  | 'textIs'
  | 'greaterThan'
  | 'greaterOrEqual'
  | 'lessThan'
  | 'lessOrEqual'
  | 'equal'
  | 'notEqual'
  | 'between'
  | 'notBetween'
  | 'formula';

/** Cells that meet a condition get a style. */
export interface ConditionRule {
  kind: 'condition';
  condition: ConditionType;
  /** The value(s) to compare with: text, a number, or a formula starting with `=`. */
  values: string[];
  style: TextStyle;
}

/** Numbers get a background between the colours, by where they fall from the lowest to the highest. */
export interface ColorScaleRule {
  kind: 'scale';
  min: string;
  mid?: string;
  max: string;
}

export interface ConditionalFormat {
  id: number;
  ranges: CellRange[];
  rule: ConditionRule | ColorScaleRule;
}

/** How many values each condition takes. */
export const CONDITION_VALUES: Record<ConditionType, number> = {
  empty: 0,
  notEmpty: 0,
  textContains: 1,
  textNotContains: 1,
  textStartsWith: 1,
  textEndsWith: 1,
  textIs: 1,
  greaterThan: 1,
  greaterOrEqual: 1,
  lessThan: 1,
  lessOrEqual: 1,
  equal: 1,
  notEqual: 1,
  between: 2,
  notBetween: 2,
  formula: 1,
};

function inRanges(ranges: readonly CellRange[], row: number, col: number): boolean {
  return ranges.some((r) => row >= r.top && row <= r.bottom && col >= r.left && col <= r.right);
}

function asNumber(value: Value): number | null {
  if (typeof value === 'number') return value;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) {
    return Number(value);
  }
  return null;
}

function asText(value: Value): string {
  if (value === null || value instanceof FormulaError) return '';
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  return String(value).toLowerCase();
}

/** Mixes two `#rrggbb` colours; `t` from 0 (all `a`) to 1 (all `b`). */
export function mixColors(a: string, b: string, t: number): string {
  const channels = (color: string) =>
    [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16) || 0);
  const [from, to] = [channels(a), channels(b)];
  return `#${from
    .map((channel, i) => Math.round(channel + (to[i] - channel) * t))
    .map((channel) => channel.toString(16).padStart(2, '0'))
    .join('')}`;
}

/**
 * Applies a sheet's conditional formatting. The first rule (in list order) that applies to a cell
 * gives its style, as in Sheets. Results are cached until `clear()` (call it whenever the sheet
 * changes).
 */
export class ConditionalStyles {
  readonly #model: SheetModel;
  readonly #cache = new Map<string, TextStyle | null>();
  /** Lowest and highest number in each colour scale's ranges. */
  readonly #extents = new Map<number, [number, number] | null>();

  constructor(model: SheetModel) {
    this.#model = model;
  }

  clear() {
    this.#cache.clear();
    this.#extents.clear();
  }

  styleAt(row: number, col: number): TextStyle | undefined {
    const rules = this.#model.conditionalFormats;
    if (rules.length === 0) return undefined;
    const key = `${row}:${col}`;
    let style = this.#cache.get(key);
    if (style === undefined) {
      style = null;
      for (const format of rules) {
        if (!inRanges(format.ranges, row, col)) continue;
        const result = this.#apply(format, row, col);
        if (result) {
          style = result;
          break;
        }
      }
      this.#cache.set(key, style);
    }
    return style ?? undefined;
  }

  #apply(format: ConditionalFormat, row: number, col: number): TextStyle | null {
    const { rule } = format;
    const value = this.#model.getValue(row, col);
    if (rule.kind === 'scale') {
      const n = asNumber(value);
      const extent = this.#extent(format);
      if (n === null || typeof value !== 'number' || !extent) return null;
      const [low, high] = extent;
      const t = high === low ? 0.5 : (n - low) / (high - low);
      if (!rule.mid) return { fill: mixColors(rule.min, rule.max, t) };
      return {
        fill:
          t < 0.5 ? mixColors(rule.min, rule.mid, t * 2) : mixColors(rule.mid, rule.max, t * 2 - 1),
      };
    }
    return this.#matches(format, rule, value, row, col) ? rule.style : null;
  }

  #extent(format: ConditionalFormat): [number, number] | null {
    let extent = this.#extents.get(format.id);
    if (extent !== undefined) return extent;
    let low = Infinity;
    let high = -Infinity;
    for (const range of format.ranges) {
      for (const [row, col] of this.#model.cellsIn(range)) {
        const value = this.#model.getValue(row, col);
        if (typeof value !== 'number') continue;
        low = Math.min(low, value);
        high = Math.max(high, value);
      }
    }
    extent = low <= high ? [low, high] : null;
    this.#extents.set(format.id, extent);
    return extent;
  }

  #matches(
    format: ConditionalFormat,
    rule: ConditionRule,
    value: Value,
    row: number,
    col: number,
  ): boolean {
    const operand = (i: number) => this.#operand(format, rule.values[i] ?? '', row, col);
    const empty = value === null || value === '';
    switch (rule.condition) {
      case 'empty':
        return empty;
      case 'notEmpty':
        return !empty;
      case 'formula': {
        const result = toBoolean(operand(0));
        return result === true;
      }
    }
    if (rule.condition.startsWith('text')) {
      const text = asText(value);
      const target = asText(operand(0));
      switch (rule.condition) {
        case 'textContains':
          return text.includes(target);
        case 'textNotContains':
          return !text.includes(target);
        case 'textStartsWith':
          return text.startsWith(target);
        case 'textEndsWith':
          return text.endsWith(target);
        default:
          return !empty && text === target;
      }
    }
    // Comparisons: numbers numerically; "equal"/"not equal" also compare text.
    const n = typeof value === 'number' ? value : null;
    const a = asNumber(operand(0));
    if (rule.condition === 'equal' || rule.condition === 'notEqual') {
      const equal =
        n !== null && a !== null ? n === a : !empty && asText(value) === asText(operand(0));
      return rule.condition === 'equal' ? equal : !equal;
    }
    if (n === null || a === null) return false;
    switch (rule.condition) {
      case 'greaterThan':
        return n > a;
      case 'greaterOrEqual':
        return n >= a;
      case 'lessThan':
        return n < a;
      case 'lessOrEqual':
        return n <= a;
    }
    const b = asNumber(operand(1));
    if (b === null) return false;
    const between = n >= Math.min(a, b) && n <= Math.max(a, b);
    return rule.condition === 'between' ? between : !between;
  }

  /**
   * A rule value for a cell: literal text, or a formula evaluated with its relative references
   * moved from the first range's top-left cell to this one (as Sheets' custom formulas work).
   */
  #operand(format: ConditionalFormat, text: string, row: number, col: number): Value {
    if (!text.startsWith('=')) return text;
    const anchor = format.ranges[0];
    const formula = new Formula(shiftFormula(text, row - anchor.top, col - anchor.left));
    return this.#model.workbook.engine.evaluateFormula(this.#model, formula);
  }
}
