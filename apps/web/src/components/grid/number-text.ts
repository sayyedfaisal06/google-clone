/**
 * A number as Sheets' Automatic format shows it: integers in full, other numbers to 10
 * significant digits, and very large or small numbers in E notation.
 */
export function generalNumber(n: number): string {
  if (n === 0) return '0';
  const abs = Math.abs(n);
  if (abs >= 1e15 || abs < 1e-9) return exponential(n, 5, true);
  if (Number.isInteger(n)) return String(n);
  const text = String(Number(n.toPrecision(10)));
  return text.includes('e') ? exponential(n, 5, true) : text;
}

/** E notation with a two-digit exponent, e.g. `1.23E+03`. `trim` drops trailing mantissa zeros. */
export function exponential(n: number, decimals: number, trim = false): string {
  const [mantissa, exponent] = n.toExponential(decimals).split('e');
  const digits = trim && mantissa.includes('.') ? mantissa.replace(/\.?0+$/, '') : mantissa;
  const power = Number(exponent);
  return `${digits}E${power < 0 ? '-' : '+'}${String(Math.abs(power)).padStart(2, '0')}`;
}
