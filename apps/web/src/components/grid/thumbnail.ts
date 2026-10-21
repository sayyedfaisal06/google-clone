import type { SheetModel } from './model.ts';
import { cellFont } from './text.ts';

/** The picture's size in device pixels (its card shows it at half this, 208 × 160). */
const WIDTH = 416;
const HEIGHT = 320;
/** Sheet px to picture px: about five columns and twenty rows fit. */
const SCALE = 0.8;
const GRIDLINE = '#e1e1e1';

/**
 * A picture of the top-left of a sheet, as PNG, for the spreadsheet's card on the home page (as
 * Sheets shows one): fills, gridlines and text, with text running on over empty cells to its
 * right. `null` if the browser can't draw it.
 */
export function sheetThumbnail(sheet: SheetModel): Promise<Blob | null> {
  const canvas = document.createElement('canvas');
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const ctx = canvas.getContext('2d');
  if (!ctx) return Promise.resolve(null);
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  ctx.scale(SCALE, SCALE);

  const { rows, columns } = sheet;
  const fontFamily = sheet.workbook.fontFamily;
  const right = columns.indexAt(WIDTH / SCALE);
  const bottom = rows.indexAt(HEIGHT / SCALE);
  const x = (col: number) => columns.offset(col);
  const y = (row: number) => rows.offset(row);

  for (let row = 0; row <= bottom; row++) {
    for (let col = 0; col <= right; col++) {
      const fill = sheet.formatAt(row, col)?.fill;
      if (!fill) continue;
      ctx.fillStyle = fill;
      ctx.fillRect(x(col), y(row), columns.size(col), rows.size(row));
    }
  }
  ctx.strokeStyle = GRIDLINE;
  ctx.lineWidth = 1 / SCALE;
  ctx.beginPath();
  for (let col = 1; col <= right + 1; col++) {
    ctx.moveTo(x(col), 0);
    ctx.lineTo(x(col), HEIGHT / SCALE);
  }
  for (let row = 1; row <= bottom + 1; row++) {
    ctx.moveTo(0, y(row));
    ctx.lineTo(WIDTH / SCALE, y(row));
  }
  ctx.stroke();

  ctx.textBaseline = 'bottom';
  for (let row = 0; row <= bottom; row++) {
    const height = rows.size(row);
    if (height === 0) continue;
    for (let col = 0; col <= right; col++) {
      const display = sheet.getDisplay(row, col);
      if (!display?.text) continue;
      const format = sheet.formatAt(row, col);
      const align = format?.align ?? display.align;
      // Left-aligned text runs on over empty cells to its right.
      let end = col + 1;
      while (align === 'left' && end <= right && !sheet.getDisplay(row, end)?.text) end++;
      const left = x(col);
      const width = x(end) - left;
      ctx.save();
      ctx.beginPath();
      ctx.rect(left, y(row), width, height);
      ctx.clip();
      ctx.font = cellFont(format, fontFamily);
      ctx.fillStyle = format?.color ?? '#000';
      ctx.textAlign = align;
      const textX =
        align === 'left'
          ? left + 3
          : align === 'right'
            ? x(col + 1) - 3
            : left + columns.size(col) / 2;
      ctx.fillText(display.text.split('\n')[0], textX, y(row) + height - 3);
      ctx.restore();
    }
  }
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
}
