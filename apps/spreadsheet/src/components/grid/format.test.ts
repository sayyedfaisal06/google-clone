import { describe, expect, it } from 'vitest';

import { dateToSerial, formatNumber, formatValue } from './format.ts';
import { FormulaError } from './formula/values.ts';
import { editText, parseInput } from './input.ts';

describe('formatNumber', () => {
  it('shows Automatic numbers like Sheets', () => {
    expect(formatNumber(0.1 + 0.2, undefined)).toBe('0.3');
    expect(formatNumber(1 / 3, undefined)).toBe('0.3333333333');
    expect(formatNumber(123456789012, undefined)).toBe('123456789012');
    expect(formatNumber(1.5e17, undefined)).toBe('1.5E+17');
    expect(formatNumber(1.23456789e17, undefined)).toBe('1.23457E+17');
    expect(formatNumber(1e-10, undefined)).toBe('1E-10');
  });

  it('applies number, percent, currency, scientific and date formats', () => {
    expect(formatNumber(1234.5, { type: 'number' })).toBe('1,234.50');
    expect(formatNumber(1234.5, { type: 'number', decimals: 0 })).toBe('1,235');
    expect(formatNumber(0.1234, { type: 'percent' })).toBe('12.34%');
    expect(formatNumber(-5, { type: 'currency' })).toBe('-$5.00');
    expect(formatNumber(-0.001, { type: 'currency' })).toBe('$0.00');
    expect(formatNumber(1234, { type: 'scientific' })).toBe('1.23E+03');
    const serial = dateToSerial(2026, 10, 21, 13, 5, 9);
    expect(formatNumber(serial, { type: 'date' })).toBe('2026-10-21');
    expect(formatNumber(serial, { type: 'time' })).toBe('13:05:09');
    expect(formatNumber(serial, { type: 'datetime' })).toBe('2026-10-21 13:05:09');
  });

  it('formats other values', () => {
    expect(formatValue(true, undefined)).toBe('TRUE');
    expect(formatValue(new FormulaError('#DIV/0!'), undefined)).toBe('#DIV/0!');
    expect(formatValue('text', { type: 'currency' })).toBe('text');
  });
});

describe('parseInput', () => {
  it('detects values and formats from what was typed', () => {
    expect(parseInput('42')).toEqual({ value: 42 });
    expect(parseInput('TRUE')).toEqual({ value: true });
    expect(parseInput('1,234.5')).toEqual({
      value: 1234.5,
      format: { type: 'number', decimals: 1 },
    });
    expect(parseInput('$1,234.50')).toEqual({
      value: 1234.5,
      format: { type: 'currency', decimals: 2 },
    });
    expect(parseInput('-$5')).toEqual({ value: -5, format: { type: 'currency', decimals: 2 } });
    expect(parseInput('12.5%')).toEqual({ value: 0.125, format: { type: 'percent', decimals: 1 } });
    expect(parseInput('2026-10-21')).toEqual({
      value: dateToSerial(2026, 10, 21),
      format: { type: 'date' },
    });
    expect(parseInput('10/21/2026 9:30').format).toEqual({ type: 'datetime' });
    expect(parseInput('2:30 pm')).toEqual({ value: 14.5 / 24, format: { type: 'time' } });
    expect(parseInput('2026-02-30')).toEqual({ value: '2026-02-30' });
    expect(parseInput('hello')).toEqual({ value: 'hello' });
    expect(parseInput('')).toEqual({ value: null });
  });

  it('keeps text as typed in plain-text cells', () => {
    expect(parseInput('=1+1', { type: 'text' })).toEqual({ value: '=1+1' });
    expect(parseInput('007', { type: 'text' })).toEqual({ value: '007' });
  });

  it('round-trips through the editor text', () => {
    for (const text of ['2026-10-21', '12.5%', '=SUM(A1:A2)', 'TRUE', '0.1']) {
      const parsed = parseInput(text);
      expect(editText(parsed.value, parsed.format)).toBe(text);
    }
  });
});
