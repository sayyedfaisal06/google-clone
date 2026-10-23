import { tokenize } from './tokenize.ts';

/** What the argument hint shows for a function: its arguments (`[…]` optional) and what it does. */
export interface FunctionHelp {
  args: string[];
  /** The last argument can repeat (`value2, …`). */
  repeats?: boolean;
  description: string;
}

export const FUNCTION_HELP: Record<string, FunctionHelp> = {
  ABS: { args: ['value'], description: 'The absolute value of a number.' },
  AND: {
    args: ['logical1', '[logical2, …]'],
    repeats: true,
    description: 'TRUE if every argument is true.',
  },
  ARRAYFORMULA: {
    args: ['array_formula'],
    description: 'Works out a formula over whole ranges, value by value.',
  },
  AVERAGE: {
    args: ['value1', '[value2, …]'],
    repeats: true,
    description: 'The average of the numbers.',
  },
  AVERAGEIF: {
    args: ['criteria_range', 'criterion', '[average_range]'],
    description: 'The average of the cells that meet a criterion.',
  },
  AVERAGEIFS: {
    args: [
      'average_range',
      'criteria_range1',
      'criterion1',
      '[criteria_range2, …]',
      '[criterion2, …]',
    ],
    repeats: true,
    description: 'The average of the cells that meet every criterion.',
  },
  CONCAT: { args: ['value1', 'value2'], description: 'Joins two values into one text.' },
  CONCATENATE: {
    args: ['string1', '[string2, …]'],
    repeats: true,
    description: 'Joins values into one text.',
  },
  COUNT: {
    args: ['value1', '[value2, …]'],
    repeats: true,
    description: 'How many numbers there are.',
  },
  COUNTA: {
    args: ['value1', '[value2, …]'],
    repeats: true,
    description: 'How many values (non-empty cells) there are.',
  },
  COUNTIF: { args: ['range', 'criterion'], description: 'How many cells meet a criterion.' },
  COUNTIFS: {
    args: ['criteria_range1', 'criterion1', '[criteria_range2, …]', '[criterion2, …]'],
    repeats: true,
    description: 'How many cells meet every criterion.',
  },
  DATE: { args: ['year', 'month', 'day'], description: 'The date with this year, month and day.' },
  DAY: { args: ['date'], description: 'The day of the month of a date.' },
  FALSE: { args: [], description: 'The logical value FALSE.' },
  HLOOKUP: {
    args: ['search_key', 'range', 'index', '[is_sorted]'],
    description: 'Finds the key in the first row and returns the value in row `index`.',
  },
  HYPERLINK: {
    args: ['url', '[link_label]'],
    description: 'A link in the cell, shown as its label (or its address).',
  },
  IF: {
    args: ['logical_expression', 'value_if_true', '[value_if_false]'],
    description: 'One value if a condition is true, another if it is false.',
  },
  IFERROR: {
    args: ['value', '[value_if_error]'],
    description: 'The value, or another one if it is an error.',
  },
  IFS: {
    args: ['condition1', 'value1', '[condition2, …]', '[value2, …]'],
    repeats: true,
    description: 'The value of the first condition that is true.',
  },
  INDEX: {
    args: ['reference', '[row]', '[column]'],
    description: 'The cell at a row and column of a range (0 for the whole row or column).',
  },
  INT: { args: ['value'], description: 'Rounds down to a whole number.' },
  LEFT: {
    args: ['string', '[number_of_characters]'],
    description: 'The first characters of a text.',
  },
  LEN: { args: ['text'], description: 'How many characters a text has.' },
  LOWER: { args: ['text'], description: 'The text in lower case.' },
  MATCH: {
    args: ['search_key', 'range', '[search_type]'],
    description: 'The position of a value in a row or column.',
  },
  MAX: { args: ['value1', '[value2, …]'], repeats: true, description: 'The largest number.' },
  MID: {
    args: ['string', 'starting_at', 'extract_length'],
    description: 'Part of a text, from a position.',
  },
  MIN: { args: ['value1', '[value2, …]'], repeats: true, description: 'The smallest number.' },
  MOD: { args: ['dividend', 'divisor'], description: 'The remainder of a division.' },
  MONTH: { args: ['date'], description: 'The month of a date, 1 to 12.' },
  NOT: { args: ['logical_expression'], description: 'The opposite of a logical value.' },
  NOW: { args: [], description: 'The current date and time.' },
  OR: {
    args: ['logical1', '[logical2, …]'],
    repeats: true,
    description: 'TRUE if any argument is true.',
  },
  POWER: { args: ['base', 'exponent'], description: 'A number raised to a power.' },
  PRODUCT: {
    args: ['factor1', '[factor2, …]'],
    repeats: true,
    description: 'The numbers multiplied together.',
  },
  RIGHT: {
    args: ['string', '[number_of_characters]'],
    description: 'The last characters of a text.',
  },
  ROUND: { args: ['value', '[places]'], description: 'Rounds to a number of decimal places.' },
  ROUNDDOWN: { args: ['value', '[places]'], description: 'Rounds towards zero.' },
  ROUNDUP: { args: ['value', '[places]'], description: 'Rounds away from zero.' },
  SPLIT: {
    args: ['text', 'delimiter', '[split_by_each]', '[remove_empty_text]'],
    description: 'Splits text at a delimiter into cells side by side.',
  },
  SQRT: { args: ['value'], description: 'The square root of a number.' },
  SUBSTITUTE: {
    args: ['text_to_search', 'search_for', 'replace_with', '[occurrence_number]'],
    description: 'Replaces text with other text.',
  },
  SUM: {
    args: ['value1', '[value2, …]'],
    repeats: true,
    description: 'The numbers added together.',
  },
  SUMIF: {
    args: ['range', 'criterion', '[sum_range]'],
    description: 'The sum of the cells that meet a criterion.',
  },
  SUMIFS: {
    args: ['sum_range', 'criteria_range1', 'criterion1', '[criteria_range2, …]', '[criterion2, …]'],
    repeats: true,
    description: 'The sum of the cells that meet every criterion.',
  },
  TEXT: {
    args: ['number', 'format'],
    description: 'A number as text in a format, e.g. "0.00" or "yyyy-mm-dd".',
  },
  TODAY: { args: [], description: "Today's date." },
  TRIM: { args: ['text'], description: 'The text without extra spaces.' },
  TRUE: { args: [], description: 'The logical value TRUE.' },
  UPPER: { args: ['text'], description: 'The text in upper case.' },
  VALUE: { args: ['text'], description: 'A text that reads as a number, as that number.' },
  VLOOKUP: {
    args: ['search_key', 'range', 'index', '[is_sorted]'],
    description: 'Finds the key in the first column and returns the value in column `index`.',
  },
  XLOOKUP: {
    args: [
      'search_key',
      'lookup_range',
      'result_range',
      '[missing_value]',
      '[match_mode]',
      '[search_mode]',
    ],
    description: 'Finds the key in a row or column and returns the matching item of another.',
  },
  YEAR: { args: ['date'], description: 'The year of a date.' },
};

/**
 * The function call the caret is in, and which of its arguments (0-based), or `null` outside one,
 * for the argument hint. `text` is the formula with its `=`.
 */
export function callAt(text: string, caret: number): { name: string; argument: number } | null {
  if (!text.startsWith('=')) return null;
  const tokens = tokenize(text.slice(1, caret), true);
  const stack: { name: string | null; argument: number }[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.type === 'function' && tokens[i + 1]?.type === '(') {
      stack.push({ name: token.name.toUpperCase(), argument: 0 });
      i++;
    } else if (token.type === '(' || token.type === '{') {
      stack.push({ name: null, argument: 0 });
    } else if (token.type === ')' || token.type === '}') {
      stack.pop();
    } else if (token.type === ',' && stack.length > 0) {
      stack[stack.length - 1].argument++;
    }
  }
  const call = stack.findLast((entry) => entry.name !== null);
  return call?.name ? { name: call.name, argument: call.argument } : null;
}
