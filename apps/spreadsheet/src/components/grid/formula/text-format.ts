import { serialToDate } from '../format.ts';

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/**
 * A number written with a TEXT() pattern, as in Sheets: number patterns (`0.00`, `#,##0`, `0%`,
 * `$#,##0.00`, with text in quotes) or date/time patterns (`yyyy-mm-dd`, `mmm d`, `dddd`,
 * `h:mm AM/PM`). A pattern can have a second section, after `;`, for negative numbers.
 */
export function textFormat(value: number, pattern: string): string {
  const sections = splitSections(pattern);
  const section = value < 0 && sections.length > 1 ? sections[1] : sections[0];
  const negative = value < 0 && sections.length === 1;
  const abs = sections.length > 1 && value < 0 ? -value : value;
  return isDatePattern(section)
    ? formatDate(value, section)
    : (negative ? '-' : '') + formatNumber(Math.abs(abs), section);
}

/** Pattern sections split at `;`, outside quotes. */
function splitSections(pattern: string): string[] {
  const sections = [''];
  let quoted = false;
  for (const char of pattern) {
    if (char === '"') quoted = !quoted;
    if (char === ';' && !quoted) sections.push('');
    else sections[sections.length - 1] += char;
  }
  return sections;
}

/** The pattern without quoted text, for spotting its kind. */
function unquoted(pattern: string): string {
  return pattern.replace(/"[^"]*"/g, '').replace(/\\./g, '');
}

function isDatePattern(pattern: string): boolean {
  const bare = unquoted(pattern);
  return /[ymdhs]/i.test(bare) && !/[0#?]/.test(bare);
}

function formatNumber(n: number, pattern: string): string {
  const bare = unquoted(pattern);
  const percent = bare.includes('%');
  const value = percent ? n * 100 : n;
  // The number part runs from the first digit placeholder to the last.
  const first = pattern.search(/[0#?]/);
  if (first === -1) return literal(pattern);
  let last = first;
  for (let i = first; i < pattern.length; i++) if (/[0#?.,]/.test(pattern[i])) last = i;
  const body = pattern.slice(first, last + 1);
  const [integer, fraction = ''] = body.split('.');
  const decimals = (fraction.match(/[0#?]/g) ?? []).length;
  const required = (fraction.match(/0/g) ?? []).length;
  const minDigits = (integer.match(/0/g) ?? []).length;
  let [whole, part = ''] = value.toFixed(decimals).split('.');
  // Optional decimals (#) drop their trailing zeros.
  while (part.length > required && part.endsWith('0')) part = part.slice(0, -1);
  whole = whole.padStart(minDigits, '0');
  if (minDigits === 0 && whole === '0') whole = '';
  if (integer.includes(',')) whole = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const number = part ? `${whole}.${part}` : whole || (decimals ? '' : '0');
  return literal(pattern.slice(0, first)) + number + literal(pattern.slice(last + 1));
}

/** Literal text of a pattern: quotes and escapes removed. */
function literal(text: string): string {
  return text.replace(/"([^"]*)"/g, '$1').replace(/\\(.)/g, '$1');
}

function formatDate(serial: number, pattern: string): string {
  const date = serialToDate(serial);
  const hours = date.getUTCHours();
  const twelveHour = /AM\/PM|A\/P/i.test(pattern);
  let result = '';
  let i = 0;
  // Whether the last time token was hours, so `mm` that follows is minutes.
  let afterHours = false;
  const pad = (n: number, width = 2) => String(n).padStart(width, '0');
  while (i < pattern.length) {
    const rest = pattern.slice(i);
    const take = (token: string, text: string) => {
      result += text;
      i += token.length;
    };
    const quoted = /^"([^"]*)"/.exec(rest);
    if (quoted) {
      take(quoted[0], quoted[1]);
      continue;
    }
    const run = /^([ymdhs])\1*/i.exec(rest)?.[0];
    if (/^am\/pm/i.test(rest)) take(rest.slice(0, 5), hours < 12 ? 'AM' : 'PM');
    else if (/^a\/p/i.test(rest)) take(rest.slice(0, 3), hours < 12 ? 'A' : 'P');
    else if (run) {
      const letter = run[0].toLowerCase();
      const n = run.length;
      // `m` means minutes right after hours or right before seconds, as in Sheets.
      const minutes: boolean =
        letter === 'm' && (afterHours || /^m{1,2}[^a-z]*s/i.test(rest)) && n <= 2;
      if (letter === 'y')
        take(run, n <= 2 ? pad(date.getUTCFullYear() % 100) : String(date.getUTCFullYear()));
      else if (minutes)
        take(run, n === 2 ? pad(date.getUTCMinutes()) : String(date.getUTCMinutes()));
      else if (letter === 'm') {
        const month = date.getUTCMonth();
        take(
          run,
          n >= 4
            ? MONTHS[month]
            : n === 3
              ? MONTHS[month].slice(0, 3)
              : n === 2
                ? pad(month + 1)
                : String(month + 1),
        );
      } else if (letter === 'd') {
        const day = date.getUTCDay();
        take(
          run,
          n >= 4
            ? DAYS[day]
            : n === 3
              ? DAYS[day].slice(0, 3)
              : n === 2
                ? pad(date.getUTCDate())
                : String(date.getUTCDate()),
        );
      } else if (letter === 'h') {
        const h = twelveHour ? hours % 12 || 12 : hours;
        take(run, n >= 2 ? pad(h) : String(h));
      } else take(run, n >= 2 ? pad(date.getUTCSeconds()) : String(date.getUTCSeconds()));
      afterHours = letter === 'h' || (afterHours && letter !== 's' && !minutes);
      if (minutes) afterHours = false;
    } else {
      take(
        rest[0] === '\\' ? rest.slice(0, 2) : rest[0],
        rest[0] === '\\' ? (rest[1] ?? '') : rest[0],
      );
    }
  }
  return result;
}
