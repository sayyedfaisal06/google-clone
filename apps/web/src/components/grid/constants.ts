/** Row-header width and column-header height, in CSS px. */
export const HEADER_WIDTH = 46;
export const HEADER_HEIGHT = 24;

export const DEFAULT_ROW_HEIGHT = 21;
export const DEFAULT_COLUMN_WIDTH = 100;

/** Sheet size limits (same as Excel: 1,048,576 rows, columns up to XFD). */
export const MAX_ROWS = 1_048_576;
export const MAX_COLUMNS = 16_384;
/** Rows/columns added when scrolling comes within one viewport of the end. */
export const ROW_GROWTH = 1000;
export const COLUMN_GROWTH = 26;

/** Smallest and largest row height / column width, in CSS px (same as Sheets). */
export const MIN_SIZE = 2;
export const MAX_SIZE = 2000;
/** How close (in CSS px) the pointer must be to a header boundary to resize it. */
export const RESIZE_HANDLE = 5;

export const CELL_FONT_SIZE = 13;
export const HEADER_FONT_SIZE = 11;
export const CELL_PADDING = { top: 2, right: 3, bottom: 2, left: 3 } as const;
/** Horizontal space in a cell not available to text: padding on both sides plus the gridline. */
export const CELL_H_INSET = CELL_PADDING.left + CELL_PADDING.right + 1;

/** Largest range that can be copied, or filled by tiling a paste (same as Sheets). */
export const MAX_CLIPBOARD_CELLS = 1_000_000;
export const MAX_HISTORY = 1000;

/**
 * Largest scroll spacer we create (2^24 - 1 px). Browsers cap element sizes (Firefox at about
 * 17.9M px), so beyond this the scroll position is mapped proportionally onto the content.
 */
export const MAX_SCROLL_SIZE = 16_777_215;

/** How many columns overflowing text may spill across. Also bounds the scan for spill sources. */
export const MAX_SPILL_COLUMNS = 100;

export const MEASURE_CACHE_SIZE = 50_000;
export const MAX_TEXT_LENGTH = 50_000;
/** Colours for references in a formula being edited: `--grid-ref-0` … in Grid.module.css. */
export const REFERENCE_COLORS = 7;
