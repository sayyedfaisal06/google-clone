import { MAX_TEXT_LENGTH, MEASURE_CACHE_SIZE } from './constants.ts';

/** Text as the single line a cell shows: line breaks become spaces; tabs become 8 spaces. */
export function singleLine(text: string): string {
  return text
    .slice(0, MAX_TEXT_LENGTH)
    .replace(/\r\n?|\n/g, ' ')
    .replace(/\t/g, '        ');
}

/** Measures text in one font, with an LRU cache so scrolling only measures newly visible strings. */
export class TextMeasurer {
  readonly #ctx: CanvasRenderingContext2D;
  readonly #cache = new Map<string, number>();

  constructor(font: string) {
    const ctx = document.createElement('canvas').getContext('2d');
    if (!ctx) throw new Error('Canvas 2D is not supported');
    ctx.font = font;
    this.#ctx = ctx;
  }

  width(text: string): number {
    const cached = this.#cache.get(text);
    if (cached !== undefined) {
      // Re-insert so the Map's insertion order tracks recency.
      this.#cache.delete(text);
      this.#cache.set(text, cached);
      return cached;
    }

    const width = this.#ctx.measureText(text).width;
    if (this.#cache.size >= MEASURE_CACHE_SIZE) {
      const oldest = this.#cache.keys().next();
      if (!oldest.done) this.#cache.delete(oldest.value);
    }
    this.#cache.set(text, width);
    return width;
  }
}
