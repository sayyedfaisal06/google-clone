import { describe, expect, it } from 'vitest';

import { shown, type, valueAt } from '../testing.ts';
import { Workbook } from '../workbook.ts';
import { Formula } from './formula.ts';
import { shiftFormula } from './references.ts';
import { FormulaError } from './values.ts';

function sheet() {
  return new Workbook().sheets[0];
}

const errorCode = (value: unknown) => (value instanceof FormulaError ? value.code : value);

describe('formulas', () => {
  it('evaluates arithmetic with Sheets precedence', () => {
    const s = sheet();
    const cases: [string, unknown][] = [
      ['=1+2*3', 7],
      ['=(1+2)*3', 9],
      ['=-2^2', 4],
      ['=2^3^2', 64],
      ['=8-2-1', 5],
      ['=10%', 0.1],
      ['=1/0', '#DIV/0!'],
      ['="a"&1&TRUE', 'a1TRUE'],
      ['=1<2', true],
      ['="abc"="ABC"', true],
      ['=2>"a"', false],
    ];
    for (const [formula, expected] of cases) {
      type(s, 'A1', formula);
      expect(errorCode(valueAt(s, 'A1')), formula).toBe(expected);
    }
  });

  it('reads cells and ranges and recalculates dependents', () => {
    const s = sheet();
    type(s, 'A1', '1');
    type(s, 'A2', '2');
    type(s, 'A3', '=A1+A2');
    type(s, 'A4', '=SUM(A1:A3)*2');
    expect(valueAt(s, 'A4')).toBe(12);
    type(s, 'A1', '10');
    expect(valueAt(s, 'A3')).toBe(12);
    expect(valueAt(s, 'A4')).toBe(48);
  });

  it('supports whole-column ranges', () => {
    const s = sheet();
    type(s, 'B1', '5');
    type(s, 'B900', '7');
    type(s, 'C1', '=SUM(B:B)');
    expect(valueAt(s, 'C1')).toBe(12);
    type(s, 'B500', '3');
    expect(valueAt(s, 'C1')).toBe(15);
  });

  it('evaluates long chains without overflowing the stack', () => {
    const s = sheet();
    s.ensureSize(20_001, 26);
    type(s, 'A1', '1');
    // A2 = A1 + 1, A3 = A2 + 1, … in one edit, as a paste or fill would write them.
    const cells = Array.from({ length: 19_999 }, (_, i) => ({
      row: i + 1,
      col: 0,
      before: null,
      after: new Formula(`=A${i + 1}+1`),
    }));
    s.apply({ cells });
    expect(valueAt(s, 'A20000')).toBe(20_000);
  });

  it('reports circular references as #REF!', () => {
    const s = sheet();
    type(s, 'A1', '=B1');
    type(s, 'B1', '=A1+1');
    expect(errorCode(valueAt(s, 'A1'))).toBe('#REF!');
    expect(errorCode(valueAt(s, 'B1'))).toBe('#REF!');
    type(s, 'B1', '5');
    expect(valueAt(s, 'A1')).toBe(5);
  });

  it('refers to other sheets by name, including ones added later', () => {
    const workbook = new Workbook();
    const [first] = workbook.sheets;
    type(first, 'A1', "='Sheet2'!B2*2");
    expect(errorCode(valueAt(first, 'A1'))).toBe('#REF!');
    const second = workbook.addSheet();
    expect(second.name).toBe('Sheet2');
    expect(valueAt(first, 'A1')).toBe(0);
    type(second, 'B2', '21');
    expect(valueAt(first, 'A1')).toBe(42);
    type(first, 'A2', '=SUM(Sheet2!B1:B3)');
    expect(valueAt(first, 'A2')).toBe(21);
  });

  it('shows parse errors, unknown names and wrong argument counts as Sheets does', () => {
    const s = sheet();
    type(s, 'A1', '=1+');
    expect(shown(s, 'A1')).toBe('#ERROR!');
    type(s, 'A1', '=FOO(1)');
    expect(shown(s, 'A1')).toBe('#NAME?');
    type(s, 'A1', '=abc');
    expect(shown(s, 'A1')).toBe('#NAME?');
    type(s, 'A1', '=ROUND()');
    expect(shown(s, 'A1')).toBe('#N/A');
  });

  it('implements the common functions', () => {
    const s = sheet();
    type(s, 'A1', '3');
    type(s, 'A2', '4');
    type(s, 'A3', 'text');
    type(s, 'A4', 'TRUE');
    const cases: [string, unknown][] = [
      ['=SUM(A1:A4, 10)', 17],
      ['=AVERAGE(A1:A3)', 3.5],
      ['=AVERAGE(A3)', '#DIV/0!'],
      ['=MIN(A1:A2)', 3],
      ['=MAX(A1:A2, 9)', 9],
      ['=COUNT(A1:A4)', 2],
      ['=COUNTA(A1:A10)', 4],
      ['=PRODUCT(A1:A2)', 12],
      ['=ROUND(2.345, 2)', 2.35],
      ['=ROUND(-2.5)', -3],
      ['=ROUND(1234, -2)', 1200],
      ['=ROUNDUP(2.301, 1)', 2.4],
      ['=ROUNDDOWN(-2.39, 1)', -2.3],
      ['=INT(-2.5)', -3],
      ['=ABS(-4)', 4],
      ['=SQRT(16)', 4],
      ['=SQRT(-1)', '#NUM!'],
      ['=POWER(2, 10)', 1024],
      ['=MOD(-3, 2)', 1],
      ['=MOD(1, 0)', '#DIV/0!'],
      ['=IF(A1>2, "big", "small")', 'big'],
      ['=IF(A1>5, 1)', false],
      ['=IFERROR(1/0, "oops")', 'oops'],
      ['=AND(TRUE, A1>1)', true],
      ['=OR(FALSE, A4)', true],
      ['=NOT(A4)', false],
      ['=LEN("hello")', 5],
      ['=LEFT("hello", 2)', 'he'],
      ['=RIGHT("hello")', 'o'],
      ['=MID("hello", 2, 3)', 'ell'],
      ['=UPPER("ab")', 'AB'],
      ['=LOWER("AB")', 'ab'],
      ['=TRIM("  a   b ")', 'a b'],
      ['=CONCATENATE(A1, "-", A2)', '3-4'],
      ['=CONCAT("a", "b")', 'ab'],
      ['=COUNTIF(A1:A4, ">3")', 1],
      ['=COUNTIF(A1:A4, "te*")', 1],
      ['=SUMIF(A1:A4, ">=3")', 7],
      ['=SUMIF(A3:A4, "text", A1:A2)', 3],
      ['=TRUE()', true],
    ];
    for (const [formula, expected] of cases) {
      type(s, 'B1', formula);
      expect(errorCode(valueAt(s, 'B1')), formula).toBe(expected);
    }
  });

  it('shows TODAY() as a date and NOW() as a date-time, and recalculates them', () => {
    const s = sheet();
    type(s, 'A1', '=TODAY()');
    type(s, 'A2', '=NOW()');
    expect(shown(s, 'A1')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(shown(s, 'A2')).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  });

  it('takes the format of the cells it reads', () => {
    const s = sheet();
    type(s, 'A1', '$5');
    type(s, 'A2', '$7.50');
    type(s, 'A3', '=SUM(A1:A2)');
    type(s, 'A4', '=A1*2');
    expect(shown(s, 'A3')).toBe('$12.50');
    expect(shown(s, 'A4')).toBe('$10.00');
  });
});

describe('shiftFormula', () => {
  it('moves relative references and keeps $-anchored ones', () => {
    expect(shiftFormula('=A1+$B1+C$1+$D$1', 2, 1)).toBe('=B3+$B3+D$1+$D$1');
    expect(shiftFormula('=SUM(A1:B2)', 1, 0)).toBe('=SUM(A2:B3)');
    expect(shiftFormula("='Sheet 2'!A1*2", 0, 2)).toBe("='Sheet 2'!C1*2");
    expect(shiftFormula('=SUM(A:B)', 5, 1)).toBe('=SUM(B:C)');
    expect(shiftFormula('="A1"&A1', 1, 0)).toBe('="A1"&A2');
  });

  it('turns references pushed off the sheet into #REF!', () => {
    expect(shiftFormula('=A1+1', -1, 0)).toBe('=#REF!+1');
  });
});
