import { dateToSerial, formatNumber } from './format.ts';
import type { CellFormat } from './format.ts';
import { Formula } from './formula/formula.ts';
import type { CellInput } from './model.ts';

/** A typed or pasted value, with the format detected from how it was written (e.g. `$5` → currency). */
export interface ParsedInput {
  value: CellInput | null;
  format?: CellFormat;
}

const PLAIN = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;
const GROUPED = /^([+-]?)(\d{1,3}(?:,\d{3})+)(\.\d*)?$/;
const CURRENCY = /^(-)?\$(-)?(\d{1,3}(?:,\d{3})*|\d+)(\.\d*)?$/;
const PERCENT = /^([+-]?(?:\d+\.?\d*|\.\d+))%$/;
const ISO_DATE = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;
const US_DATE = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?: (\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;
const TIME = /^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?$/i;

/**
 * Interprets cell input the way Sheets does: `=…` is a formula; numbers, `TRUE`/`FALSE`, `1,234`,
 * `$5`, `12%`, dates and times become values (with a matching format). Cells formatted as plain
 * text keep exactly what was typed.
 */
export function parseInput(text: string, format?: CellFormat): ParsedInput {
  if (text === '') return { value: null };
  if (format?.type === 'text') return { value: text };
  if (text.startsWith('=') && text.length > 1) return { value: new Formula(text) };

  const trimmed = text.trim();
  const upper = trimmed.toUpperCase();
  if (upper === 'TRUE' || upper === 'FALSE') return { value: upper === 'TRUE' };
  if (PLAIN.test(trimmed)) return { value: Number(trimmed) };

  let match = GROUPED.exec(trimmed);
  if (match) {
    return {
      value: Number(`${match[1]}${match[2].replace(/,/g, '')}${match[3] ?? ''}`),
      format: { type: 'number', decimals: fractionDigits(match[3]) },
    };
  }
  match = CURRENCY.exec(trimmed);
  if (match) {
    const amount = Number(`${match[3].replace(/,/g, '')}${match[4] ?? ''}`);
    return {
      value: match[1] || match[2] ? -amount : amount,
      format: { type: 'currency', decimals: match[4] ? fractionDigits(match[4]) : 2 },
    };
  }
  match = PERCENT.exec(trimmed);
  if (match) {
    return {
      value: Number(match[1]) / 100,
      format: { type: 'percent', decimals: fractionDigits(/\.\d*/.exec(match[1])?.[0]) },
    };
  }
  match = ISO_DATE.exec(trimmed);
  if (match) {
    const date = dateValue(+match[1], +match[2], +match[3], match[4], match[5], match[6]);
    if (date) return date;
  }
  match = US_DATE.exec(trimmed);
  if (match) {
    const date = dateValue(+match[3], +match[1], +match[2], match[4], match[5], match[6]);
    if (date) return date;
  }
  match = TIME.exec(trimmed);
  if (match) {
    let hours = Number(match[1]);
    const minutes = Number(match[2]);
    const seconds = Number(match[3] ?? 0);
    const meridiem = match[4]?.toLowerCase();
    if (meridiem === 'pm' && hours < 12) hours += 12;
    if (meridiem === 'am' && hours === 12) hours = 0;
    if (hours < 24 && minutes < 60 && seconds < 60) {
      return { value: (hours * 3600 + minutes * 60 + seconds) / 86400, format: { type: 'time' } };
    }
  }
  return { value: text };
}

/** The text the cell editor starts with: formulas as written, dates and percentages readable. */
export function editText(input: CellInput | null, format?: CellFormat): string {
  if (input === null) return '';
  if (input instanceof Formula) return input.text;
  if (typeof input === 'boolean') return input ? 'TRUE' : 'FALSE';
  if (typeof input === 'string') return input;
  switch (format?.type) {
    case 'date':
    case 'time':
    case 'datetime':
      return formatNumber(input, format);
    case 'percent':
      return `${exactNumber(input * 100)}%`;
    default:
      return exactNumber(input);
  }
}

/** Up to 15 significant digits, enough to round-trip what was typed. */
function exactNumber(n: number): string {
  return Number.isInteger(n) ? String(n) : String(Number(n.toPrecision(15)));
}

function fractionDigits(fraction: string | undefined): number {
  return fraction ? fraction.length - 1 : 0;
}

function dateValue(
  year: number,
  month: number,
  day: number,
  hours?: string,
  minutes?: string,
  seconds?: string,
): ParsedInput | null {
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  const withTime = hours !== undefined;
  return {
    value: dateToSerial(
      year,
      month,
      day,
      Number(hours ?? 0),
      Number(minutes ?? 0),
      Number(seconds ?? 0),
    ),
    format: { type: withTime ? 'datetime' : 'date' },
  };
}
