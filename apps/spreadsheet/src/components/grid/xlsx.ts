import type * as ExcelJs from 'exceljs';

import { CELL_FONT_SIZE, DEFAULT_COLUMN_WIDTH, DEFAULT_ROW_HEIGHT } from './constants.ts';
import { compactFormat, dateToSerial } from './format.ts';
import type { Border, BorderStyle, CellBorders, CellFormat, FormatType } from './format.ts';
import { Formula } from './formula/formula.ts';
import { FormulaError } from './formula/values.ts';
import type {
  CellChange,
  Edit,
  FormatChange,
  HiddenChange,
  NoteChange,
  SizeChange,
  TabLook,
} from './model.ts';
import type { CellRange } from './selection.ts';
import { columnIndex } from './formula/tokenize.ts';
import type { NamedRange, Workbook } from './workbook.ts';
import { columnLabel } from './labels.ts';
import { LINK_COLOR, linkPlace, linkTarget, wholeLink } from './links.ts';

/** ExcelJS, loaded only when a file is imported or exported (it isn't in the main bundle). */
async function loadExcelJs(): Promise<typeof ExcelJs> {
  const lib = await import('exceljs');
  // The browser build is UMD: its exports may come as the default export.
  return (
    lib.Workbook ? lib : (lib as unknown as { default: typeof ExcelJs }).default
  ) as typeof ExcelJs;
}

/** Points to CSS px (fonts and row heights), and Excel's column width (characters) to px. */
const PX_PER_PT = 4 / 3;
const columnPx = (chars: number) => Math.round(chars * 7 + 5);
const columnChars = (px: number) => Math.max(1, (px - 5) / 7);

const BORDER_TO_XLSX: Record<BorderStyle, ExcelJs.BorderStyle> = {
  thin: 'thin',
  medium: 'medium',
  thick: 'thick',
  dashed: 'dashed',
  dotted: 'dotted',
  double: 'double',
};

/** Our number formats as Excel number formats. */
function numFmt(format: CellFormat): string | undefined {
  const decimals = format.decimals ?? 2;
  const fraction = decimals > 0 ? `.${'0'.repeat(decimals)}` : '';
  switch (format.type) {
    case 'number':
      return `#,##0${fraction}`;
    case 'percent':
      return `0${fraction}%`;
    case 'currency':
      return `$#,##0${fraction}`;
    case 'scientific':
      return `0${fraction}E+00`;
    case 'date':
      return 'yyyy-mm-dd';
    case 'time':
      return 'hh:mm:ss';
    case 'datetime':
      return 'yyyy-mm-dd hh:mm:ss';
    case 'text':
      return '@';
    default:
      return undefined;
  }
}

/** An Excel number format as one of ours (the closest), or undefined for General. */
function formatOf(pattern: string | undefined): CellFormat | undefined {
  if (!pattern || /^general$/i.test(pattern)) return undefined;
  if (pattern === '@') return { type: 'text' };
  const bare = pattern.replace(/"[^"]*"|\[[^\]]*\]|\\./g, '');
  const decimals = /\.(0+)/.exec(bare)?.[1].length ?? 0;
  const hasDate = /[yd]/i.test(bare) || /m{3,}/i.test(bare);
  const hasTime = /[hs]/i.test(bare);
  let type: FormatType | undefined;
  if (hasDate && hasTime) type = 'datetime';
  else if (hasDate) type = 'date';
  else if (hasTime) type = 'time';
  else if (/E[+-]/i.test(bare)) type = 'scientific';
  else if (bare.includes('%')) type = 'percent';
  else if (/[$€£¥]/.test(pattern)) type = 'currency';
  else if (/[0#]/.test(bare)) type = 'number';
  if (!type) return undefined;
  return ['date', 'time', 'datetime'].includes(type) ? { type } : { type, decimals };
}

const hex = (argb: string | undefined) =>
  argb && /^[\da-f]{8}$/i.test(argb) ? `#${argb.slice(2).toLowerCase()}` : undefined;
const argb = (color: string) => `FF${color.replace('#', '').toUpperCase().padStart(6, '0')}`;

/** A cell's style as one of our formats. */
function styleOf(cell: ExcelJs.Cell): CellFormat | undefined {
  const { font, fill, alignment, border } = cell;
  const format: CellFormat = { ...formatOf(cell.numFmt) };
  if (font) {
    format.bold = font.bold || undefined;
    format.italic = font.italic || undefined;
    format.underline = font.underline ? true : undefined;
    format.strikethrough = font.strike || undefined;
    if (font.size && Math.round(font.size * PX_PER_PT) !== CELL_FONT_SIZE) {
      format.fontSize = Math.round(font.size * PX_PER_PT);
    }
    if (font.name && font.name !== 'Calibri' && font.name !== 'Arial')
      format.fontFamily = font.name;
    format.color = hex(font.color?.argb);
  }
  if (fill?.type === 'pattern' && fill.pattern === 'solid') format.fill = hex(fill.fgColor?.argb);
  if (alignment) {
    const horizontal = alignment.horizontal;
    if (horizontal === 'left' || horizontal === 'center' || horizontal === 'right') {
      format.align = horizontal;
    }
    if (alignment.vertical === 'top' || alignment.vertical === 'middle') {
      format.verticalAlign = alignment.vertical;
    }
    if (alignment.wrapText) format.wrap = 'wrap';
    // Excel's rotation is the same as Sheets': degrees counter-clockwise, or stacked.
    const rotation = alignment.textRotation;
    if (rotation === 'vertical' || (typeof rotation === 'number' && rotation !== 0)) {
      format.rotation = rotation;
    }
  }
  if (border) {
    const borders: CellBorders = {};
    for (const side of ['top', 'right', 'bottom', 'left'] as const) {
      const line = border[side];
      if (!line?.style) continue;
      const style = (Object.entries(BORDER_TO_XLSX).find(([, x]) => x === line.style)?.[0] ??
        'thin') as BorderStyle;
      borders[side] = { style, color: hex(line.color?.argb) ?? '#000000' };
    }
    if (Object.keys(borders).length > 0) format.borders = borders;
  }
  return compactFormat(format);
}

/** A cell's value from Excel: numbers, text, booleans, dates (as serials), formulas, errors. */
function inputOf(cell: ExcelJs.Cell): CellChange['after'] {
  const value = cell.value;
  if (value === null || value === undefined) return null;
  if (typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean') {
    return value;
  }
  if (value instanceof Date) {
    return dateToSerial(
      value.getUTCFullYear(),
      value.getUTCMonth() + 1,
      value.getUTCDate(),
      value.getUTCHours(),
      value.getUTCMinutes(),
      value.getUTCSeconds(),
    );
  }
  if ('formula' in value && value.formula) return new Formula(`=${value.formula}`);
  if ('sharedFormula' in value && value.sharedFormula) {
    // A copy of a shared formula: Excel gives its own formula for the cell when it can.
    const formula = (cell as unknown as { formula?: string }).formula;
    if (formula) return new Formula(`=${formula}`);
  }
  if ('result' in value) return inputOf({ value: value.result } as ExcelJs.Cell);
  if ('richText' in value) return value.richText.map((part) => part.text).join('');
  if ('text' in value) {
    // A link's text can be rich text too.
    const text: unknown = value.text;
    return typeof text === 'object' && text && 'richText' in text
      ? (text as ExcelJs.CellRichTextValue).richText.map((part) => part.text).join('')
      : String(text);
  }
  if ('error' in value) return String(value.error);
  return String(value);
}

/**
 * A cell's link (Insert > Hyperlink in Excel), if it's one we'd follow: a web address, or a place in
 * the file (`#'Sheet 1'!A1`, which Workbook.addSheets points at the sheet it becomes).
 */
function linkOf(cell: ExcelJs.Cell): string | undefined {
  const { value } = cell;
  const hyperlink =
    value && typeof value === 'object' && 'hyperlink' in value ? value.hyperlink : undefined;
  return (hyperlink && linkTarget(hyperlink)) || undefined;
}

/** The sheets of an .xlsx file, ready for Workbook.addSheets. */
export async function readXlsx(
  data: ArrayBuffer,
): Promise<{ name: string; rows: number; columns: number; content: Edit; tab: TabLook }[]> {
  const ExcelJS = await loadExcelJs();
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(data);
  const sheets: { name: string; rows: number; columns: number; content: Edit; tab: TabLook }[] = [];
  book.eachSheet((ws) => {
    const cells: CellChange[] = [];
    const formats: FormatChange[] = [];
    const notes: NoteChange[] = [];
    const sizes: SizeChange[] = [];
    const hidden: HiddenChange[] = [];
    let rows = 0;
    let columns = 0;
    ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      const r = rowNumber - 1;
      rows = Math.max(rows, rowNumber);
      if (row.height) {
        const height = Math.round(row.height * PX_PER_PT);
        if (height !== DEFAULT_ROW_HEIGHT)
          sizes.push({ axis: 'rows', index: r, before: undefined, after: height });
      }
      if (row.hidden) hidden.push({ axis: 'rows', index: r, before: false, after: true });
      row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
        const c = colNumber - 1;
        const input = inputOf(cell);
        const link = linkOf(cell);
        const style = styleOf(cell);
        const format = link ? { ...style, link } : style;
        if (input !== null) {
          cells.push({ row: r, col: c, before: null, after: input });
          columns = Math.max(columns, colNumber);
        }
        if (format) formats.push({ row: r, col: c, before: undefined, after: format });
        const note = cell.note;
        if (note) {
          const text = typeof note === 'string' ? note : note.texts?.map((t) => t.text).join('');
          if (text) notes.push({ row: r, col: c, before: undefined, after: text });
        }
      });
    });
    ws.columns?.forEach((column, i) => {
      if (column.width) {
        const width = columnPx(column.width);
        if (width !== DEFAULT_COLUMN_WIDTH)
          sizes.push({ axis: 'columns', index: i, before: undefined, after: width });
      }
      if (column.hidden) hidden.push({ axis: 'columns', index: i, before: false, after: true });
    });
    const merges: CellRange[] = [];
    for (const ref of (ws.model as { merges?: string[] }).merges ?? []) {
      const range = parseRef(ref);
      if (range) merges.push(range);
    }
    const view = ws.views?.[0] as { state?: string; xSplit?: number; ySplit?: number } | undefined;
    const frozen: [number, number] =
      view?.state === 'frozen' ? [view.ySplit ?? 0, view.xSplit ?? 0] : [0, 0];
    const tabColor = (ws.properties as { tabColor?: { argb?: string } }).tabColor?.argb;
    sheets.push({
      name: ws.name,
      // Excel's hidden and "very hidden" sheets are both hidden here.
      tab: { color: tabColor ? (hex(tabColor) ?? null) : null, hidden: ws.state !== 'visible' },
      rows: Math.max(rows, 1000),
      columns: Math.max(columns, 26),
      content: {
        cells,
        formats,
        notes,
        sizes,
        hidden,
        merges: { before: [], after: merges },
        frozen: { before: [0, 0], after: frozen },
      },
    });
  });
  return sheets;
}

/** `A1:B2` (or `A1`) as a range. */
function parseRef(ref: string): CellRange | null {
  const match = /^\$?([A-Z]+)\$?(\d+)(?::\$?([A-Z]+)\$?(\d+))?$/i.exec(ref);
  if (!match) return null;
  const [top, bottom] = [Number(match[2]) - 1, Number(match[4] ?? match[2]) - 1];
  const [left, right] = [columnIndex(match[1]), columnIndex(match[3] ?? match[1])];
  return {
    top: Math.min(top, bottom),
    bottom: Math.max(top, bottom),
    left: Math.min(left, right),
    right: Math.max(left, right),
  };
}

/** The workbook as an .xlsx file: values, formulas, formats, sizes, merges, notes and names. */
export async function writeXlsx(workbook: Workbook): Promise<Blob> {
  const ExcelJS = await loadExcelJs();
  const book = new ExcelJS.Workbook();
  for (const sheet of workbook.sheets) {
    const ws = book.addWorksheet(sheet.name, {
      state: sheet.tab.hidden ? 'hidden' : 'visible',
      properties: sheet.tab.color ? { tabColor: { argb: argb(sheet.tab.color) } } : {},
      views:
        sheet.frozenRows || sheet.frozenColumns
          ? [{ state: 'frozen', xSplit: sheet.frozenColumns, ySplit: sheet.frozenRows }]
          : [],
    });
    /** Cells exported with links (text, or =HYPERLINK), which look like links in Excel too. */
    const linked: [number, number][] = [];
    for (const [row, col, input] of sheet.allCells()) {
      const cell = ws.getCell(row + 1, col + 1);
      const display = sheet.getDisplay(row, col);
      if (display?.links && wholeLink(display.text, display.links) !== null) {
        if (input instanceof Formula || typeof input === 'string') linked.push([row, col]);
      }
      if (input instanceof Formula) {
        const result = sheet.getValue(row, col);
        cell.value = {
          formula: input.text.slice(1),
          result: result instanceof FormulaError ? { error: result.code } : (result ?? undefined),
        } as ExcelJs.CellFormulaValue;
        continue;
      }
      // Excel links whole cells of text: one linked in parts links to its first link.
      const link = typeof input === 'string' ? display?.links?.[0]?.link : undefined;
      cell.value = link ? { text: input as string, hyperlink: xlsxLink(workbook, link) } : input;
    }
    const used = { top: 0, left: 0, bottom: sheet.rowCount - 1, right: sheet.columnCount - 1 };
    for (const [row, col, format] of sheet.formatsIn(used)) {
      applyStyle(ws.getCell(row + 1, col + 1), format);
    }
    for (const [row, col] of linked) {
      const cell = ws.getCell(row + 1, col + 1);
      const format = sheet.formatAt(row, col);
      cell.font = {
        ...cell.font,
        color: { argb: argb(format?.color ?? LINK_COLOR) },
        underline: format?.underline ?? true,
      };
    }
    for (const [row, col, note] of sheet.notesIn(used)) ws.getCell(row + 1, col + 1).note = note;
    for (let col = 0; col < sheet.columnCount; col++) {
      const width = sheet.sizeOverride('columns', col);
      const column = ws.getColumn(col + 1);
      if (width !== undefined) column.width = columnChars(width);
      if (sheet.isColumnHidden(col)) column.hidden = true;
    }
    for (let row = 0; row < sheet.rowCount; row++) {
      const height = sheet.sizeOverride('rows', row);
      if (height === undefined && !sheet.isHidden('rows', row)) continue;
      const xlsxRow = ws.getRow(row + 1);
      if (height !== undefined) xlsxRow.height = height / PX_PER_PT;
      if (sheet.isHidden('rows', row)) xlsxRow.hidden = true;
    }
    for (const merge of sheet.merges) {
      ws.mergeCells(merge.top + 1, merge.left + 1, merge.bottom + 1, merge.right + 1);
    }
  }
  for (const named of workbook.namedRanges) book.definedNames.add(namedRef(named), named.name);
  const buffer = await book.xlsx.writeBuffer();
  return new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
}

/**
 * A link as Excel writes one: a place in the file as `#'Sheet 1'!$A$1` (with `$`, which ExcelJS
 * leaves to the link's target rather than also writing it as an in-file location).
 */
function xlsxLink(workbook: Workbook, link: string): string {
  const place = linkPlace(workbook, link);
  if (!place) return link;
  const { top, left, bottom, right } = place.range ?? { top: 0, left: 0, bottom: 0, right: 0 };
  const cell = (row: number, col: number) => `$${columnLabel(col)}$${row + 1}`;
  const cells =
    top === bottom && left === right
      ? cell(top, left)
      : `${cell(top, left)}:${cell(bottom, right)}`;
  return `#'${place.sheet.name.replace(/'/g, "''")}'!${cells}`;
}

function namedRef({ sheet, range }: NamedRange): string {
  const cell = (row: number, col: number) => `$${columnLabel(col)}$${row + 1}`;
  return `'${sheet.name.replace(/'/g, "''")}'!${cell(range.top, range.left)}:${cell(range.bottom, range.right)}`;
}

function applyStyle(cell: ExcelJs.Cell, format: CellFormat) {
  const fmt = numFmt(format);
  if (fmt) cell.numFmt = fmt;
  const font: Partial<ExcelJs.Font> = {};
  if (format.bold) font.bold = true;
  if (format.italic) font.italic = true;
  if (format.underline) font.underline = true;
  if (format.strikethrough) font.strike = true;
  if (format.fontSize) font.size = format.fontSize / PX_PER_PT;
  if (format.fontFamily) font.name = format.fontFamily;
  if (format.color) font.color = { argb: argb(format.color) };
  if (Object.keys(font).length > 0) cell.font = font;
  if (format.fill) {
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: argb(format.fill) } };
  }
  if (format.align || format.verticalAlign || format.wrap === 'wrap' || format.rotation) {
    cell.alignment = {
      horizontal: format.align,
      vertical: format.verticalAlign,
      wrapText: format.wrap === 'wrap' || undefined,
      textRotation: format.rotation,
    };
  }
  if (format.borders) {
    const side = (border: Border | undefined) =>
      border && { style: BORDER_TO_XLSX[border.style], color: { argb: argb(border.color) } };
    cell.border = {
      top: side(format.borders.top),
      right: side(format.borders.right),
      bottom: side(format.borders.bottom),
      left: side(format.borders.left),
    };
  }
}
