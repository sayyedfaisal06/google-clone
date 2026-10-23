import { FormulaError } from './formula/values.ts';
import type { Value } from './formula/values.ts';
import type { TextLinks } from './links.ts';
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

export type Alignment = 'left' | 'right' | 'center';
export type VerticalAlignment = 'top' | 'middle' | 'bottom';
/**
 * Text rotation (Format > Rotation in Sheets): an angle in degrees, -90 to 90, counter-clockwise
 * (45 is "Tilt up", 90 "Rotate up"), or letters stacked one under another.
 */
export type TextRotation = number | 'vertical';

/**
 * A smart chip (Insert > Smart chips, or typing @, in Sheets). The cell holds its value: a
 * person's name, a file's title, a date, or a rating from 0 to 5.
 */
export type SmartChip =
  /** One of this app's people (guests), by id. */
  | { kind: 'person'; id: string; name: string }
  /** Another spreadsheet here, by id. */
  | { kind: 'file'; id: string; title: string }
  /** The cell's date, shown as a chip (click to pick another). */
  | { kind: 'date' }
  /** The cell's number, shown as five stars. */
  | { kind: 'rating' };

/** What text too wide for its cell does: spill into empty neighbours, wrap onto more lines, or clip. */
export type WrapMode = 'overflow' | 'wrap' | 'clip';
/** Border line styles, as in Sheets: thin/medium/thick are solid lines 1, 2 and 3px wide. */
export type BorderStyle = 'thin' | 'medium' | 'thick' | 'dashed' | 'dotted' | 'double';

export interface Border {
  style: BorderStyle;
  color: string;
}

export interface CellBorders {
  top?: Border;
  right?: Border;
  bottom?: Border;
  left?: Border;
}

/**
 * Everything a cell can be formatted with (like Sheets' "user entered format"). Every property is
 * optional; absent means the default. Copy, paste, fill and undo carry the whole format.
 */
export interface CellFormat {
  /** Number format; absent is automatic ("general"). */
  type?: FormatType;
  /** Decimal places for number, percent, currency and scientific formats. */
  decimals?: number;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strikethrough?: boolean;
  /** A CSS font family; absent is the grid's font. */
  fontFamily?: string;
  /** In CSS px; absent is CELL_FONT_SIZE. */
  fontSize?: number;
  /** Text colour (CSS colour). */
  color?: string;
  /** Background colour (CSS colour). */
  fill?: string;
  /** Absent: text left, numbers right, booleans and errors centred. */
  align?: Alignment;
  /** Absent: bottom, as in Sheets. */
  verticalAlign?: VerticalAlignment;
  /** Absent: overflow. */
  wrap?: WrapMode;
  /** Absent: horizontal. */
  rotation?: TextRotation;
  /** The cell's value is shown as this smart chip. */
  chip?: SmartChip;
  /**
   * The cell links here: a web address, or `#gid=…` (and `&range=…`) for a place in this
   * spreadsheet. Its text is drawn as a link.
   */
  link?: string;
  /** Links on parts of the cell's text (typed addresses, or linked while editing). */
  textLinks?: TextLinks;
  borders?: CellBorders;
}

/** The format properties that change how text looks (the ones conditional formatting can set). */
export type TextStyle = Pick<
  CellFormat,
  'bold' | 'italic' | 'underline' | 'strikethrough' | 'color' | 'fill'
>;

/** Font families offered in the toolbar: the grid's own font, then Sheets' web-safe list. */
export const FONT_FAMILIES: readonly string[] = [
  'Arial',
  'Comic Sans MS',
  'Courier New',
  'Georgia',
  'Impact',
  'Times New Roman',
  'Trebuchet MS',
  'Verdana',
];

/** Font sizes offered in the toolbar, in CSS px. */
export const FONT_SIZES: readonly number[] = [8, 9, 10, 11, 12, 13, 14, 16, 18, 20, 24, 30, 36];

/** A format with `undefined` and empty properties dropped, or `undefined` if nothing is left. */
export function compactFormat(format: CellFormat | undefined): CellFormat | undefined {
  if (!format) return undefined;
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(format)) {
    if (value === undefined || value === false) continue;
    if (key === 'type' && value === 'general') continue;
    if (key === 'borders') {
      const borders = Object.fromEntries(
        Object.entries(value as CellBorders).filter(([, border]) => border !== undefined),
      );
      if (Object.keys(borders).length > 0) result.borders = borders;
      continue;
    }
    result[key] = value;
  }
  return Object.keys(result).length > 0 ? (result as CellFormat) : undefined;
}

/** The number format part of a format (what decides how a value is written). */
export function numberFormat(format: CellFormat | undefined): CellFormat | undefined {
  return format?.type ? { type: format.type, decimals: format.decimals } : undefined;
}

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

/** The date and time (UTC fields) of a serial number, to the second. */
export function serialToDate(serial: number): Date {
  return new Date(Math.round(((serial - UNIX_EPOCH_SERIAL) * MS_PER_DAY) / 1000) * 1000);
}

function serialParts(serial: number) {
  const date = serialToDate(serial);
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    date: `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`,
    time: `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}`,
  };
}

export function decimalsOf(format: CellFormat): number {
  return format.decimals ?? (format.type ? DEFAULT_DECIMALS[format.type] : undefined) ?? 0;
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
  if (!format?.type) return generalNumber(n);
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
