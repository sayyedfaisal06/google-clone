import type { CellInput } from './model.ts';

/** What one filled cell gets: a computed value, or a copy of source cell `copyOf` (index in the line). */
export type FillItem = { value: CellInput } | { copyOf: number };

const LISTS = [
  ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
  ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
  // prettier-ignore
  ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
  ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
];

/**
 * Values for `count` cells after a line of source cells (or before them, with `reverse`, nearest
 * first), as Sheets' fill handle produces them:
 * - numbers: one number is copied, several continue their trend line; a date steps by a day
 * - text ending in a number (`Q1`) counts on; weekday and month names continue
 * - anything else, including formulas (which the caller shifts), repeats
 * `toggle` (Alt/Option on Mac, Ctrl elsewhere) swaps series and copy.
 */
export function fillLine(
  source: (CellInput | null)[],
  isDate: boolean,
  count: number,
  reverse: boolean,
  toggle: boolean,
): FillItem[] {
  const n = source.length;
  const copy = () =>
    Array.from({ length: count }, (_, k) => ({ copyOf: reverse ? n - 1 - (k % n) : k % n }));
  /** Position (in steps from the first source cell) of the k-th filled cell. */
  const position = (k: number) => (reverse ? -1 - k : n + k);

  if (source.every((value) => typeof value === 'number')) {
    const numbers = source as number[];
    const series = n === 1 ? isDate !== toggle : !toggle;
    if (!series) return copy();
    const [intercept, slope] = n === 1 ? [numbers[0], 1] : trendLine(numbers);
    return Array.from({ length: count }, (_, k) => ({
      value: Number((intercept + slope * position(k)).toPrecision(15)),
    }));
  }

  const counted = source.map((value) =>
    typeof value === 'string' ? /^(.*?)(\d+)$/s.exec(value) : null,
  );
  if (counted.every((match) => match && match[1] === counted[0]?.[1])) {
    if (toggle) return copy();
    const matches = counted as RegExpExecArray[];
    const prefix = matches[0][1];
    const digits = matches[n - 1][2];
    const padTo = digits.length > 1 && digits.startsWith('0') ? digits.length : 0;
    const numbers = matches.map((match) => Number(match[2]));
    const [intercept, slope] = n === 1 ? [numbers[0], 1] : trendLine(numbers);
    // Sheets drops the sign when counting below zero (Item 1 filled upward: Item 0, Item 1, …).
    return Array.from({ length: count }, (_, k) => ({
      value: `${prefix}${String(Math.abs(Math.round(intercept + slope * position(k)))).padStart(padTo, '0')}`,
    }));
  }

  for (const list of LISTS) {
    const indexes = source.map((value) =>
      typeof value === 'string'
        ? list.findIndex((item) => item.toLowerCase() === value.toLowerCase())
        : -1,
    );
    if (indexes.some((index) => index < 0)) continue;
    if (toggle) return copy();
    const step = n === 1 ? 1 : indexes[n - 1] - indexes[n - 2];
    const sample = source[n - 1] as string;
    const restyle = (item: string) =>
      sample === sample.toUpperCase()
        ? item.toUpperCase()
        : sample === sample.toLowerCase()
          ? item.toLowerCase()
          : item;
    return Array.from({ length: count }, (_, k) => {
      const index = indexes[0] + step * position(k);
      return { value: restyle(list[((index % list.length) + list.length) % list.length]) };
    });
  }

  return copy();
}

/** Least-squares line through (0, values[0]), (1, values[1]), …, as `[intercept, slope]`. */
function trendLine(values: number[]): [number, number] {
  const n = values.length;
  const meanX = (n - 1) / 2;
  const meanY = values.reduce((sum, v) => sum + v, 0) / n;
  let covariance = 0;
  let variance = 0;
  values.forEach((v, x) => {
    covariance += (x - meanX) * (v - meanY);
    variance += (x - meanX) ** 2;
  });
  const slope = covariance / variance;
  return [meanY - slope * meanX, slope];
}
