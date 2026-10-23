import { CELL_FONT_SIZE, MAX_TEXT_LENGTH, MEASURE_CACHE_SIZE } from './constants.ts';
import type { CellFormat, TextRotation } from './format.ts';

/** Line height as a multiple of the font size, and the baseline's distance below a line's top (Sheets). */
export const LINE_HEIGHT = 1.2;
export const BASELINE = 0.96;

/** Text as a cell shows it: at most MAX_TEXT_LENGTH characters, `\n` line breaks, tabs as 8 spaces. */
export function cellText(text: string): string {
  return text.slice(0, MAX_TEXT_LENGTH).replace(/\r\n?/g, '\n').replace(/\t/g, '        ');
}

/** The CSS font a cell's text is drawn in. */
export function cellFont(format: CellFormat | undefined, defaultFamily: string): string {
  const family = format?.fontFamily ? `"${format.fontFamily}", ${defaultFamily}` : defaultFamily;
  return `${format?.italic ? 'italic ' : ''}${format?.bold ? 700 : 400} ${fontSizeOf(format)}px ${family}`;
}

/**
 * The height text needs when rotated (Format > Rotation): its lines turned by the angle, or its
 * letters stacked one under another.
 */
export function rotatedHeight(text: string, font: string, size: number, rotation: TextRotation) {
  const lines = text.split('\n');
  const lineHeight = size * LINE_HEIGHT;
  if (rotation === 'vertical')
    return Math.max(...lines.map((line) => [...line].length)) * lineHeight;
  const angle = (rotation * Math.PI) / 180;
  const width = Math.max(...lines.map((line) => textWidth(line, font)));
  return width * Math.abs(Math.sin(angle)) + lines.length * lineHeight * Math.abs(Math.cos(angle));
}

export function fontSizeOf(format: CellFormat | undefined): number {
  return format?.fontSize ?? CELL_FONT_SIZE;
}

let measureContext: CanvasRenderingContext2D | null | undefined;
/** Measured widths by font and text, least recently used first. */
const widths = new Map<string, number>();

/**
 * Width of `text` in CSS px when drawn in `font`. Cached, so scrolling only measures newly visible
 * strings. Without a canvas (unit tests) it estimates from the font size.
 */
export function textWidth(text: string, font: string): number {
  const key = `${font}\u0000${text}`;
  const cached = widths.get(key);
  if (cached !== undefined) {
    // Re-insert so the Map's insertion order tracks recency.
    widths.delete(key);
    widths.set(key, cached);
    return cached;
  }

  if (measureContext === undefined) {
    measureContext =
      typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d');
  }
  let width: number;
  if (measureContext) {
    measureContext.font = font;
    width = measureContext.measureText(text).width;
  } else {
    width = text.length * (Number(/(\d+(?:\.\d+)?)px/.exec(font)?.[1]) || CELL_FONT_SIZE) * 0.55;
  }
  if (widths.size >= MEASURE_CACHE_SIZE) {
    const oldest = widths.keys().next();
    if (!oldest.done) widths.delete(oldest.value);
  }
  widths.set(key, width);
  return width;
}

/**
 * The lines `text` is drawn as: split at line breaks and, given a `width`, wrapped to it at spaces
 * (a word wider than the line is broken anywhere, as Sheets' "wrap" does).
 */
export function textLines(text: string, font: string, width: number | null): string[] {
  const paragraphs = text.split('\n');
  if (width === null) return paragraphs;
  const lines: string[] = [];
  for (const paragraph of paragraphs) {
    let line = '';
    // Each word keeps the spaces after it, so a line can end in spaces without wrapping them.
    for (const word of paragraph.match(/\S*\s*/g) ?? []) {
      if (!word) continue;
      if (textWidth((line + word).trimEnd(), font) <= width) {
        line += word;
        continue;
      }
      if (line) lines.push(line.trimEnd());
      line = word;
      while (line.trimEnd() && textWidth(line.trimEnd(), font) > width) {
        const fit = longestFit(line, font, width);
        lines.push(line.slice(0, fit));
        line = line.slice(fit);
      }
    }
    lines.push(line.trimEnd());
  }
  return lines;
}

/** Where each of `text`'s lines (from textLines) starts in it. */
export function lineOffsets(text: string, lines: readonly string[]): number[] {
  const offsets: number[] = [];
  let at = 0;
  // Lines are the text's own characters in order, less the spaces and line breaks between them.
  for (const line of lines) {
    const start = Math.max(at, text.indexOf(line, at));
    offsets.push(start);
    at = start + line.length;
  }
  return offsets;
}

/**
 * `text` cut short to fit `width`, ending in "…", as Sheets cuts a chip's text; when not even one
 * letter and "…" fit, just the first letter, or nothing.
 */
export function fitText(text: string, font: string, width: number): string {
  if (textWidth(text, font) <= width) return text;
  const chars = [...text];
  // The most letters (keeping at least two off) that fit with "…".
  let low = 0;
  let high = chars.length - 2;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (textWidth(`${chars.slice(0, mid).join('')}…`, font) <= width) low = mid;
    else high = mid - 1;
  }
  if (low > 0) return `${chars.slice(0, low).join('')}…`;
  return chars[0] && textWidth(chars[0], font) <= width ? chars[0] : '';
}

/** How many leading characters of `text` fit in `width` (at least one). */
function longestFit(text: string, font: string, width: number): number {
  let low = 1;
  let high = text.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (textWidth(text.slice(0, mid), font) <= width) low = mid;
    else high = mid - 1;
  }
  return low;
}
