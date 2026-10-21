import { FormulaError } from './formula/values.ts';
import type { Value } from './formula/values.ts';
import { exponential, generalNumber } from './number-text.ts';

export type FormatType =
  | 'general'
  | 'text'
  | 'number'
  | 'percent'
  | 'currency'
  | 'scientific'
  | 'date'
  | 'time'
  | 'datetime';

export interface CellFormat {
  type: FormatType;
  /** Decimal places for number, percent, currency and scientific formats. */
  decimals?: number;
}

export type Alignment = 'left' | 'right' | 'center';

const DEFAULT_DECIMALS: Partial<Record<FormatType, number>> = {
  number: 2,
  percent: 2,
  currency: 2,
  scientific: 2,
};

/** Formats whose decimals can be changed with the toolbar's decimal buttons. */
export const DECIMAL_FORMATS: readonly FormatType[] = [
  'number',
  'percent',
  'currency',
  'scientific',
];

/** Spreadsheet dates are days since 1899-12-30 (the same serial numbers Sheets and Excel use). */
const UNIX_EPOCH_SERIAL = 25569;
const MS_PER_DAY = 86_400_000;

export function dateToSerial(
  year: number,
  month: number,
  day: number,
  hours = 0,
  minutes = 0,
  seconds = 0,
): number {
  return Date.UTC(year, month - 1, day, hours, minutes, seconds) / MS_PER_DAY + UNIX_EPOCH_SERIAL;
}

/** Local date and time as a serial number, for TODAY() and NOW(). */
export function serialFromDate(date: Date): number {
  return dateToSerial(
    date.getFullYear(),
    date.getMonth() + 1,
    date.getDate(),
    date.getHours(),
    date.getMinutes(),
    date.getSeconds(),
  );
}

function serialParts(serial: number) {
  const date = new Date(Math.round(((serial - UNIX_EPOCH_SERIAL) * MS_PER_DAY) / 1000) * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    date: `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`,
    time: `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}`,
  };
}

export function decimalsOf(format: CellFormat): number {
  return format.decimals ?? DEFAULT_DECIMALS[format.type] ?? 0;
}

/** The text a cell shows for a computed value in a given format. */
export function formatValue(value: Value, format: CellFormat | undefined): string {
  if (value === null) return '';
  if (value instanceof FormulaError) return value.code;
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  if (typeof value === 'string') return value;
  return formatNumber(value, format);
}

export function formatNumber(n: number, format: CellFormat | undefined): string {
  if (!Number.isFinite(n)) return '#NUM!';
  if (!format) return generalNumber(n);
  const decimals = decimalsOf(format);
  switch (format.type) {
    case 'number':
      return grouped(n, decimals);
    case 'percent':
      return `${grouped(n * 100, decimals)}%`;
    case 'currency': {
      const text = grouped(Math.abs(n), decimals);
      return n < 0 && /[1-9]/.test(text) ? `-$${text}` : `$${text}`;
    }
    case 'scientific':
      return exponential(n, decimals);
    case 'date':
      return serialParts(n).date;
    case 'time':
      return serialParts(n).time;
    case 'datetime': {
      const parts = serialParts(n);
      return `${parts.date} ${parts.time}`;
    }
    default:
      return generalNumber(n);
  }
}

/** Numbers right, booleans and errors centred, text left (as in Sheets). */
export function alignmentOf(value: Value): Alignment {
  if (typeof value === 'number') return 'right';
  if (typeof value === 'boolean' || value instanceof FormulaError) return 'center';
  return 'left';
}

/** Fixed decimals with thousands separators, e.g. `1,234.50`. Never shows `-0`. */
function grouped(n: number, decimals: number): string {
  const rounded = Number(n.toFixed(decimals));
  return (rounded === 0 ? 0 : n).toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}
