import type { ResolvedTextStyle } from './styles.ts';

/** CSS pixels per point (96 dpi). */
export const PX_PER_PT = 96 / 72;

/** Superscript and subscript are drawn this much smaller, raised or lowered by these (em). */
const SCRIPT_SCALE = 0.65;
const SUPERSCRIPT_RISE = 0.35;
const SUBSCRIPT_DROP = 0.15;

/** How a run of text is drawn: its CSS font, and where its baseline is relative to the line's. */
export interface FontFace {
  font: string;
  /** Font size in px, as drawn. */
  size: number;
  /** Above and below the baseline, from the font's own metrics. */
  ascent: number;
  descent: number;
  /** Added to the baseline's y (negative raises). */
  shift: number;
}

// Docs measures with an off-screen canvas, and caches widths per font and string (§3.6). Kerning
// and ligatures are off for measuring and drawing alike, so a run drawn in one fillText is as wide
// as its characters measured one by one: that's what places the caret between them.
const context = (
  typeof OffscreenCanvas === 'undefined'
    ? document.createElement('canvas')
    : new OffscreenCanvas(1, 1)
).getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** Sets how a context draws text, the same way for measuring and painting. */
export function setTextRendering(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
) {
  ctx.fontKerning = 'none';
  ctx.textRendering = 'optimizeSpeed';
}
setTextRendering(context);

let widths = new Map<string, Map<string, number>>();
let metrics = new Map<string, { ascent: number; descent: number }>();
let faces = new WeakMap<ResolvedTextStyle, FontFace>();
/** The font last set on the context (reading it back gives the browser's spelling of it). */
let contextFont = '';

/** Forgets measurements (a web font finished loading, so text measures differently). */
export function clearMeasurements() {
  widths = new Map();
  metrics = new Map();
  faces = new WeakMap();
  contextFont = '';
}

function setFont(font: string) {
  if (contextFont === font) return;
  context.font = font;
  contextFont = font;
}

export function fontFace(style: ResolvedTextStyle): FontFace {
  let face = faces.get(style);
  if (face) return face;
  const fullSize = style.fontSize * PX_PER_PT;
  const size = style.verticalAlign ? fullSize * SCRIPT_SCALE : fullSize;
  const family = `"${style.fontFamily}", ${/mono|courier/i.test(style.fontFamily) ? 'monospace' : 'sans-serif'}`;
  const font = `${style.italic ? 'italic ' : ''}${style.bold ? 700 : 400} ${size}px ${family}`;
  const { ascent, descent } = fontMetrics(font);
  const shift =
    style.verticalAlign === 'superscript'
      ? -fullSize * SUPERSCRIPT_RISE
      : style.verticalAlign === 'subscript'
        ? fullSize * SUBSCRIPT_DROP
        : 0;
  face = { font, size, ascent, descent, shift };
  faces.set(style, face);
  return face;
}

function fontMetrics(font: string): { ascent: number; descent: number } {
  let found = metrics.get(font);
  if (!found) {
    setFont(font);
    const measured = context.measureText('Hg');
    found = { ascent: measured.fontBoundingBoxAscent, descent: measured.fontBoundingBoxDescent };
    metrics.set(font, found);
  }
  return found;
}

/** The advance of `text` (one character, or a surrogate pair) in `font`. */
export function charWidth(font: string, text: string): number {
  let byChar = widths.get(font);
  if (!byChar) {
    byChar = new Map();
    widths.set(font, byChar);
  }
  let width = byChar.get(text);
  if (width === undefined) {
    setFont(font);
    width = context.measureText(text).width;
    byChar.set(text, width);
  }
  return width;
}
