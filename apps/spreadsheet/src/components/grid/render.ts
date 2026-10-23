import { iconPath } from '@spreedsheet-ai/ui/icon-paths';
import type { IconName } from '@spreedsheet-ai/ui/icon-paths';

import {
  CELL_FONT_SIZE,
  CELL_H_INSET,
  CELL_PADDING,
  HEADER_HEIGHT,
  HEADER_WIDTH,
  MAX_SPILL_COLUMNS,
} from './constants.ts';
import type { Alignment, Border, CellFormat, TextRotation } from './format.ts';
import { columnLabel } from './labels.ts';
import type { GridLayout, Pane } from './layout.ts';
import type { Axis, CellDisplay } from './model.ts';
import type { CellPosition, CellRange, Selection } from './selection.ts';
import { mixColors } from './conditional.ts';
import { LINK_COLOR, wholeLink } from './links.ts';
import type { LinkRun } from './links.ts';
import {
  BASELINE,
  cellFont,
  fitText,
  fontSizeOf,
  LINE_HEIGHT,
  lineOffsets,
  textLines,
  textWidth,
} from './text.ts';
import type { GridTheme } from './types.ts';

/*
 * Coordinates:
 * - CSS px: layout and text. Text is drawn under `scale(dpr)`.
 * - Device px: rects and lines, drawn with an identity transform and snapped to whole pixels so
 *   1px gridlines stay crisp. A gridline occupies the last device pixel(s) before its boundary,
 *   i.e. inside the row above / the column to the left.
 *
 * Layers within the cells, as in Sheets: backgrounds, gridlines, borders, text.
 */

/** Gridline width in CSS px, which cell content loses at its right and bottom edges. */
const GRIDLINE = 1;
/** Width of the line between frozen and scrolling rows/columns, in CSS px. */
const FREEZE_LINE = 2;
/** Size of the triangles marking hidden rows in the row headers. */
export const HIDDEN_MARKER = 5;
/** Red of the corner marking data that fails validation (as in Sheets). */
const INVALID_MARK = '#d93025';
/** Yellow of the corner marking open comments (as in Sheets). */
const COMMENT_MARK = '#fbbc04';
/** Size of a filter button, and its gap from the cell's right edge (CSS px). */
export const FILTER_BUTTON = 16;
export const FILTER_BUTTON_INSET = 3;

/** A chip in a cell (a dropdown option shown as a chip), with its colours. */
export interface CellChip {
  text: string;
  fill: string;
  color: string;
}

/** A smart chip as its cell shows it (see SmartChip): its text and what goes before it. */
export type CellSmartChip =
  | { kind: 'person'; text: string; initials: string; color: string }
  | { kind: 'file' | 'date'; text: string }
  | { kind: 'rating'; value: number };

/** What a cell shows besides its text: corner marks, a dropdown arrow or chips, a checkbox. */
export interface CellMarks {
  /** Has a note: a black corner, top right. */
  note?: boolean;
  /** Has open comments: a yellow corner, top right. */
  comment?: boolean;
  /** Fails its data validation: a red corner, top right. */
  invalid?: boolean;
  /** Has a dropdown with the arrow style: an arrow at the right. */
  dropdown?: boolean;
  /** Has a dropdown with the chip style: the chosen options (none: an empty chip). */
  chips?: readonly CellChip[];
  /** The dropdown takes several options (its chips go side by side). */
  multiple?: boolean;
  /** Is a checkbox: whether it's ticked. */
  checkbox?: boolean;
  /** Shows its value as a smart chip (instead of its text). */
  smartChip?: CellSmartChip;
}

/**
 * The checkbox or chip under the mouse: its cell and, for a dropdown's chips, which one (or the
 * "⋯" that shows them all).
 */
export interface CellHover {
  row: number;
  col: number;
  chip?: number;
  more?: boolean;
  /** An arrow-style dropdown's arrow. */
  arrow?: boolean;
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A content box's top in a cell, per the cell's vertical alignment (bottom by default). */
function alignedTop(cell: Box, height: number, format: CellFormat | undefined): number {
  const vertical = format?.verticalAlign ?? 'bottom';
  if (vertical === 'top') return cell.y + CELL_PADDING.top;
  if (vertical === 'middle') return cell.y + Math.round((cell.height - height) / 2);
  return cell.y + cell.height - height - CELL_PADDING.bottom;
}

/**
 * Where a checkbox goes in its cell (`cell` excludes the gridlines): Sheets' 16px box, growing
 * with the font size, placed by the cell's alignment (centred by default).
 */
export function checkboxBox(cell: Box, format: CellFormat | undefined): Box {
  const size = Math.round((16 * fontSizeOf(format)) / CELL_FONT_SIZE);
  const align = format?.align ?? 'center';
  const x =
    align === 'left'
      ? cell.x + CELL_PADDING.left
      : align === 'right'
        ? cell.x + cell.width - size - CELL_PADDING.right
        : cell.x + Math.round((cell.width - size) / 2);
  return { x, y: alignedTop(cell, size, format), width: size, height: size };
}

/**
 * Where an arrow-style dropdown's 16px arrow goes in its cell (`cell` excludes the gridlines): 2px
 * in from the right, placed by the cell's vertical alignment (as Sheets draws it). Null when the
 * cell is too narrow for it.
 */
export function dropdownArrowBox(cell: Box, format: CellFormat | undefined): Box | null {
  if (cell.width < 19) return null;
  const vertical = format?.verticalAlign ?? 'bottom';
  const y =
    vertical === 'top'
      ? cell.y + 2
      : vertical === 'middle'
        ? cell.y + Math.round((cell.height - 16) / 2)
        : cell.y + cell.height - 18;
  return { x: cell.x + cell.width - 18, y, width: 16, height: 16 };
}

/**
 * An arrow-style dropdown's arrow, as Sheets draws it in 16px: a small triangle, and under the
 * mouse a rounded square with the triangle cut out of it.
 */
function paintDropdownArrow(
  ctx: CanvasRenderingContext2D,
  box: Box,
  color: string,
  hovered: boolean,
) {
  ctx.save();
  ctx.translate(box.x, box.y);
  ctx.scale(box.width / 16, box.height / 16);
  const path = new Path2D();
  if (hovered) path.roundRect(0, 0, 16, 16, 1.78);
  path.moveTo(12, 6);
  path.lineTo(8, 10);
  path.lineTo(4, 6);
  path.closePath();
  ctx.fillStyle = color;
  ctx.fill(path, 'evenodd');
  ctx.restore();
}

/** A chip's box, its text (cut to fit, ending in "…") and where it starts; the last has the arrow. */
export interface ChipBox extends Box {
  label: string;
  textX: number;
  arrowX: number | null;
}

const CHIP_PADDING = 8;
const CHIP_GAP = 4;
const CHIP_ARROW = 8;
/** Room after a chip's text for the dropdown arrow. */
const CHIP_ARROW_SPACE = CHIP_GAP + CHIP_ARROW + 6;

/** A single-select chip spans its cell, this far in from each side (as in Sheets). */
const SINGLE_CHIP_INSET = 6;
/** Room kept at the right of a cell whose chips don't all fit, for the "⋯" that shows them. */
const MORE_SPACE = 16;

/**
 * Where a cell's chips go, as Sheets lays them out. A single-select dropdown's chip (or the empty
 * chip, with nothing chosen) spans the cell, its arrow at the right and its text placed by the
 * cell's alignment. Several chips go left to right from the cell's left padding; when they don't
 * all fit, the last one that does is cut short with "…" (and has the arrow), the rest don't show,
 * and `more` is where the "⋯" that shows them all goes.
 */
export function chipBoxes(
  chips: readonly CellChip[],
  cell: Box,
  format: CellFormat | undefined,
  fontFamily: string,
  multiple: boolean,
): { chips: ChipBox[]; more: Box | null } {
  const size = fontSizeOf(format);
  const height = Math.round(size * 1.3);
  const y = alignedTop(cell, height, format);
  const font = cellFont({ ...format, bold: false, italic: false }, fontFamily);
  const box = (x: number, width: number, label: string, arrow: boolean): ChipBox => ({
    x,
    y,
    width,
    height,
    label,
    textX: x + CHIP_PADDING,
    arrowX: arrow ? x + width - 6 - CHIP_ARROW : null,
  });
  if (!multiple || chips.length === 0) {
    const x = cell.x + SINGLE_CHIP_INSET;
    const width = Math.max(CHIP_ARROW + 12, cell.width - 2 * SINGLE_CHIP_INSET);
    const text = chips[0]?.text ?? '';
    const room = width - CHIP_PADDING - (text ? CHIP_ARROW_SPACE : CHIP_ARROW + 6);
    const label = fitText(text, font, room);
    const spare = room - textWidth(label, font);
    const align = format?.align ?? 'left';
    const chip = box(x, width, label, true);
    chip.textX += align === 'right' ? spare : align === 'center' ? spare / 2 : 0;
    return { chips: [chip], more: null };
  }
  const left = cell.x + CELL_PADDING.left;
  let right = Math.max(left + CHIP_ARROW + 12, cell.x + cell.width - CELL_PADDING.right);
  const natural = (chip: CellChip, last: boolean) =>
    CHIP_PADDING +
    textWidth(chip.text, font) +
    (last ? (chip.text ? CHIP_ARROW_SPACE : CHIP_ARROW + 6) : CHIP_PADDING);
  const total = chips.reduce(
    (sum, chip, i) => sum + natural(chip, i === chips.length - 1) + (i > 0 ? CHIP_GAP : 0),
    0,
  );
  // Not when the cell wraps or clips its text.
  const more =
    left + total > right &&
    (format?.wrap ?? 'overflow') === 'overflow' &&
    cell.width > MORE_SPACE &&
    cell.height > 12
      ? { x: right - 15, y: cell.y + cell.height - 11, width: 14, height: 10 }
      : null;
  if (more) right -= MORE_SPACE;
  // The narrowest a cut chip gets: "…" and the arrow.
  const least = CHIP_PADDING + textWidth('…', font) + CHIP_ARROW_SPACE;
  const boxes: ChipBox[] = [];
  let x = left;
  for (let i = 0; i < chips.length; i++) {
    const chip = chips[i];
    const last = i === chips.length - 1;
    const width = natural(chip, last);
    // Room for this one in full and (unless it's the last) at least a cut-short next one.
    if (x + width + (last ? 0 : CHIP_GAP + least) <= right) {
      boxes.push(box(x, width, chip.text, last));
      x += width + CHIP_GAP;
      continue;
    }
    // The last one shown: as much of it as fits, with the arrow.
    const shown = Math.min(natural(chip, true), right - x);
    const room = shown - CHIP_PADDING - CHIP_ARROW_SPACE;
    boxes.push(box(x, shown, fitText(chip.text, font, room), true));
    break;
  }
  return { chips: boxes, more };
}

const SMART_CHIP_FILL = '#e8eaed';
const SMART_CHIP_TEXT = '#1f1f1f';
const STAR_FILLED = '#444746';
const STAR_EMPTY = '#747775';

/**
 * A person, file or date chip's box (with room for an avatar or icon), its text and where that goes.
 * The chip stays inside the cell, its text cut short with "…" when it doesn't fit.
 */
export function smartChipBox(
  chip: Exclude<CellSmartChip, { kind: 'rating' }>,
  cell: Box,
  format: CellFormat | undefined,
  fontFamily: string,
): Box & { label: string; textX: number; icon: number } {
  const size = fontSizeOf(format);
  const height = Math.round(size * 1.3);
  const icon = chip.kind === 'date' ? 0 : height - 4;
  const font = cellFont({ ...format, bold: false, italic: false }, fontFamily);
  const x = cell.x + CELL_PADDING.left;
  const textX = x + (icon ? 2 + icon + 4 : CHIP_PADDING);
  const room = cell.x + cell.width - CELL_PADDING.right - CHIP_PADDING - textX;
  const label = fitText(chip.text, font, room);
  return {
    x,
    y: alignedTop(cell, height, format),
    width: textX - x + textWidth(label, font) + CHIP_PADDING,
    height,
    label,
    textX,
    icon,
  };
}

/** A rating's five stars (Sheets' 16px icons, larger with the font), from the cell's left. */
export function ratingStars(cell: Box, format: CellFormat | undefined): Box[] {
  const size = Math.round((16 * fontSizeOf(format)) / CELL_FONT_SIZE);
  const y = alignedTop(cell, size, format);
  return Array.from({ length: 5 }, (_, i) => ({
    x: cell.x + CELL_PADDING.left + i * (size + 2),
    y,
    width: size,
    height: size,
  }));
}

const iconPaths = new Map<IconName, Path2D>();
/** A Material Symbols icon filled into a box (its paths are drawn for 0 -960 960 960). */
function paintIcon(ctx: CanvasRenderingContext2D, name: IconName, box: Box, color: string) {
  let path = iconPaths.get(name);
  if (!path) {
    path = new Path2D(iconPath(name));
    iconPaths.set(name, path);
  }
  ctx.save();
  ctx.translate(box.x, box.y + box.height);
  ctx.scale(box.width / 960, box.height / 960);
  ctx.fillStyle = color;
  ctx.fill(path);
  ctx.restore();
}

/** A smart chip: a grey chip with an avatar (people), a file icon (files) or just text (dates). */
function paintSmartChip(
  ctx: CanvasRenderingContext2D,
  chip: CellSmartChip,
  cell: Box,
  format: CellFormat | undefined,
  fontFamily: string,
  hovered: boolean,
) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(cell.x, cell.y, cell.width, cell.height);
  ctx.clip();
  if (chip.kind === 'rating') {
    ratingStars(cell, format).forEach((star, i) => {
      const filled = i < chip.value;
      paintIcon(ctx, filled ? 'star_filled' : 'star', star, filled ? STAR_FILLED : STAR_EMPTY);
    });
    ctx.restore();
    return;
  }
  const box = smartChipBox(chip, cell, format, fontFamily);
  ctx.fillStyle = hovered ? hoverShade(SMART_CHIP_FILL) : SMART_CHIP_FILL;
  ctx.beginPath();
  ctx.roundRect(box.x, box.y, box.width, box.height, Math.min(box.height / 2, 8));
  ctx.fill();
  const iconBox = { x: box.x + 2, y: box.y + 2, width: box.icon, height: box.icon };
  if (chip.kind === 'person') {
    const r = box.icon / 2;
    ctx.fillStyle = chip.color;
    ctx.beginPath();
    ctx.arc(iconBox.x + r, iconBox.y + r, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.font = `500 ${Math.round(box.icon * 0.5)}px ${fontFamily}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(chip.initials, iconBox.x + r, iconBox.y + r + 0.5);
  } else if (chip.kind === 'file') {
    paintIcon(ctx, 'table_view', iconBox, '#0f9d58');
  }
  const size = fontSizeOf(format);
  ctx.font = cellFont({ ...format, bold: false, italic: false }, fontFamily);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = SMART_CHIP_TEXT;
  ctx.fillText(box.label, box.textX, box.y + box.height / 2 + size * 0.04);
  ctx.restore();
}

/** A chip under the mouse: its fill 10% of the way to black, as Sheets shades it. */
function hoverShade(fill: string): string {
  return mixColors(fill, '#000000', 0.1);
}

/** WCAG contrast ratio of two `#rrggbb` colours (1 to 21). */
function contrast(a: string, b: string): number {
  const luminance = (color: string) => {
    const [r, g, bl] = [1, 3, 5].map((i) => {
      const c = (parseInt(color.slice(i, i + 2), 16) || 0) / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

/**
 * `color` made darker (or lighter) in steps of 10% lightness until its contrast with `background`
 * is over `least`; black (or white) if no step gets there.
 */
function standOut(color: string, background: string, darker: boolean, least: number): string {
  if (contrast(color, background) > least) return color;
  const [h, sat, l] = toHsl(color);
  for (let light = l; light >= 0 && light <= 1; light += darker ? -0.1 : 0.1) {
    const step = fromHsl(h, sat, light);
    if (contrast(step, background) > least) return step;
  }
  return darker ? '#000000' : '#ffffff';
}

function toHsl(color: string): [number, number, number] {
  const [r, g, b] = [1, 3, 5].map((i) => (parseInt(color.slice(i, i + 2), 16) || 0) / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const sat = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h =
    max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h / 6, sat, l];
}

function fromHsl(h: number, sat: number, l: number): string {
  const q = l < 0.5 ? l * (1 + sat) : l + sat - l * sat;
  const p = 2 * l - q;
  const channel = (t: number) => {
    const u = t < 0 ? t + 1 : t > 1 ? t - 1 : t;
    const v =
      u < 1 / 6
        ? p + (q - p) * 6 * u
        : u < 1 / 2
          ? q
          : u < 2 / 3
            ? p + (q - p) * (2 / 3 - u) * 6
            : p;
    return Math.round(v * 255)
      .toString(16)
      .padStart(2, '0');
  };
  return `#${channel(h + 1 / 3)}${channel(h)}${channel(h - 1 / 3)}`;
}

/** Contrast a checkbox needs with its cell (Sheets' minimum); one step more when hovered. */
const CHECKBOX_CONTRAST = 3;

/**
 * A checkbox's colour in a cell without a text colour (and a dropdown arrow's), worked out from
 * the cell's fill as Sheets does: the fill darkened, or a pale tint of it lightened, until it stands
 * out (whichever stands out more), so grey on white. Hovered, it's a step further (darker on light
 * fills).
 */
function checkboxColor(fill: string, hovered: boolean): string {
  const least = CHECKBOX_CONTRAST;
  const darker = standOut(fill, fill, true, least);
  const lighter = standOut(mixColors(fill, '#ffffff', 0.8), fill, false, least);
  const [dark, light] = [contrast(darker, fill), contrast(lighter, fill)];
  if (dark < least && light < least) return '#000000';
  if (!hovered) return dark > light ? darker : lighter;
  return dark > light
    ? standOut(fill, fill, true, least + 1)
    : standOut('#ffffff', fill, false, least + 1);
}

/**
 * Sheets' checkbox, drawn from its paths in a 16px box: a rounded square that is a 1.75px frame
 * when unticked, and filled with the tick cut out of it when ticked.
 */
function paintCheckbox(ctx: CanvasRenderingContext2D, box: Box, checked: boolean, color: string) {
  ctx.save();
  ctx.translate(box.x, box.y);
  ctx.scale(box.width / 16, box.height / 16);
  const path = new Path2D();
  path.roundRect(0, 0, 16, 16, 1.78);
  if (checked) {
    path.moveTo(6.125, 12.25);
    path.lineTo(1.75, 7.875);
    path.lineTo(2.98375, 6.64125);
    path.lineTo(6.125, 9.77375);
    path.lineTo(12.76625, 3.1325);
    path.lineTo(14, 4.375);
    path.closePath();
  } else {
    path.rect(1.75, 1.75, 12.25, 12.25);
  }
  ctx.fillStyle = color;
  ctx.fill(path, 'evenodd');
  ctx.restore();
}

/** Chips with rounded ends (radius up to 8px), their text, and the arrow in the last one. */
function paintChips(
  ctx: CanvasRenderingContext2D,
  chips: readonly CellChip[],
  cell: Box,
  format: CellFormat | undefined,
  fontFamily: string,
  multiple: boolean,
  hover: CellHover | null,
) {
  const { chips: boxes, more } = chipBoxes(chips, cell, format, fontFamily, multiple);
  const size = fontSizeOf(format);
  ctx.save();
  ctx.beginPath();
  ctx.rect(cell.x, cell.y, cell.width, cell.height);
  ctx.clip();
  ctx.font = cellFont({ ...format, bold: false, italic: false }, fontFamily);
  ctx.textBaseline = 'middle';
  boxes.forEach((box, i) => {
    const chip = chips[i] ?? { text: '', fill: '#e8eaed', color: '#000000' };
    ctx.fillStyle = i === hover?.chip ? hoverShade(chip.fill) : chip.fill;
    ctx.beginPath();
    ctx.roundRect(box.x, box.y, box.width, box.height, Math.min(box.height / 2, 8));
    ctx.fill();
    ctx.fillStyle = chip.color;
    if (box.label) ctx.fillText(box.label, box.textX, box.y + box.height / 2 + size * 0.04);
    if (box.arrowX !== null) {
      const cy = box.y + box.height / 2;
      ctx.beginPath();
      ctx.moveTo(box.arrowX, cy - 2);
      ctx.lineTo(box.arrowX + CHIP_ARROW, cy - 2);
      ctx.lineTo(box.arrowX + CHIP_ARROW / 2, cy + 2);
      ctx.closePath();
      ctx.fill();
    }
  });
  // "⋯": three dots, on grey when hovered (as Sheets draws it).
  if (more) {
    if (hover?.more) {
      ctx.fillStyle = '#d9d9d9';
      ctx.beginPath();
      ctx.roundRect(more.x, more.y, more.width, more.height, 2);
      ctx.fill();
    }
    ctx.fillStyle = '#000000';
    ctx.beginPath();
    for (const dot of [4, 7, 10]) {
      ctx.moveTo(more.x + dot + 0.8, more.y + 7);
      ctx.arc(more.x + dot, more.y + 7, 0.8, 0, Math.PI * 2);
    }
    ctx.fill();
  }
  ctx.restore();
}

export interface PaintInput {
  ctx: CanvasRenderingContext2D;
  dpr: number;
  layout: GridLayout;
  display: (row: number, col: number) => CellDisplay | null;
  /** A cell's format as drawn (with conditional formatting applied): fill, borders and font. */
  style: (row: number, col: number) => CellFormat | undefined;
  merges: readonly CellRange[];
  hiddenRows: ReadonlySet<number>;
  hiddenColumns: ReadonlySet<number>;
  /**
   * The cell open in the editor. It counts as filled, so neighbours' text stops at it, and its own
   * text isn't drawn (the editor shows it).
   */
  editing: CellPosition | null;
  /** Used to highlight the headers of selected rows/columns. */
  selection: Selection;
  theme: GridTheme;
  /** Font family of cells without one of their own. */
  fontFamily: string;
  /** Marks for the cells in `range` (only cells that have some), by `row:col`. */
  marks: (range: CellRange) => Map<string, CellMarks>;
  /** Drawn a shade darker, as in Sheets. */
  hover: CellHover | null;
  /** The filter: buttons go in its first row; `active` columns are filtered. */
  filter: { range: CellRange; active: ReadonlySet<number> } | null;
  headerFont: string;
  headerSelectedFont: string;
}

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** One line of text to draw, at its baseline. */
interface TextRun {
  text: string;
  x: number;
  y: number;
  width: number;
  font: string;
  size: number;
  color: string;
  underline: boolean;
  strikethrough: boolean;
  clip: Rect | null;
  /** Rotated text: `x`/`y` are from this centre, after turning by `angle` (radians, anticlockwise). */
  rotate?: { cx: number; cy: number; angle: number };
}

/** Selection state of a row/column header: some of its cells, or all of them, are selected. */
type HeaderState = 'none' | 'partial' | 'full';

export function paintGrid(input: PaintInput): void {
  const { ctx, layout, theme } = input;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = theme.background;
  ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);

  for (const pane of layout.panes()) {
    if (pane.width > 0 && pane.height > 0) paintCells(input, pane);
  }
  paintHeaders(input);
  paintFreezeLines(input);
}

function edges(start: number, end: number, position: (index: number) => number): number[] {
  const result: number[] = [];
  for (let i = start; i <= end; i++) result.push(position(i));
  return result;
}

function findMerge(merges: readonly CellRange[], row: number, col: number): CellRange | undefined {
  return merges.find((m) => row >= m.top && row <= m.bottom && col >= m.left && col <= m.right);
}

function paintCells(input: PaintInput, pane: Pane) {
  const { ctx, dpr, layout, theme } = input;
  const px = (cssPx: number) => Math.round(cssPx * dpr);
  const lineWidth = Math.max(1, Math.round(dpr));
  const clipLeft = px(pane.x);
  const clipTop = px(pane.y);
  const clipRight = px(pane.x + pane.width);
  const clipBottom = px(pane.y + pane.height);

  ctx.save();
  ctx.beginPath();
  ctx.rect(clipLeft, clipTop, clipRight - clipLeft, clipBottom - clipTop);
  ctx.clip();

  // Area past the last row/column.
  ctx.fillStyle = theme.outsideBackground;
  const right = px(layout.paneX(layout.columns.count, pane.scrolledX));
  const bottom = px(layout.paneY(layout.rows.count, pane.scrolledY));
  if (right < clipRight) ctx.fillRect(right, clipTop, clipRight - right, clipBottom - clipTop);
  if (bottom < clipBottom)
    ctx.fillRect(clipLeft, bottom, clipRight - clipLeft, clipBottom - bottom);

  if (pane.rowEnd > pane.rowStart && pane.colEnd > pane.colStart) {
    const rowEdges = edges(pane.rowStart, pane.rowEnd, (row) => layout.paneY(row, pane.scrolledY));
    const colEdges = edges(pane.colStart, pane.colEnd, (col) => layout.paneX(col, pane.scrolledX));
    const visible = {
      top: pane.rowStart,
      bottom: pane.rowEnd - 1,
      left: pane.colStart,
      right: pane.colEnd - 1,
    };
    const merges = input.merges.filter(
      (m) =>
        m.top <= visible.bottom &&
        m.bottom >= visible.top &&
        m.left <= visible.right &&
        m.right >= visible.left,
    );
    const mergeAt = (row: number, col: number) => findMerge(merges, row, col);

    const slants = findSlants(input, pane);
    paintFills(input, pane, rowEdges, colEdges, merges, slants);

    // Lay out text first: overflowing text hides the gridlines it covers.
    const runs: TextRun[] = [];
    const hiddenBoundaries = new Map<number, Set<number>>();
    for (let r = pane.rowStart; r < pane.rowEnd; r++) {
      const i = r - pane.rowStart;
      const height = rowEdges[i + 1] - rowEdges[i];
      if (height <= 0) continue;
      layoutRow(input, pane, r, rowEdges[i], height, input.merges, slants, {
        runs,
        hiddenBoundaries,
      });
    }
    for (const merge of merges) layoutMerge(input, pane, merge, runs);
    // A slanted cell's top runs over the column(s) it leans into, hiding their gridlines.
    for (const [key, angle] of slants) {
      const [row, col] = key.split(':').map(Number);
      const shape = slantShape(input, pane, slants, row, col, angle);
      let hidden = hiddenBoundaries.get(row);
      if (!hidden) {
        hidden = new Set();
        hiddenBoundaries.set(row, hidden);
      }
      // Boundary `b` is the left edge of column `b`.
      if (shape.shiftRight > 0) {
        const reach = shape.right + shape.shiftRight;
        for (let b = col + 1; b <= layout.columns.count; b++) {
          if (layout.paneX(b, pane.scrolledX) >= reach) break;
          hidden.add(b);
        }
      } else if (shape.shift < 0) {
        const reach = shape.left + shape.shift;
        for (let b = col; b > 0; b--) {
          if (layout.paneX(b, pane.scrolledX) <= reach) break;
          hidden.add(b);
        }
      }
    }

    const half = lineWidth / 2;
    const gridlines = new Path2D();
    const lineLeft = px(colEdges[0]);
    const lineRight = px(colEdges[colEdges.length - 1]);
    for (let r = pane.rowStart; r < pane.rowEnd; r++) {
      const i = r - pane.rowStart;
      if (rowEdges[i + 1] === rowEdges[i]) continue;
      const y = px(rowEdges[i + 1]) - half;
      // Leave gaps where a merged cell spans this row boundary.
      let x = lineLeft;
      const gaps = merges
        .filter((m) => m.top <= r && m.bottom > r)
        .map((m) => [
          px(layout.paneX(m.left, pane.scrolledX)),
          px(layout.paneX(m.right + 1, pane.scrolledX)),
        ])
        .sort((a, b) => a[0] - b[0]);
      for (const [from, to] of gaps) {
        if (from > x) {
          gridlines.moveTo(x, y);
          gridlines.lineTo(Math.min(from, lineRight), y);
        }
        x = Math.max(x, to);
      }
      if (x < lineRight) {
        gridlines.moveTo(x, y);
        gridlines.lineTo(lineRight, y);
      }
    }
    for (let c = pane.colStart; c < pane.colEnd; c++) {
      // A hidden column's line would double up with its neighbour's.
      if (colEdges[c - pane.colStart + 1] === colEdges[c - pane.colStart]) continue;
      const x = px(colEdges[c - pane.colStart + 1]) - half;
      for (let r = pane.rowStart; r < pane.rowEnd; r++) {
        const i = r - pane.rowStart;
        if (rowEdges[i + 1] === rowEdges[i] || hiddenBoundaries.get(r)?.has(c + 1)) continue;
        const merge = mergeAt(r, c);
        if (merge && c < merge.right) continue;
        // Broken at every horizontal line so each semi-transparent junction pixel is painted once.
        gridlines.moveTo(x, px(rowEdges[i]));
        gridlines.lineTo(x, px(rowEdges[i + 1]) - lineWidth);
      }
    }
    ctx.lineWidth = lineWidth;
    ctx.strokeStyle = theme.gridLine;
    ctx.stroke(gridlines);

    paintBorders(input, pane, slants);
    paintSlantedBorders(input, pane, slants);
    paintText(ctx, dpr, runs);
    paintMarks(input, pane);
    paintFilterButtons(input, pane);
  }
  ctx.restore();
}

/** Corner marks (notes, invalid data), dropdown arrows and checkboxes of the visible cells. */
function paintMarks(input: PaintInput, pane: Pane) {
  const { ctx, dpr, layout, theme } = input;
  const marks = input.marks({
    top: pane.rowStart,
    bottom: pane.rowEnd - 1,
    left: pane.colStart,
    right: pane.colEnd - 1,
  });
  if (marks.size === 0) return;
  ctx.save();
  ctx.scale(dpr, dpr);
  for (const [key, mark] of marks) {
    const [row, col] = key.split(':').map(Number);
    const merge = findMerge(input.merges, row, col);
    const left = layout.paneX(merge?.left ?? col, pane.scrolledX);
    const top = layout.paneY(merge?.top ?? row, pane.scrolledY);
    const right = layout.paneX((merge?.right ?? col) + 1, pane.scrolledX) - GRIDLINE;
    const bottom = layout.paneY((merge?.bottom ?? row) + 1, pane.scrolledY) - GRIDLINE;
    if (right <= left || bottom <= top) continue;
    const corner = (color: string, size: number) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(right - size, top);
      ctx.lineTo(right, top);
      ctx.lineTo(right, top + size);
      ctx.closePath();
      ctx.fill();
    };
    if (mark.invalid) corner(INVALID_MARK, 7);
    if (mark.comment) corner(COMMENT_MARK, 7);
    if (mark.note) corner(theme.text, 5);
    const cell = { x: left, y: top, width: right - left, height: bottom - top };
    const format = input.style(merge?.top ?? row, merge?.left ?? col);
    const hover = input.hover?.row === row && input.hover.col === col ? input.hover : null;
    const arrow = mark.dropdown ? dropdownArrowBox(cell, format) : null;
    if (arrow) {
      // Its colour comes from the fill, as a checkbox's does (the text colour doesn't count).
      const color = checkboxColor(format?.fill ?? theme.background, false);
      paintDropdownArrow(ctx, arrow, color, !!hover?.arrow);
    }
    if (mark.chips) {
      paintChips(ctx, mark.chips, cell, format, input.fontFamily, !!mark.multiple, hover);
    }
    if (mark.smartChip) {
      paintSmartChip(ctx, mark.smartChip, cell, format, input.fontFamily, hover !== null);
    }
    if (mark.checkbox !== undefined) {
      const color = format?.color ?? checkboxColor(format?.fill ?? theme.background, !!hover);
      paintCheckbox(ctx, checkboxBox(cell, format), mark.checkbox, color);
    }
  }
  ctx.restore();
}

/** Buttons in the filter's header row; a filtered column's is filled with the accent colour. */
function paintFilterButtons(input: PaintInput, pane: Pane) {
  const { ctx, dpr, layout, theme, filter } = input;
  if (!filter) return;
  const row = filter.range.top;
  if (row < pane.rowStart || row >= pane.rowEnd) return;
  const top = layout.paneY(row, pane.scrolledY);
  const height = layout.paneY(row + 1, pane.scrolledY) - top;
  const size = Math.min(FILTER_BUTTON, height - 4);
  if (size <= 4) return;
  ctx.save();
  ctx.scale(dpr, dpr);
  const first = Math.max(pane.colStart, filter.range.left);
  const last = Math.min(pane.colEnd - 1, filter.range.right);
  for (let col = first; col <= last; col++) {
    const left = layout.paneX(col, pane.scrolledX);
    const right = layout.paneX(col + 1, pane.scrolledX);
    if (right - left < size + FILTER_BUTTON_INSET * 2) continue;
    const x = right - GRIDLINE - FILTER_BUTTON_INSET - size;
    const y = top + (height - GRIDLINE - size) / 2;
    const active = filter.active.has(col);
    ctx.fillStyle = active ? theme.accent : theme.background;
    ctx.strokeStyle = active ? theme.accent : theme.headerLine;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(x + 0.5, y + 0.5, size - 1, size - 1, 3);
    ctx.fill();
    ctx.stroke();
    // A funnel when filtered, a down arrow otherwise.
    ctx.fillStyle = active ? theme.background : theme.headerText;
    ctx.beginPath();
    const cx = x + size / 2;
    const cy = y + size / 2;
    if (active) {
      ctx.moveTo(cx - 4, cy - 3);
      ctx.lineTo(cx + 4, cy - 3);
      ctx.lineTo(cx + 1, cy + 1);
      ctx.lineTo(cx + 1, cy + 4);
      ctx.lineTo(cx - 1, cy + 4);
      ctx.lineTo(cx - 1, cy + 1);
    } else {
      ctx.moveTo(cx - 3.5, cy - 1.5);
      ctx.lineTo(cx + 3.5, cy - 1.5);
      ctx.lineTo(cx, cy + 2);
    }
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

/** Slanted cells by `row:col`, with their text's angle (radians, anticlockwise). */
type Slants = ReadonlyMap<string, number>;

/** How many columns either side of a pane a slanted cell is looked for (its top can reach in). */
const SLANT_REACH = 3;

/**
 * The pane's slanted cells. Tilted text in a cell with a left or right border slants the cell, as
 * Sheets draws it: its fill and side borders lean with the text (stacked text, merged and empty
 * cells, and cells without side borders stay upright).
 */
function findSlants(input: PaintInput, pane: Pane): Map<string, number> {
  const { layout } = input;
  const slants = new Map<string, number>();
  const first = Math.max(0, pane.colStart - SLANT_REACH);
  const last = Math.min(layout.columns.count, pane.colEnd + SLANT_REACH);
  for (let row = pane.rowStart; row < pane.rowEnd; row++) {
    if (layout.rows.size(row) === 0) continue;
    for (let col = first; col < last; col++) {
      const format = input.style(row, col);
      const rotation = format?.rotation;
      if (typeof rotation !== 'number' || rotation === 0) continue;
      if (!format?.borders?.left && !format?.borders?.right) continue;
      if (layout.columns.size(col) === 0 || !input.display(row, col)?.text) continue;
      if (findMerge(input.merges, row, col)) continue;
      slants.set(`${row}:${col}`, (rotation * Math.PI) / 180);
    }
  }
  return slants;
}

/**
 * A slanted cell's outline (CSS px): its bottom edge is its own, its top edge is shifted by the row
 * height / tan(angle) (right when the text tilts up), and its top right corner meets a slanted
 * neighbour's top left one.
 */
function slantShape(
  input: PaintInput,
  pane: Pane,
  slants: Slants,
  row: number,
  col: number,
  angle: number,
) {
  const { layout } = input;
  const top = layout.paneY(row, pane.scrolledY);
  const bottom = layout.paneY(row + 1, pane.scrolledY);
  const shift = (a: number) => ((bottom - top) * Math.cos(a)) / Math.sin(a);
  const next = slants.get(`${row}:${col + 1}`);
  return {
    left: layout.paneX(col, pane.scrolledX),
    right: layout.paneX(col + 1, pane.scrolledX),
    top,
    bottom,
    shift: shift(angle),
    shiftRight: shift(next ?? angle),
  };
}

/** The nearest upright cell to a slanted one on the side it leans away from (it shows there). */
function uprightBeside(input: PaintInput, slants: Slants, row: number, col: number, angle: number) {
  const step = Math.sin(angle) > 0 ? -1 : 1;
  let other = col + step;
  while (slants.has(`${row}:${other}`)) other += step;
  return other >= 0 && other < input.layout.columns.count ? other : null;
}

/**
 * Cell backgrounds. Each is extended up and left over the gridlines before it (gridlines sit in the
 * last pixel of the previous row/column), and gridlines are drawn on top, as in Sheets. A slanted
 * cell's box shows the cell it leans away from, and its slanted shape is filled over that.
 */
function paintFills(
  input: PaintInput,
  pane: Pane,
  rowEdges: number[],
  colEdges: number[],
  merges: readonly CellRange[],
  slants: Slants,
) {
  const { ctx, dpr, layout } = input;
  const px = (cssPx: number) => Math.round(cssPx * dpr);
  const lineWidth = Math.max(1, Math.round(dpr));
  const fill = (color: string, left: number, top: number, right: number, bottom: number) => {
    ctx.fillStyle = color;
    ctx.fillRect(
      px(left) - lineWidth,
      px(top) - lineWidth,
      px(right) - px(left) + lineWidth,
      px(bottom) - px(top) + lineWidth,
    );
  };
  for (let r = pane.rowStart; r < pane.rowEnd; r++) {
    const i = r - pane.rowStart;
    if (rowEdges[i + 1] === rowEdges[i]) continue;
    for (let c = pane.colStart; c < pane.colEnd; c++) {
      if (findMerge(merges, r, c)) continue;
      const angle = slants.get(`${r}:${c}`);
      const beside = angle === undefined ? c : uprightBeside(input, slants, r, c, angle);
      const color = beside === null ? undefined : input.style(r, beside)?.fill;
      const j = c - pane.colStart;
      if (color) fill(color, colEdges[j], rowEdges[i], colEdges[j + 1], rowEdges[i + 1]);
    }
  }
  for (const merge of merges) {
    const color = input.style(merge.top, merge.left)?.fill;
    if (!color) continue;
    fill(
      color,
      layout.paneX(merge.left, pane.scrolledX),
      layout.paneY(merge.top, pane.scrolledY),
      layout.paneX(merge.right + 1, pane.scrolledX),
      layout.paneY(merge.bottom + 1, pane.scrolledY),
    );
  }
  for (const [key, angle] of slants) {
    const [row, col] = key.split(':').map(Number);
    const { left, right, top, bottom, shift, shiftRight } = slantShape(
      input,
      pane,
      slants,
      row,
      col,
      angle,
    );
    const band = { top: px(top) - lineWidth, bottom: px(bottom) };
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, band.top, ctx.canvas.width, band.bottom - band.top);
    ctx.clip();
    // Each side, from below the row to above it (the clip trims it to the row).
    const height = bottom - top;
    const at = (x: number, lean: number, y: number) => x + ((bottom - y) / height) * lean;
    const below = bottom + 2;
    const above = top - 2;
    ctx.fillStyle = input.style(row, col)?.fill ?? input.theme.background;
    ctx.beginPath();
    ctx.moveTo(px(at(left, shift, below)) - lineWidth, px(below));
    ctx.lineTo(px(at(left, shift, above)) - lineWidth, px(above));
    ctx.lineTo(px(at(right, shiftRight, above)), px(above));
    ctx.lineTo(px(at(right, shiftRight, below)), px(below));
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
}

const BORDER_WIDTH: Record<Border['style'], number> = {
  thin: 1,
  medium: 2,
  thick: 3,
  dashed: 1,
  dotted: 1,
  double: 3,
};
/** Sheets' order: dotted < dashed < solid < double. */
const BORDER_RANK: Record<Border['style'], number> = {
  dotted: 1,
  dashed: 2,
  thin: 3,
  medium: 3,
  thick: 3,
  double: 4,
};

/** Relative darkness of a `#rgb`/`#rrggbb` colour (higher is darker), 0 for anything else. */
function darkness(color: string): number {
  const hex = /^#([\da-f]{3}|[\da-f]{6})$/i.exec(color)?.[1];
  if (!hex) return 0;
  const full = hex.length === 3 ? [...hex].map((c) => c + c).join('') : hex;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16));
  return 255 * 10000 - (2126 * r + 7152 * g + 722 * b);
}

/** Where two cells give the same edge a border: the wider, then the higher style, then the darker. */
function outranks(a: Border, b: Border): boolean {
  return (
    (BORDER_WIDTH[a.style] - BORDER_WIDTH[b.style] ||
      BORDER_RANK[a.style] - BORDER_RANK[b.style] ||
      darkness(a.color) - darkness(b.color)) > 0
  );
}

/** A border's line width and dash pattern in device px (a double border is two of these lines). */
function borderLine(style: Border['style'], dpr: number, lineWidth: number) {
  return {
    width: style === 'double' ? lineWidth : Math.max(1, Math.round(BORDER_WIDTH[style] * dpr)),
    dash:
      style === 'dotted'
        ? [lineWidth, lineWidth]
        : style === 'dashed'
          ? [3 * lineWidth, 2 * lineWidth]
          : [],
  };
}

/**
 * Explicit cell borders, over the gridlines. Lines of one style are stroked as one path. A slanted
 * cell draws its own side and top borders (see paintSlantedBorders): upright side borders beside it
 * are left out, and its box's top shows the top border of the cell it leans away from.
 */
function paintBorders(input: PaintInput, pane: Pane, slants: Slants) {
  const { ctx, dpr, layout } = input;
  const px = (cssPx: number) => Math.round(cssPx * dpr);
  const lineWidth = Math.max(1, Math.round(dpr));

  // Borders by boundary: horizontal ones by row boundary then column, vertical ones the other way.
  const horizontal = new Map<number, Map<number, Border>>();
  const vertical = new Map<number, Map<number, Border>>();
  const put = (lines: typeof horizontal, line: number, index: number, border: Border) => {
    let row = lines.get(line);
    if (!row) {
      row = new Map();
      lines.set(line, row);
    }
    const current = row.get(index);
    if (!current || outranks(border, current)) row.set(index, border);
  };
  // Cells just before the pane can put a border on its first edge.
  for (let r = Math.max(0, pane.rowStart - 1); r < pane.rowEnd; r++) {
    if (layout.rows.size(r) === 0) continue;
    for (let c = Math.max(0, pane.colStart - 1); c < pane.colEnd; c++) {
      const borders = input.style(r, c)?.borders;
      if (!borders) continue;
      // Inside a merged cell only its outline counts.
      const merge = findMerge(input.merges, r, c);
      const slanted = (col: number) => slants.has(`${r}:${col}`);
      const angle = slants.get(`${r}:${c}`);
      const beside = angle === undefined ? null : uprightBeside(input, slants, r, c, angle);
      const top =
        angle === undefined
          ? borders.top
          : beside === null
            ? undefined
            : input.style(r, beside)?.borders?.top;
      if (top && (!merge || r === merge.top)) put(horizontal, r, c, top);
      if (borders.bottom && (!merge || r === merge.bottom))
        put(horizontal, r + 1, c, borders.bottom);
      if (borders.left && (!merge || c === merge.left) && !slanted(c) && !slanted(c - 1)) {
        put(vertical, c, r, borders.left);
      }
      if (borders.right && (!merge || c === merge.right) && !slanted(c) && !slanted(c + 1)) {
        put(vertical, c + 1, r, borders.right);
      }
    }
  }
  if (horizontal.size === 0 && vertical.size === 0) return;

  const paths = new Map<string, { path: Path2D; width: number; dash: number[]; color: string }>();
  const add = (border: Border, across: boolean, edge: number, from: number, to: number) => {
    const style = border.style;
    // Lines are centred on the gridline they replace; a double border is two thin lines.
    const { width, dash } = borderLine(style, dpr, lineWidth);
    const span = style === 'double' ? 3 * lineWidth : width;
    const start = edge - lineWidth - Math.floor((span - lineWidth) / 2);
    const offsets = style === 'double' ? [0, 2 * lineWidth] : [0];
    const key = `${width}|${dash.join()}|${border.color}`;
    let entry = paths.get(key);
    if (!entry) {
      entry = { path: new Path2D(), width, dash, color: border.color };
      paths.set(key, entry);
    }
    for (const offset of offsets) {
      const at = start + offset + width / 2;
      if (across) {
        entry.path.moveTo(from, at);
        entry.path.lineTo(to, at);
      } else {
        entry.path.moveTo(at, from);
        entry.path.lineTo(at, to);
      }
    }
  };
  for (const [line, cells] of horizontal) {
    const y = px(layout.paneY(line, pane.scrolledY));
    for (const [col, border] of cells) {
      const x1 = px(layout.paneX(col, pane.scrolledX)) - lineWidth;
      add(border, true, y, x1, px(layout.paneX(col + 1, pane.scrolledX)));
    }
  }
  for (const [line, cells] of vertical) {
    const x = px(layout.paneX(line, pane.scrolledX));
    for (const [row, border] of cells) {
      const y1 = px(layout.paneY(row, pane.scrolledY)) - lineWidth;
      add(border, false, x, y1, px(layout.paneY(row + 1, pane.scrolledY)));
    }
  }
  ctx.save();
  for (const { path, width, dash, color } of paths.values()) {
    ctx.lineWidth = width;
    ctx.setLineDash(dash);
    ctx.strokeStyle = color;
    ctx.stroke(path);
  }
  ctx.restore();
}

/**
 * A slanted cell's borders, as Sheets draws them: its left and right borders along its slanted
 * sides and its top border along its shifted top (its bottom border stays upright). Where two
 * slanted cells meet, the right one's left border is the line between them.
 */
function paintSlantedBorders(input: PaintInput, pane: Pane, slants: Slants) {
  if (slants.size === 0) return;
  const { ctx, dpr } = input;
  const px = (cssPx: number) => Math.round(cssPx * dpr);
  const lineWidth = Math.max(1, Math.round(dpr));
  const half = lineWidth / 2;
  for (const [key, angle] of slants) {
    const [row, col] = key.split(':').map(Number);
    const borders = input.style(row, col)?.borders;
    if (!borders) continue;
    const { left, right, top, bottom, shift, shiftRight } = slantShape(
      input,
      pane,
      slants,
      row,
      col,
      angle,
    );
    // A slanted neighbour on the right draws the line between them.
    const rightBorder = slants.has(`${row}:${col + 1}`) ? undefined : borders.right;
    // In device px, centred on the gridline pixel before each edge.
    const line = (
      border: Border,
      x1: number,
      y1: number,
      x2: number,
      y2: number,
      extend: boolean,
    ) => {
      const { width, dash } = borderLine(border.style, dpr, lineWidth);
      const [ax, ay, bx, by] = [px(x1) - half, px(y1) - half, px(x2) - half, px(y2) - half];
      const [dx, dy] = extend ? [bx - ax, by - ay] : [0, 0];
      const length = Math.hypot(bx - ax, by - ay) || 1;
      // A double border is two lines, either side of the edge.
      const offsets = border.style === 'double' ? [-lineWidth, lineWidth] : [0];
      ctx.lineWidth = width;
      ctx.setLineDash(dash);
      ctx.strokeStyle = border.color;
      ctx.beginPath();
      for (const offset of offsets) {
        const [ox, oy] = [(-(by - ay) / length) * offset, ((bx - ax) / length) * offset];
        ctx.moveTo(ax - dx + ox, ay - dy + oy);
        ctx.lineTo(bx + dx + ox, by + dy + oy);
      }
      ctx.stroke();
    };
    ctx.save();
    // The sides run past the row both ways and are trimmed to it.
    ctx.beginPath();
    ctx.rect(0, px(top) - 2 * lineWidth, ctx.canvas.width, px(bottom) - px(top) + 2 * lineWidth);
    ctx.clip();
    if (borders.left) line(borders.left, left, bottom, left + shift, top, true);
    if (rightBorder) line(rightBorder, right, bottom, right + shiftRight, top, true);
    if (borders.top) line(borders.top, left + shift, top, right + shiftRight, top, false);
    ctx.restore();
  }
}

/** A format as linked text is drawn in: link blue (unless it has a colour of its own), underlined. */
function linkStyle(format: CellFormat | undefined): CellFormat {
  return { ...format, color: format?.color ?? LINK_COLOR, underline: format?.underline ?? true };
}

function textColor(format: CellFormat | undefined, theme: GridTheme): string {
  return format?.color ?? theme.text;
}

function underlined(format: CellFormat | undefined): boolean {
  return format?.underline ?? false;
}

/** A line's parts (from its start, `offset` into the cell's text) in and out of the links. */
function lineParts(line: string, offset: number, links: readonly LinkRun[]) {
  const parts: { start: number; end: number; linked: boolean }[] = [];
  let at = 0;
  for (const run of links) {
    const start = Math.max(run.start - offset, at);
    const end = Math.min(run.end - offset, line.length);
    if (end <= start) continue;
    if (start > at) parts.push({ start: at, end: start, linked: false });
    parts.push({ start, end, linked: true });
    at = end;
  }
  if (at < line.length) parts.push({ start: at, end: line.length, linked: false });
  return parts;
}

/**
 * Where a block of text starts below its region's top: at the bottom by default, and at the top
 * when taller than the region (as in Sheets).
 */
function blockOffset(format: CellFormat | undefined, height: number, blockHeight: number): number {
  const room = height - CELL_PADDING.top - CELL_PADDING.bottom;
  const vertical = format?.verticalAlign ?? 'bottom';
  if (blockHeight > room || vertical === 'top') return CELL_PADDING.top;
  if (vertical === 'middle') {
    return Math.max(CELL_PADDING.top, Math.floor((height - GRIDLINE - blockHeight) / 2));
  }
  return height - blockHeight - CELL_PADDING.bottom;
}

/**
 * The link under a point (CSS px) in a cell's box, as its text is laid out there: anywhere in a cell
 * linked as a whole, else the linked part of the text under the point (none for rotated text).
 */
export function linkAtPoint(
  cell: CellDisplay,
  format: CellFormat | undefined,
  fontFamily: string,
  box: { x: number; y: number; width: number; height: number },
  point: { x: number; y: number },
): LinkRun | null {
  const links = cell.links ?? [];
  if (links.length === 0) return null;
  if (wholeLink(cell.text, links) !== null) return links[0];
  const inside =
    point.x >= box.x &&
    point.x < box.x + box.width &&
    point.y >= box.y &&
    point.y < box.y + box.height;
  if (!inside || format?.rotation) return null;
  const font = cellFont(format, fontFamily);
  const lines = textLines(
    cell.text,
    font,
    format?.wrap === 'wrap' ? box.width - CELL_H_INSET : null,
  );
  const lineHeight = fontSizeOf(format) * LINE_HEIGHT;
  const top = box.y + blockOffset(format, box.height, lines.length * lineHeight);
  const i = Math.floor((point.y - top) / lineHeight);
  const line = lines[i];
  if (line === undefined) return null;
  const x = point.x - textX(cell.align, box.x, box.width, textWidth(line, font));
  if (x < 0) return null;
  for (let k = 1; k <= line.length; k++) {
    if (textWidth(line.slice(0, k), font) < x) continue;
    const at = lineOffsets(cell.text, lines)[i] + k - 1;
    return links.find((run) => run.start <= at && at < run.end) ?? null;
  }
  return null;
}

/** x for a line of `textWidth` in a region, per alignment (centred text doesn't spill). */
function textX(align: Alignment, left: number, width: number, textWidth: number): number {
  if (align === 'right') return left + width - CELL_PADDING.right - GRIDLINE - textWidth;
  if (align === 'center') return left + CELL_PADDING.left + (width - CELL_H_INSET - textWidth) / 2;
  return left + CELL_PADDING.left;
}

/**
 * Text runs for a cell's lines in `region`, aligned per its format: vertically bottom by default,
 * and pushed to the top when taller than the region (as in Sheets). Clipped to the region when it
 * doesn't fit.
 */
function layoutText(
  input: PaintInput,
  runs: TextRun[],
  cell: CellDisplay,
  cellFormat: CellFormat | undefined,
  font: string,
  lines: string[],
  widths: number[],
  region: Rect,
  slanted = false,
) {
  const { align } = cell;
  const links = cell.links ?? [];
  // Text linked as a whole is all drawn as a link; else just its linked parts (unless rotated).
  const whole = links.length > 0 && wholeLink(cell.text, links) !== null;
  const format = whole ? linkStyle(cellFormat) : cellFormat;
  if (format?.rotation) {
    const { rotation } = format;
    if (slanted && rotation !== 'vertical') {
      layoutSlanted(input, runs, align, format, rotation, font, lines, widths, region);
    } else layoutRotated(input, runs, align, format, rotation, font, lines, widths, region);
    return;
  }
  const size = fontSizeOf(format);
  const lineHeight = size * LINE_HEIGHT;
  const blockHeight = lines.length * lineHeight;
  const room = region.height - CELL_PADDING.top - CELL_PADDING.bottom;
  const offset = blockOffset(format, region.height, blockHeight);
  const overflows = Math.max(...widths) > region.width - CELL_H_INSET || blockHeight > room;
  const clip = overflows
    ? { x: region.x, y: region.y, width: region.width - GRIDLINE, height: region.height - GRIDLINE }
    : null;
  const offsets = links.length > 0 && !whole ? lineOffsets(cell.text, lines) : null;
  const linked = linkStyle(format);
  lines.forEach((text, i) => {
    if (!text) return;
    const x = textX(align, region.x, region.width, widths[i]);
    const parts = offsets
      ? lineParts(text, offsets[i], links)
      : [{ start: 0, end: text.length, linked: false }];
    for (const part of parts) {
      const style = part.linked ? linked : format;
      const partText = text.slice(part.start, part.end);
      runs.push({
        text: partText,
        x: part.start === 0 ? x : x + textWidth(text.slice(0, part.start), font),
        y: region.y + offset + i * lineHeight + size * BASELINE,
        width: parts.length === 1 ? widths[i] : textWidth(partText, font),
        font,
        size,
        color: textColor(style, input.theme),
        underline: underlined(style),
        strikethrough: format?.strikethrough ?? false,
        clip,
      });
    }
  });
}

/**
 * Rotated text (Format > Rotation): the lines as a block turned by the angle and placed in the
 * region by the cell's alignment, as an upright box of the turned block's size would be; stacked
 * text has its letters one under another (each line a column). Tilted text may run over the
 * columns beside it (as in Sheets) but not past its rows.
 */
function layoutRotated(
  input: PaintInput,
  runs: TextRun[],
  align: Alignment,
  format: CellFormat,
  rotation: TextRotation,
  font: string,
  lines: string[],
  widths: number[],
  region: Rect,
) {
  const size = fontSizeOf(format);
  const lineHeight = size * LINE_HEIGHT;
  const style = {
    font,
    size,
    color: textColor(format, input.theme),
    underline: underlined(format),
    strikethrough: format.strikethrough ?? false,
  };
  const place = (width: number, height: number) => {
    const vertical = format.verticalAlign ?? 'bottom';
    return {
      x:
        align === 'right'
          ? region.x + region.width - CELL_PADDING.right - GRIDLINE - width
          : align === 'center'
            ? region.x + (region.width - GRIDLINE - width) / 2
            : region.x + CELL_PADDING.left,
      y:
        vertical === 'top'
          ? region.y + CELL_PADDING.top
          : vertical === 'middle'
            ? region.y + (region.height - GRIDLINE - height) / 2
            : region.y + region.height - CELL_PADDING.bottom - height,
    };
  };
  const rows = { y: region.y, height: region.height - GRIDLINE };

  if (rotation === 'vertical') {
    const columns = lines.map((line) => [...line]);
    const gap = size * 0.5;
    const columnWidths = columns.map((chars) =>
      Math.max(0, ...chars.map((c) => textWidth(c, font))),
    );
    const width = columnWidths.reduce((sum, w) => sum + w, 0) + gap * (columns.length - 1);
    const height = Math.max(...columns.map((chars) => chars.length)) * lineHeight;
    const { x, y } = place(width, height);
    const clip = { x: region.x, ...rows, width: region.width - GRIDLINE };
    let left = x;
    columns.forEach((chars, i) => {
      chars.forEach((char, j) => {
        const width = textWidth(char, font);
        runs.push({
          ...style,
          text: char,
          x: left + (columnWidths[i] - width) / 2,
          y: y + j * lineHeight + size * BASELINE,
          width,
          clip,
        });
      });
      left += columnWidths[i] + gap;
    });
    return;
  }

  const angle = (rotation * Math.PI) / 180;
  const width = Math.max(...widths);
  const height = lines.length * lineHeight;
  const cos = Math.abs(Math.cos(angle));
  const sin = Math.abs(Math.sin(angle));
  const boxWidth = width * cos + height * sin;
  const boxHeight = width * sin + height * cos;
  const { x, y } = place(boxWidth, boxHeight);
  const left = Math.min(region.x, x);
  const clip = {
    x: left,
    ...rows,
    width: Math.max(region.x + region.width - GRIDLINE, x + boxWidth) - left,
  };
  const rotate = { cx: x + boxWidth / 2, cy: y + boxHeight / 2, angle };
  lines.forEach((text, i) => {
    if (!text) return;
    const offset =
      align === 'right' ? width - widths[i] : align === 'center' ? (width - widths[i]) / 2 : 0;
    runs.push({
      ...style,
      text,
      x: -width / 2 + offset,
      y: -height / 2 + i * lineHeight + size * BASELINE,
      width: widths[i],
      clip,
      rotate,
    });
  });
}

/**
 * Tilted text in a slanted cell, as Sheets places it: the lines run parallel to the cell's slanted
 * sides, against its left or right side (or midway) by the alignment, at the bottom, middle or top
 * of the row; clipped to the row and the cell's slanted shape's width.
 */
function layoutSlanted(
  input: PaintInput,
  runs: TextRun[],
  align: Alignment,
  format: CellFormat,
  rotation: number,
  font: string,
  lines: string[],
  widths: number[],
  region: Rect,
) {
  const size = fontSizeOf(format);
  const lineHeight = size * LINE_HEIGHT;
  const angle = (rotation * Math.PI) / 180;
  const sin = Math.sin(angle);
  const cos = Math.cos(angle);
  const width = Math.max(...widths);
  const depth = lines.length * lineHeight;
  const bottom = region.y + region.height;
  // The lines' "down" is (sin, cos): positions across the cell are measured along it. The block of
  // lines starts at `across` (its first line's top) and is `depth` deep.
  const side = (x: number) => x * sin + bottom * cos;
  const leftSide = side(region.x);
  const rightSide = side(region.x + region.width);
  const thickness = (border: Border | undefined) => (border ? BORDER_WIDTH[border.style] : 0);
  const leftInset = CELL_PADDING.left * Math.abs(sin) + thickness(format.borders?.left);
  const rightInset =
    (CELL_PADDING.right + GRIDLINE) * Math.abs(sin) + thickness(format.borders?.right);
  const across =
    align === 'center'
      ? (leftSide + rightSide - depth) / 2
      : sin > 0
        ? align === 'right'
          ? rightSide - rightInset - depth
          : leftSide + leftInset
        : align === 'right'
          ? rightSide + rightInset
          : leftSide - leftInset - depth;
  // How far above and below the first line's top left corner the block reaches.
  const above = Math.min(0, -width * sin);
  const below = Math.max(0, -width * sin) + depth * cos;
  const vertical = format.verticalAlign ?? 'bottom';
  const room = region.height - CELL_PADDING.top - CELL_PADDING.bottom;
  const y =
    vertical === 'top' || below - above > room
      ? region.y + CELL_PADDING.top - above
      : vertical === 'middle'
        ? region.y + (region.height - GRIDLINE - (below - above)) / 2 - above
        : bottom - CELL_PADDING.bottom - below;
  const x = (across - y * cos) / sin;
  const shift = (region.height * cos) / sin;
  const left = Math.min(region.x, region.x + shift);
  const clip = {
    x: left,
    y: region.y,
    width: Math.max(region.x + region.width, region.x + region.width + shift) - left,
    height: region.height - GRIDLINE,
  };
  const rotate = { cx: x, cy: y, angle };
  lines.forEach((text, i) => {
    if (!text) return;
    const offset =
      align === 'right' ? width - widths[i] : align === 'center' ? (width - widths[i]) / 2 : 0;
    runs.push({
      text,
      x: offset,
      y: i * lineHeight + size * BASELINE,
      width: widths[i],
      font,
      size,
      color: textColor(format, input.theme),
      underline: underlined(format),
      strikethrough: format.strikethrough ?? false,
      clip,
      rotate,
    });
  });
}

/**
 * Lays out the text of one row. Text that is too wide spills into empty neighbours (left-aligned
 * text to the right, right-aligned to the left) and is clipped at the first non-empty cell, unless
 * the cell wraps or clips its text. Merged cells are drawn separately (layoutMerge) and, like the
 * cell being edited, block spilling.
 */
function layoutRow(
  input: PaintInput,
  pane: Pane,
  row: number,
  top: number,
  height: number,
  allMerges: readonly CellRange[],
  slants: Slants,
  out: { runs: TextRun[]; hiddenBoundaries: Map<number, Set<number>> },
) {
  const { layout, display, editing } = input;
  const { columns } = layout;
  const rowMerges = allMerges.filter((m) => m.top <= row && m.bottom >= row);
  const merged = (column: number) => rowMerges.some((m) => column >= m.left && column <= m.right);
  const isEditing = (column: number) => editing?.row === row && editing.col === column;
  // Hidden columns count as empty, so text spills across them.
  const isEmpty = (column: number) =>
    columns.size(column) === 0 ||
    (!merged(column) && !isEditing(column) && display(row, column) === null);
  const inDomain = (column: number) => column >= pane.colDomainStart && column < pane.colDomainEnd;
  // Only the nearest non-empty cell on each side of the view can spill into it.
  const nearestNonEmpty = (from: number, step: 1 | -1) => {
    for (let c = from, n = 0; inDomain(c) && n < MAX_SPILL_COLUMNS; c += step, n++) {
      if (!isEmpty(c)) return c;
    }
    return -1;
  };

  const candidates: number[] = [];
  const before = nearestNonEmpty(pane.colStart - 1, -1);
  if (before !== -1) candidates.push(before);
  for (let c = pane.colStart; c < pane.colEnd; c++) candidates.push(c);
  const after = nearestNonEmpty(pane.colEnd, 1);
  if (after !== -1) candidates.push(after);

  for (const column of candidates) {
    if (merged(column) || isEditing(column) || columns.size(column) === 0) continue;
    const cell = display(row, column);
    if (!cell) continue;

    const format = input.style(row, column);
    // Rotated text neither wraps nor spills.
    const wrap = format?.rotation ? 'clip' : (format?.wrap ?? 'overflow');
    const font = cellFont(format, input.fontFamily);
    const lines = textLines(
      cell.text,
      font,
      wrap === 'wrap' ? columns.size(column) - CELL_H_INSET : null,
    );
    const widths = lines.map((line) => textWidth(line, font));
    const widest = Math.max(...widths);
    let start = column;
    let end = column + 1;
    let regionWidth = columns.size(column);
    while (wrap === 'overflow' && cell.align !== 'center' && widest > regionWidth - CELL_H_INSET) {
      const next = cell.align === 'right' ? start - 1 : end;
      if (!inDomain(next) || Math.abs(next - column) > MAX_SPILL_COLUMNS || !isEmpty(next)) break;
      regionWidth += columns.size(next);
      if (cell.align === 'right') start = next;
      else end = next + 1;
    }

    const regionLeft = layout.paneX(start, pane.scrolledX);
    layoutText(
      input,
      out.runs,
      cell,
      format,
      font,
      lines,
      widths,
      { x: regionLeft, y: top, width: regionWidth, height },
      slants.has(`${row}:${column}`),
    );

    if (end - start > 1) {
      let hidden = out.hiddenBoundaries.get(row);
      if (!hidden) {
        hidden = new Set();
        out.hiddenBoundaries.set(row, hidden);
      }
      // Boundary `b` is the left edge of column `b`.
      for (let b = start + 1; b < end; b++) hidden.add(b);
    }
  }
}

/** A merged cell's text: its top-left cell's, aligned within (and clipped to) the whole merge. */
function layoutMerge(input: PaintInput, pane: Pane, merge: CellRange, runs: TextRun[]) {
  if (input.editing?.row === merge.top && input.editing.col === merge.left) return;
  const cell = input.display(merge.top, merge.left);
  if (!cell) return;
  const { layout } = input;
  const left = layout.paneX(merge.left, pane.scrolledX);
  const top = layout.paneY(merge.top, pane.scrolledY);
  const width = layout.paneX(merge.right + 1, pane.scrolledX) - left;
  const height = layout.paneY(merge.bottom + 1, pane.scrolledY) - top;
  const format = input.style(merge.top, merge.left);
  const font = cellFont(format, input.fontFamily);
  const lines = textLines(cell.text, font, format?.wrap === 'wrap' ? width - CELL_H_INSET : null);
  const widths = lines.map((line) => textWidth(line, font));
  layoutText(input, runs, cell, format, font, lines, widths, {
    x: left,
    y: top,
    width,
    height,
  });
}

/**
 * Draws the text runs. Unclipped runs are grouped by font and colour so each is set once; each
 * clipped run needs its own clip (as Sheets batches text).
 */
function paintText(ctx: CanvasRenderingContext2D, dpr: number, runs: TextRun[]) {
  if (runs.length === 0) return;
  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  const groups = new Map<string, TextRun[]>();
  for (const run of runs) {
    if (run.clip || run.rotate) continue;
    const key = `${run.font}|${run.color}`;
    const group = groups.get(key);
    if (group) group.push(run);
    else groups.set(key, [run]);
  }
  for (const group of groups.values()) {
    ctx.font = group[0].font;
    ctx.fillStyle = group[0].color;
    for (const run of group) {
      ctx.fillText(run.text, run.x, run.y);
      decorate(ctx, run);
    }
  }
  for (const run of runs) {
    if (!run.clip) continue;
    ctx.save();
    ctx.beginPath();
    ctx.rect(run.clip.x, run.clip.y, run.clip.width, run.clip.height);
    ctx.clip();
    if (run.rotate) {
      ctx.translate(run.rotate.cx, run.rotate.cy);
      ctx.rotate(-run.rotate.angle);
    }
    ctx.font = run.font;
    ctx.fillStyle = run.color;
    ctx.fillText(run.text, run.x, run.y);
    decorate(ctx, run);
    ctx.restore();
  }
  ctx.restore();
}

/** Underline and strikethrough lines, in the text's colour. */
function decorate(ctx: CanvasRenderingContext2D, run: TextRun) {
  if (!run.underline && !run.strikethrough) return;
  const thickness = Math.max(1, run.size / 14);
  if (run.underline) ctx.fillRect(run.x, run.y + run.size * 0.12, run.width, thickness);
  if (run.strikethrough) ctx.fillRect(run.x, run.y - run.size * 0.3, run.width, thickness);
}

/** A run of header labels that scroll together (or stay frozen), and its clip along the axis. */
interface HeaderSegment {
  start: number;
  end: number;
  scrolled: boolean;
  from: number;
  size: number;
}

function paintHeaders(input: PaintInput) {
  const { ctx, dpr, layout, theme } = input;
  const px = (cssPx: number) => Math.round(cssPx * dpr);
  const lineWidth = Math.max(1, Math.round(dpr));
  const half = lineWidth / 2;
  const canvasWidth = ctx.canvas.width;
  const canvasHeight = ctx.canvas.height;
  const left = px(HEADER_WIDTH);
  const top = px(HEADER_HEIGHT);

  ctx.fillStyle = theme.headerBackground;
  ctx.fillRect(0, 0, canvasWidth, top);
  ctx.fillRect(0, top, left, canvasHeight - top);

  const [rowStart, rowEnd] = layout.visibleRows();
  const [colStart, colEnd] = layout.visibleColumns();
  const columnSegments: HeaderSegment[] = [
    {
      start: 0,
      end: layout.frozenColumns,
      scrolled: false,
      from: HEADER_WIDTH,
      size: layout.frozenWidth,
    },
    { start: colStart, end: colEnd, scrolled: true, from: layout.bodyLeft, size: layout.viewWidth },
  ];
  const rowSegments: HeaderSegment[] = [
    {
      start: 0,
      end: layout.frozenRows,
      scrolled: false,
      from: HEADER_HEIGHT,
      size: layout.frozenHeight,
    },
    { start: rowStart, end: rowEnd, scrolled: true, from: layout.bodyTop, size: layout.viewHeight },
  ];
  for (const segment of columnSegments) paintHeaderSegment(input, 'columns', segment);
  for (const segment of rowSegments) paintHeaderSegment(input, 'rows', segment);

  // Borders between the headers and the cells.
  const borders = new Path2D();
  borders.moveTo(0, top - half);
  borders.lineTo(canvasWidth, top - half);
  borders.moveTo(left - half, 0);
  borders.lineTo(left - half, canvasHeight);
  ctx.lineWidth = lineWidth;
  ctx.strokeStyle = theme.headerLine;
  ctx.stroke(borders);
}

function paintHeaderSegment(input: PaintInput, axis: Axis, segment: HeaderSegment) {
  if (segment.end <= segment.start || segment.size <= 0) return;
  const { ctx, dpr, layout, theme, selection } = input;
  const hidden = axis === 'columns' ? input.hiddenColumns : input.hiddenRows;
  const px = (cssPx: number) => Math.round(cssPx * dpr);
  const lineWidth = Math.max(1, Math.round(dpr));
  const half = lineWidth / 2;
  const columns = axis === 'columns';
  const band = px(columns ? HEADER_HEIGHT : HEADER_WIDTH);
  const otherCount = columns ? layout.rows.count : layout.columns.count;
  const edge = (i: number) =>
    columns ? layout.paneX(i, segment.scrolled) : layout.paneY(i, segment.scrolled);
  // Hidden by hand or (rows) by the filter: either way the line has no size.
  const isHidden = (i: number) => hidden.has(i) || edge(i + 1) === edge(i);
  const clipStart = px(segment.from);
  const clipEnd = px(segment.from + segment.size);

  ctx.save();
  ctx.beginPath();
  if (columns) ctx.rect(clipStart, 0, clipEnd - clipStart, band);
  else ctx.rect(0, clipStart, band, clipEnd - clipStart);
  ctx.clip();

  const states: HeaderState[] = [];
  for (let i = segment.start; i < segment.end; i++) {
    const state = headerState(selection, axis, i, otherCount);
    states.push(state);
    if (state === 'none' || isHidden(i)) continue;
    ctx.fillStyle = state === 'full' ? theme.headerFullBackground : theme.headerSelectedBackground;
    const from = px(edge(i));
    const to = px(edge(i + 1));
    if (columns) ctx.fillRect(from, 0, to - from, band);
    else ctx.fillRect(0, from, band, to - from);
  }

  const separators = new Path2D();
  for (let i = segment.start; i < segment.end; i++) {
    if (isHidden(i)) continue;
    const at = px(edge(i + 1)) - half;
    if (columns) {
      separators.moveTo(at, 0);
      separators.lineTo(at, band);
    } else {
      separators.moveTo(0, at);
      separators.lineTo(band, at);
    }
  }
  ctx.lineWidth = lineWidth;
  ctx.strokeStyle = theme.headerLine;
  ctx.stroke(separators);

  ctx.scale(dpr, dpr);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const markers = new Path2D();
  for (let i = segment.start; i < segment.end; i++) {
    if (isHidden(i)) continue;
    const state = states[i - segment.start];
    ctx.font = state === 'none' ? input.headerFont : input.headerSelectedFont;
    ctx.fillStyle =
      state === 'full'
        ? theme.headerFullText
        : state === 'partial'
          ? theme.headerSelectedText
          : theme.headerText;
    const middle = (edge(i) + edge(i + 1)) / 2;
    if (columns) ctx.fillText(columnLabel(i), middle, HEADER_HEIGHT / 2);
    else ctx.fillText(String(i + 1), HEADER_WIDTH / 2, middle);

    // Triangles pointing at a band of hidden rows/columns (click them to unhide).
    if (hidden.has(i + 1)) {
      const at = edge(i + 1) - 2;
      if (columns) {
        markers.moveTo(at, 2);
        markers.lineTo(at, 2 + HIDDEN_MARKER * 2);
        markers.lineTo(at - HIDDEN_MARKER, 2 + HIDDEN_MARKER);
      } else {
        markers.moveTo(2, at);
        markers.lineTo(2 + HIDDEN_MARKER * 2, at);
        markers.lineTo(2 + HIDDEN_MARKER, at - HIDDEN_MARKER);
      }
    }
    if (i > 0 && hidden.has(i - 1)) {
      const at = edge(i) + 2;
      if (columns) {
        markers.moveTo(at, 2);
        markers.lineTo(at, 2 + HIDDEN_MARKER * 2);
        markers.lineTo(at + HIDDEN_MARKER, 2 + HIDDEN_MARKER);
      } else {
        markers.moveTo(2, at);
        markers.lineTo(2 + HIDDEN_MARKER * 2, at);
        markers.lineTo(2 + HIDDEN_MARKER, at + HIDDEN_MARKER);
      }
    }
  }
  ctx.fillStyle = theme.headerText;
  ctx.fill(markers);
  ctx.restore();
}

function headerState(
  selection: Selection,
  axis: Axis,
  index: number,
  otherCount: number,
): HeaderState {
  let state: HeaderState = 'none';
  for (const range of selection.ranges) {
    const [from, to, otherFrom, otherTo] =
      axis === 'columns'
        ? [range.left, range.right, range.top, range.bottom]
        : [range.top, range.bottom, range.left, range.right];
    if (index < from || index > to) continue;
    if (otherFrom === 0 && otherTo === otherCount - 1) return 'full';
    state = 'partial';
  }
  return state;
}

/** Lines between frozen and scrolling rows/columns, across the headers too. */
function paintFreezeLines(input: PaintInput) {
  const { ctx, dpr, layout, theme } = input;
  const width = Math.max(2, Math.round(FREEZE_LINE * dpr));
  ctx.fillStyle = theme.freezeLine;
  if (layout.frozenColumns > 0) {
    ctx.fillRect(Math.round(layout.bodyLeft * dpr) - width, 0, width, ctx.canvas.height);
  }
  if (layout.frozenRows > 0) {
    ctx.fillRect(0, Math.round(layout.bodyTop * dpr) - width, ctx.canvas.width, width);
  }
}
