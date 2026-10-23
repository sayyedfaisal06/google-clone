import { colorIndex, currentUser, initials, PERSON_COLORS } from '@spreedsheet-ai/ui/user';

import { GridMirror } from './a11y.ts';
import { CellEditor } from './cell-editor.ts';
import { htmlLinks, matchLinks, parseHtmlTable, parseTsv, toHtml, toTsv } from './clipboard.ts';
import { ConditionalStyles } from './conditional.ts';
import type { ConditionalFormat } from './conditional.ts';
import {
  adjustDecimals,
  borderEdit,
  clearEdit,
  EditBuilder,
  fillDownTarget,
  fillEdit,
  formatEdit,
  hideLinesEdit,
  inputEdit,
  mergeEdit,
  moveCellsEdits,
  pasteEdit,
  sortEdit,
  structureEdits,
  styleEdit,
  unmergeEdit,
} from './commands.ts';
import type { BorderTarget, PasteSource } from './commands.ts';
import {
  CELL_FONT_SIZE,
  CELL_H_INSET,
  COLUMN_GROWTH,
  HEADER_FONT_SIZE,
  HEADER_HEIGHT,
  HEADER_WIDTH,
  MAX_CLIPBOARD_CELLS,
  MAX_SCROLL_SIZE,
  MAX_SIZE,
  MIN_SIZE,
  REFERENCE_COLORS,
  RESIZE_HANDLE,
  ROW_GROWTH,
} from './constants.ts';
import { ContextMenu } from './context-menu.ts';
import type { SheetChart } from './chart-data.ts';
import { ChartLayer } from './charts.ts';
import { DropdownList, DropdownSuggestions, matchingOptions } from './dropdown-list.ts';
import { LinkBox, LinkPreview, RangePrompt } from './link-box.ts';
import type { LinkBoxRequest } from './link-box.ts';
import { linkPlace, rangeLink, remapRuns, wholeLink, withRun } from './links.ts';
import type { LinkRun } from './links.ts';
import styles from './Grid.module.css';
import { FilterMenu } from './filter-menu.ts';
import { Formula } from './formula/formula.ts';
import { FormulaError } from './formula/values.ts';
import type { Value } from './formula/values.ts';
import type { MenuItem } from './context-menu.ts';
import { GridControls } from './controls.ts';
import { addressRange, formatAddress, parseAddress } from './address.ts';
import type {
  EditEnd,
  FormulaSession,
  GridCommands,
  GridController,
  SmartChipSection,
} from './controller.ts';
import { compactFormat, dateToSerial, formatValue, numberFormat, serialToDate } from './format.ts';
import type { Border, CellFormat, FormatType, SmartChip } from './format.ts';
import {
  formulaReferences,
  functionSuggestions,
  lineReferenceText,
  referenceColors,
  referenceTarget,
  referenceText,
} from './formula/editing.ts';
import { FUNCTION_NAMES } from './formula/evaluate.ts';
import { callAt, FUNCTION_HELP } from './formula/help.ts';
import { quoteSheetName } from './formula/references.ts';
import type { TextReference } from './formula/editing.ts';
import { editText, parseInput } from './input.ts';
import { columnLabel } from './labels.ts';
import { GridLayout } from './layout.ts';
import type { Axis, CellInput, Edit, SheetFilter, SheetModel } from './model.ts';
import {
  clampCell,
  cycleWithin,
  dataEdge,
  dataRegion,
  DELTAS,
  moveCell,
  stepCell,
} from './navigation.ts';
import type { Direction, NavContext } from './navigation.ts';
import { cellCorner, SelectionOverlays } from './overlays.ts';
import type { OverlayReference } from './overlays.ts';
import { NoteBox } from './note-box.ts';
import { ChipCard } from './chip-card.ts';
import { SmartChipMenu } from './smart-chip-menu.ts';
import type { SmartChipItem } from './smart-chip-menu.ts';
import { CommentCard } from './comment-card.ts';
import type { CommentChange } from './comments.ts';
import {
  checkboxBox,
  chipBoxes,
  dropdownArrowBox,
  FILTER_BUTTON,
  FILTER_BUTTON_INSET,
  HIDDEN_MARKER,
  paintGrid,
  linkAtPoint,
  ratingStars,
  smartChipBox,
} from './render.ts';
import type { CellHover, CellMarks, CellSmartChip } from './render.ts';
import {
  addRange,
  cellAddress,
  containsCell,
  currentRange,
  expandToMerges,
  intersects,
  isSingleCell,
  movingCorner,
  rangeOf,
  rangesEqual,
  subtractCell,
  unionRange,
  withCurrentRange,
} from './selection.ts';
import type { CellPosition, CellRange, Selection } from './selection.ts';
import type { StructureChange } from './structure.ts';
import { lineMap, mapRange } from './structure.ts';
import { FunctionHint, FunctionSuggestions } from './suggestions.ts';
import {
  chipColors,
  chosenValues,
  dropdownOptions,
  invalidMessage,
  isChecked,
  isDropdown,
  isValid,
  validationAt,
} from './validation.ts';
import { DROPDOWN_PRESETS } from './validation.ts';
import type { DropdownRule } from './validation.ts';
import type { Validation } from './validation.ts';
import { cellFont, textLines, textWidth } from './text.ts';
import type { GridTheme } from './types.ts';
import type { Step } from './workbook.ts';

// Platform is decided from the user agent, as Sheets does.
const IS_MAC = /Mac|iPhone|iPad/.test(navigator.userAgent);
const IS_WINDOWS = navigator.userAgent.includes('Windows');

const ARROWS: Record<string, Direction> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
};

/** Ctrl+Shift+1…6 number formats, as in Sheets (Ctrl on every platform). */
const FORMAT_SHORTCUTS: Record<string, CellFormat> = {
  Digit1: { type: 'number' },
  Digit2: { type: 'time' },
  Digit3: { type: 'date' },
  Digit4: { type: 'currency' },
  Digit5: { type: 'percent' },
  Digit6: { type: 'scientific' },
};

/** Most rows/columns one resize or autofit applies to (e.g. with whole columns selected). */
const MAX_RESIZE_LINES = 10_000;
/** Space (CSS px) frozen rows/columns must leave in the view for the rest to scroll in. */
const FREEZE_ROOM = 40;
/** How far (CSS px) a touch may move and still count as a tap rather than a scroll. */
const TAP_SLOP = 10;

export interface GridElements {
  container: HTMLElement;
  canvas: HTMLCanvasElement;
  /** Holds the selection overlays. */
  overlay: HTMLElement;
  /** Transparent scroll container on top of the canvas; receives pointer input. */
  scroller: HTMLElement;
  /** Child of `scroller` sized to the sheet, so the native scrollbars span it. */
  spacer: HTMLElement;
  /** Layer above the scroller for the fill handle and touch selection handles. */
  controls: HTMLElement;
  /** Focus target and in-cell editor (see CellEditor). */
  editor: HTMLElement;
  /** Visually hidden ARIA grid of the visible cells, and a live region for announcements. */
  mirror: HTMLElement;
  announcer: HTMLElement;
}

/** What was last copied or cut, so pasting it back keeps formulas and formats and completes a cut. */
interface Clip {
  range: CellRange;
  inputs: (CellInput | null)[][];
  formats: (CellFormat | undefined)[][];
  /** The cells' values when copied, for pasting values only. */
  values: Value[][];
  text: string;
  cut: boolean;
  /** Escape hides the dashed border but the clip can still be pasted (as in Sheets). */
  visible: boolean;
}

type Drag =
  | { kind: 'select'; mode: 'cells' | Axis }
  | {
      kind: 'resize';
      axis: Axis;
      index: number;
      /** Pointer position along the axis when the drag started. */
      origin: number;
      /** Screen position of the row/column's start edge. */
      edge: number;
      startSize: number;
      size: number;
    }
  | { kind: 'fill'; source: CellRange; target: CellRange | null }
  /** Dragging a touch selection handle; `fixed` is the opposite corner. */
  | { kind: 'handle'; fixed: CellPosition }
  /**
   * Dragging selected rows/columns by their header; they'd move to start at `to`. `index` is the
   * header pressed, which a click without dragging selects on its own.
   */
  | {
      kind: 'lines';
      axis: Axis;
      from: number;
      count: number;
      to: number;
      index: number;
      dragged: boolean;
    }
  /** Dragging a freeze bar: the first `count` rows/columns would be frozen. */
  | { kind: 'freeze'; axis: Axis; count: number }
  /** Dragging the selection by its border; `grab` is the cell taken, relative to its top-left. */
  | { kind: 'move'; source: CellRange; grab: CellPosition; target: CellRange }
  /**
   * Pointing at cells while typing a formula: their reference is `text[start, end)`. `lines`
   * when pointing at row or column headers (whole rows or columns).
   */
  | {
      kind: 'reference';
      start: number;
      end: number;
      anchor: CellPosition;
      lines?: Axis;
      /** Pointing for a formula typed on another sheet (the controller's FormulaSession). */
      remote?: boolean;
    };

interface Point {
  x: number;
  y: number;
}

/**
 * Owns the grid's DOM: paints the canvas, positions the overlays, handles and editor, and handles
 * scroll, pointer, touch, keyboard and clipboard input against a SheetModel. Repaints at most once
 * per frame. Also accepts commands from the toolbar (see GridController).
 */
export class GridView implements GridCommands {
  readonly #elements: GridElements;
  readonly #ctx: CanvasRenderingContext2D;
  readonly #model: SheetModel;
  readonly #controller: GridController | null;
  readonly #theme: GridTheme;
  readonly #cellFont: string;
  readonly #headerFont: string;
  readonly #headerSelectedFont: string;
  readonly #overlays: SelectionOverlays;
  readonly #controls: GridControls;
  readonly #editor: CellEditor;
  readonly #mirror: GridMirror;
  readonly #menu: ContextMenu;
  readonly #suggestions: FunctionSuggestions;
  readonly #hint: FunctionHint;
  readonly #conditional: ConditionalStyles;
  readonly #filterMenu: FilterMenu;
  readonly #noteBox: NoteBox;
  readonly #commentCard: CommentCard;
  readonly #smartMenu: SmartChipMenu;
  /** A dropdown's options that match what's typed into its cell. */
  readonly #dropdownSuggestions: DropdownSuggestions;
  readonly #chipCard: ChipCard;
  /** Insert > Link's box, and "Select a data range" while a range to link to is picked. */
  readonly #linkBox: LinkBox;
  readonly #rangePrompt: RangePrompt;
  /** A link's card, by its cell while it's pointed at or clicked. */
  readonly #linkPreview: LinkPreview;
  #linkPreviewTimer = 0;
  /**
   * Links in the text being edited, as of `text` (see #syncEditLinks); `unlink` once the cell's own
   * link has become links on parts of its text.
   */
  #editLinks: { text: string; runs: LinkRun[]; unlink: boolean } | null = null;
  #chipCardTimer = 0;
  /** The @ menu's section, when started from Insert > Smart chips (null: every section). */
  #chipSection: SmartChipSection | null = null;
  /** The other spreadsheets, for file chips (loaded when first needed). */
  #chipFiles: { id: string; title: string }[] | null = null;
  #chipFilesLoading = false;
  #datePicker: HTMLInputElement | null = null;
  /** Formats picked up by paint format, for the next range selected with the pointer. */
  #paint: (CellFormat | undefined)[][] | null = null;
  /** The cell (`row:col`) a comment is being started on (Insert > Comment), to open the card. */
  #commenting: string | null = null;
  /** Focus the comment card's box when it next shows. */
  #focusComment = false;
  readonly #charts: ChartLayer;
  #selectedChart: number | null = null;
  /** Counts the sheet's changes, so charts redraw only when it changes. */
  #version = 0;
  readonly #dropdown: DropdownList;
  readonly #toast: HTMLElement;
  #toastTimer = 0;
  /** The cell whose note is showing on hover. */
  #hoverNote: string | null = null;
  /** The checkbox or chip under the mouse, drawn a shade darker. */
  #hover: CellHover | null = null;
  readonly #resizeObserver: ResizeObserver;
  readonly #listeners = new AbortController();
  readonly #unsubscribe: () => void;
  readonly #unsubscribeController: () => void;
  /** Row/column count when each axis last grew, so it grows once per count. */
  readonly #grownAt: Record<Axis, number> = { rows: -1, columns: -1 };
  #selection: Selection;
  #clip: Clip | null = null;
  #drag: Drag | null = null;
  #pointer: Point = { x: 0, y: 0 };
  /** A touch that may still turn out to be a tap (it selects on release if it barely moved). */
  #tap: (Point & { pointerId: number }) | null = null;
  /** Last input was touch: show corner handles instead of the fill handle. */
  #touchMode = false;
  /** Column a run of Tab presses started from; Enter returns to it (as in Sheets). */
  #tabOrigin: number | null = null;
  /** Cmd/Ctrl+A cycles: data region, whole sheet, back to the original selection. */
  #selectAllCycle: { original: Selection; stage: 1 | 2 } | null = null;
  /** References in the formula being edited, with their colours. */
  #formulaRefs: (TextReference & { color: number })[] = [];
  /** The reference last put in by clicking a cell, until the formula is typed into. */
  #pointed: { start: number; end: number } | null = null;
  /** Where arrow keys are pointing while typing a formula (`#pointed` is its reference). */
  #keyPoint: { anchor: CellPosition; cursor: CellPosition } | null = null;
  /** Escape hid the function suggestions; they stay hidden until the text changes. */
  #suggestionsDismissed = false;
  /** The editor's text is being changed by the grid (pointing or a suggestion), not by typing. */
  #replacing = false;
  /** The editor's text was typed (not the cell's own text, shown by Enter or F2). */
  #typed = false;
  /** Ctrl+Shift+V was pressed: the paste that follows is values only. */
  #pasteValuesOnly = false;
  #dpr = 1;
  /** View zoom (1 = 100%): layout is in unzoomed px; the canvas and DOM layers are scaled. */
  #zoom = 1;
  /** Unzoomed size of the view. */
  #width = 0;
  #height = 0;
  #frame = 0;
  #autoScrollFrame = 0;
  #dprQuery: MediaQueryList | null = null;
  /**
   * Last scroll position, tracked as it changes: by the time destroy() runs, React has already
   * detached the scroller, which then reports 0.
   */
  #scrollPosition = { left: 0, top: 0 };
  /** Scroll the active cell into view once the grid has a size (see ViewState.reveal). */
  #reveal = false;

  constructor(elements: GridElements, model: SheetModel, controller?: GridController) {
    // Opaque: the compositor doesn't need to blend the canvas with what's behind it.
    const ctx = elements.canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('Canvas 2D is not supported');

    this.#elements = elements;
    this.#ctx = ctx;
    this.#model = model;
    this.#controller = controller ?? null;
    this.#theme = readTheme(elements.container);
    const font = this.#theme.fontFamily;
    this.#cellFont = `${CELL_FONT_SIZE}px ${font}`;
    this.#headerFont = `${HEADER_FONT_SIZE}px ${font}`;
    this.#headerSelectedFont = `600 ${HEADER_FONT_SIZE}px ${font}`;
    model.workbook.fontFamily = font;
    this.#overlays = new SelectionOverlays(elements.overlay);
    this.#controls = new GridControls(elements.controls);
    this.#editor = new CellEditor(elements.editor);
    this.#mirror = new GridMirror(elements.mirror, elements.announcer);
    this.#menu = new ContextMenu(elements.container, () => this.focus());
    this.#conditional = new ConditionalStyles(model);
    this.#filterMenu = new FilterMenu(elements.container, () => this.focus());
    this.#noteBox = new NoteBox(elements.container, () => this.focus());
    this.#commentCard = new CommentCard(elements.container, () => this.#model.workbook.canComment);
    this.#smartMenu = new SmartChipMenu(elements.container, elements.editor);
    this.#dropdownSuggestions = new DropdownSuggestions(elements.container, elements.editor);
    this.#linkBox = new LinkBox(elements.container, () => this.focus());
    this.#rangePrompt = new RangePrompt(elements.container);
    this.#linkPreview = new LinkPreview(elements.container, (inside) => {
      clearTimeout(this.#linkPreviewTimer);
      if (!inside) this.#hideLinkPreviewSoon();
    });
    this.#chipCard = new ChipCard(elements.container, (inside) => {
      clearTimeout(this.#chipCardTimer);
      if (!inside) this.#hideChipCardSoon();
    });
    this.#charts = new ChartLayer(elements.container, {
      select: (id) => {
        this.#selectedChart = id;
        if (id === null) this.focus();
        this.#scheduleRender();
      },
      // Without edit access, charts stay as they are.
      move: (id, x, y) => this.#canEdit && this.#moveChart(id, x, y),
      resize: (id, width, height) => this.#canEdit && this.#changeChart(id, { width, height }),
      edit: (id) => this.#canEdit && this.#controller?.openChartEditor(id),
      remove: (id) => this.#canEdit && this.removeChart(id),
      shortcut: (event) => this.#onIdleKey(event),
    });
    this.#dropdown = new DropdownList(elements.container, () => this.focus());
    this.#toast = document.createElement('div');
    this.#toast.className = styles.toast;
    this.#toast.setAttribute('role', 'alert');
    this.#toast.hidden = true;
    elements.container.append(this.#toast);
    this.#hint = new FunctionHint(elements.container, elements.editor);
    this.#suggestions = new FunctionSuggestions(elements.container, elements.editor, (name) =>
      this.#acceptSuggestion(name),
    );
    // The editor shows text in the same font and line height as the canvas.
    elements.editor.style.font = this.#cellFont;
    elements.editor.style.lineHeight = '1.2';

    this.#selection = model.viewState?.selection ?? {
      ranges: [rangeOf({ row: 0, col: 0 })],
      active: { row: 0, col: 0 },
      anchor: { row: 0, col: 0 },
    };
    this.#syncSpacer();
    if (model.viewState) {
      elements.scroller.scrollLeft = model.viewState.scrollLeft;
      elements.scroller.scrollTop = model.viewState.scrollTop;
      this.#scrollPosition = { left: model.viewState.scrollLeft, top: model.viewState.scrollTop };
      this.#reveal = model.viewState.reveal ?? false;
    }

    const { container, scroller, editor, controls } = elements;
    const { signal } = this.#listeners;
    const on = <K extends keyof HTMLElementEventMap>(
      target: HTMLElement,
      type: K,
      listener: (event: HTMLElementEventMap[K]) => void,
      passive = false,
    ) => target.addEventListener(type, listener, { signal, passive });
    on(scroller, 'scroll', this.#onScroll, true);
    on(scroller, 'mousedown', this.#onMouseDown);
    on(scroller, 'pointerdown', this.#onPointerDown);
    on(scroller, 'dblclick', this.#onDoubleClick);
    on(container, 'pointermove', this.#onPointerMove);
    on(container, 'pointerup', this.#onPointerUp);
    on(container, 'pointercancel', this.#onPointerUp);
    on(container, 'contextmenu', this.#onContextMenu);
    on(container, 'pointerleave', () => this.#updateHover(null));
    on(this.#controls.fillHandle, 'pointerdown', this.#onFillHandleDown);
    on(this.#controls.fillHandle, 'dblclick', this.#onFillHandleDoubleClick);
    on(this.#controls.startHandle, 'pointerdown', this.#onTouchHandleDown);
    on(this.#controls.endHandle, 'pointerdown', this.#onTouchHandleDown);
    on(controls, 'mousedown', (event) => event.preventDefault());
    on(editor, 'keydown', this.#onKeyDown);
    on(editor, 'beforeinput', this.#onBeforeInput);
    on(editor, 'input', this.#onEditorInput);
    on(editor, 'copy', this.#onCopy);
    on(editor, 'cut', this.#onCut);
    on(editor, 'paste', this.#onPaste);
    on(editor, 'focusout', this.#onFocusOut);
    document.addEventListener('selectionchange', this.#onSelectionChange, { signal });

    this.#resizeObserver = new ResizeObserver(this.#resize);
    this.#resizeObserver.observe(scroller);
    this.#watchDpr();
    this.#unsubscribe = model.subscribe(this.#onModelChange);
    // A formula typed on another sheet outlines its references here as it changes.
    this.#zoom = this.#controller?.zoom ?? 1;
    this.#editor.zoom = this.#zoom;
    this.#unsubscribeController =
      this.#controller?.subscribe(this.#onControllerChange) ?? (() => {});
    this.#controller?.attach(this);
    this.#updateLabel();
    if (document.activeElement === document.body) this.focus();
    const session = this.#controller?.session;
    if (session?.sheet === model) this.#resumeSession(session);
  }

  /** Keeps the selection and scroll position in the sheet's model, to show it the same again. */
  keepView() {
    this.#model.viewState = {
      selection: this.#selection,
      scrollLeft: this.#scrollPosition.left,
      scrollTop: this.#scrollPosition.top,
    };
  }

  destroy() {
    this.#commitEdit();
    this.keepView();
    cancelAnimationFrame(this.#frame);
    cancelAnimationFrame(this.#autoScrollFrame);
    this.#listeners.abort();
    this.#resizeObserver.disconnect();
    this.#dprQuery?.removeEventListener('change', this.#onDprChange);
    this.#unsubscribe();
    this.#unsubscribeController();
    this.#menu.close(false);
    this.#filterMenu.close(false);
    this.#noteBox.hide();
    this.#commentCard.hide();
    this.#smartMenu.destroy();
    this.#linkBox.close(false);
    this.#rangePrompt.hide();
    this.#linkPreview.hide();
    clearTimeout(this.#linkPreviewTimer);
    this.#dropdownSuggestions.destroy();
    this.#chipCard.hide();
    clearTimeout(this.#chipCardTimer);
    this.#datePicker?.remove();
    this.#charts.destroy();
    this.#dropdown.close(false);
    clearTimeout(this.#toastTimer);
    this.#toast.remove();
    this.#suggestions.destroy();
    this.#hint.destroy();
    this.#overlays.destroy();
    this.#controls.destroy();
    this.#mirror.destroy();
    this.#controller?.detach(this);
  }

  // ---------------------------------------------------------------------------------------------
  // Toolbar commands (GridCommands)

  /** The selection's quick sum, as Sheets works it out (numbers shown in the first one's format). */
  #quickSum(): { label: string; value: string }[] {
    const model = this.#model;
    const seen = new Set<string>();
    let count = 0;
    let numbers = 0;
    let sum = 0;
    let min = Infinity;
    let max = -Infinity;
    let format: CellFormat | undefined;
    for (const range of this.#selection.ranges) {
      for (const [row, col] of model.cellsIn(range)) {
        const key = `${row}:${col}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const value = model.getValue(row, col);
        if (value === null || value === '') continue;
        count++;
        if (typeof value !== 'number') continue;
        if (numbers === 0) format = numberFormat(model.formatAt(row, col));
        numbers++;
        sum += value;
        min = Math.min(min, value);
        max = Math.max(max, value);
      }
    }
    const shown = (n: number) => formatValue(n, format);
    const stats: { label: string; value: string }[] = [];
    if (numbers > 0) {
      stats.push(
        { label: 'Sum', value: shown(sum) },
        { label: 'Avg', value: shown(sum / numbers) },
        { label: 'Min', value: shown(min) },
        { label: 'Max', value: shown(max) },
      );
    }
    if (count > 1) stats.push({ label: 'Count', value: count.toLocaleString() });
    if (numbers > 0) stats.push({ label: 'Count Numbers', value: numbers.toLocaleString() });
    return stats;
  }

  /** Edits can be made here (see Workbook.access): viewers and commenters only look (or comment). */
  get #canEdit(): boolean {
    return this.#model.workbook.canEdit;
  }

  toolbarState() {
    const { active } = this.#selection;
    const model = this.#model;
    const range = currentRange(this.#selection);
    const editing = this.#editor.mode !== 'idle';
    return {
      format: model.formatAt(active.row, active.col),
      merged: model.merges.some((merge) => intersects(merge, range)),
      canMerge: !isSingleCell(range) && !this.#crossesFreeze(range),
      quickSum: this.#quickSum(),
      filtered: model.filter !== null,
      address:
        model.workbook.namedRanges.find(
          (named) => named.sheet === model && rangesEqual(named.range, range),
        )?.name ??
        (rangesEqual(range, this.#activeRange())
          ? cellAddress(active)
          : formatAddress(range, model.rowCount, model.columnCount)),
      content: editing
        ? this.#editor.text
        : editText(model.getInput(active.row, active.col), model.formatAt(active.row, active.col)),
      editing,
      painting: this.#paint !== null,
    };
  }

  select(range: CellRange) {
    this.#model.ensureSize(range.bottom + 1, range.right + 1);
    this.#commitEdit();
    this.#selectRange(this.#withMerges(range));
  }

  /** Edits the active cell from the formula bar: the cell editor shows the same text. */
  editFromBar(text: string) {
    if (this.#editor.mode === 'idle') {
      this.#beginEdit('edit', text);
      return;
    }
    this.#editor.setText(text);
    this.#pointed = null;
    this.#placeEditor(this.#layout());
    this.#updateFormulaAssist();
    this.#controller?.refresh();
  }

  finishEdit(end: EditEnd) {
    if (end === 'cancel') {
      this.#cancelEdit();
      return;
    }
    this.#commitEdit();
    if (end !== 'stay') this.#advance(end);
  }

  selectionRange(): CellRange {
    return currentRange(this.#selection);
  }

  activeRange(): CellRange {
    return this.#activeRange();
  }

  contains(element: Element): boolean {
    return this.#elements.container.contains(element);
  }

  /** Sets the number format, keeping the rest of each cell's format. */
  setFormat(type: FormatType) {
    this.#apply(
      styleEdit(this.#model, this.#selection.ranges, {
        type: type === 'general' ? undefined : type,
        decimals: undefined,
      }),
    );
  }

  setStyle(patch: Partial<CellFormat>) {
    this.#apply(styleEdit(this.#model, this.#selection.ranges, patch));
  }

  setBorders(target: BorderTarget, border: Border | undefined) {
    this.#apply(borderEdit(this.#model, this.#selection.ranges, target, border));
  }

  /** Replaces the sheet's conditional formatting rules (undoably). */
  setConditionalFormats(formats: ConditionalFormat[]) {
    const before = [...this.#model.conditionalFormats];
    this.#apply({ conditionalFormats: { before, after: formats } });
  }

  /** Removes all formatting (number formats too) from the selection, as Ctrl+\ in Sheets. */
  clearFormatting() {
    this.#apply(formatEdit(this.#model, this.#selection.ranges, () => undefined));
  }

  /** Turns a text style on for the selection, or off if the active cell has it (as Sheets' buttons). */
  #toggleStyle(key: 'bold' | 'italic' | 'underline' | 'strikethrough') {
    const { active } = this.#selection;
    this.setStyle({
      [key]: this.#model.formatAt(active.row, active.col)?.[key] ? undefined : true,
    });
  }

  changeDecimals(delta: 1 | -1) {
    const model = this.#model;
    this.#apply(
      formatEdit(model, this.#selection.ranges, (format, row, col) =>
        adjustDecimals(format, model.getValue(row, col), delta),
      ),
    );
  }

  /** Merges the current range, or unmerges the merged cells in the selection (as Sheets' button). */
  toggleMerge() {
    const range = currentRange(this.#selection);
    if (this.#model.merges.some((merge) => intersects(merge, range))) {
      this.#apply(unmergeEdit(this.#model, this.#selection.ranges));
    } else if (!isSingleCell(range) && !this.#crossesFreeze(range)) {
      this.#apply(mergeEdit(this.#model, range));
      this.#selectRange(range);
    }
  }

  hideRows() {
    this.hideLines('rows');
  }

  unhideRows() {
    this.unhideLines('rows');
  }

  /** Hides the selected rows/columns (never all of them). */
  hideLines(axis: Axis) {
    const model = this.#model;
    const lines = this.#selectedLines(axis);
    const total = axis === 'rows' ? model.rowCount : model.columnCount;
    const visible = total - (axis === 'rows' ? model.hiddenRows : model.hiddenColumns).size;
    if (lines.filter((line) => !model.isHidden(axis, line)).length >= visible) return;
    this.#apply(hideLinesEdit(model, axis, lines, true));
    // The selection moves to the next line still showing (or the one before).
    const last = lines[lines.length - 1];
    let next = last + 1;
    while (next < total && model.isHidden(axis, next)) next++;
    if (next >= total) for (next = lines[0] - 1; next > 0 && model.isHidden(axis, next); next--);
    const range = currentRange(this.#selection);
    if (this.#isWholeLines(range, axis)) {
      this.#selectLineByPointer(axis, next, false, false, this.#layout());
    } else {
      const { active } = this.#selection;
      this.#selectCell(
        axis === 'rows' ? { row: next, col: active.col } : { row: active.row, col: next },
      );
    }
  }

  /** Unhides hidden rows/columns in the selection, or if there are none, the ones next to it. */
  unhideLines(axis: Axis) {
    const model = this.#model;
    const lines = this.#selectedLines(axis);
    let hidden = lines.filter((line) => model.isHidden(axis, line));
    if (hidden.length === 0) {
      for (let i = lines[0] - 1; i >= 0 && model.isHidden(axis, i); i--) hidden.push(i);
      for (let i = lines[lines.length - 1] + 1; model.isHidden(axis, i); i++) hidden.push(i);
    }
    hidden = [...new Set(hidden)];
    this.#apply(hideLinesEdit(model, axis, hidden, false));
  }

  /** Inserts as many rows/columns as the current range spans, before or after it (as Sheets). */
  insertLines(axis: Axis, after: boolean) {
    const range = currentRange(this.#selection);
    const [start, end] = axis === 'rows' ? [range.top, range.bottom] : [range.left, range.right];
    const count = end - start + 1;
    const index = after ? end + 1 : start;
    this.#changeStructure(
      { kind: 'insert', axis, index, count },
      this.#lineRange(axis, index, index + count - 1),
    );
  }

  /** Deletes the rows/columns the current range spans (never all of them). */
  deleteLines(axis: Axis) {
    const model = this.#model;
    const range = currentRange(this.#selection);
    const [start, end] = axis === 'rows' ? [range.top, range.bottom] : [range.left, range.right];
    const total = axis === 'rows' ? model.rowCount : model.columnCount;
    if (end - start + 1 >= total) return;
    this.#changeStructure({ kind: 'delete', axis, index: start, count: end - start + 1 });
  }

  /** Moves rows/columns `[from, from + count)` so that they start at `to`. */
  moveLines(axis: Axis, from: number, count: number, to: number) {
    if (to === from) return;
    this.#changeStructure(
      { kind: 'move', axis, from, count, to },
      this.#lineRange(axis, to, to + count - 1),
    );
  }

  sortBy(ascending: boolean, wholeSheet: boolean) {
    if (wholeSheet) this.sortSheet(this.#selection.active.col, ascending);
    else this.sortRange(ascending);
  }

  /** Sorts the selected range's rows by the active cell's column. */
  sortRange(ascending: boolean) {
    const range = currentRange(this.#selection);
    this.#apply(sortEdit(this.#model, range, this.#selection.active.col, ascending));
  }

  /** Sorts every row below the frozen ones, up to the last with data, by column `col`. */
  sortSheet(col: number, ascending: boolean) {
    const model = this.#model;
    let bottom = -1;
    for (const [row] of model.allCells()) bottom = Math.max(bottom, row);
    if (bottom <= model.frozenRows) return;
    const range = { top: model.frozenRows, bottom, left: 0, right: model.columnCount - 1 };
    this.#apply(sortEdit(model, range, col, ascending));
  }

  /**
   * Adds a filter to the selected range (or, for one cell, the data around it), whose first row
   * gets the filter buttons; or removes the sheet's filter.
   */
  toggleFilter() {
    const model = this.#model;
    const before = model.filter;
    if (before) {
      this.#apply({ filter: { before, after: null } });
      return;
    }
    const selected = currentRange(this.#selection);
    const range = isSingleCell(selected)
      ? dataRegion(this.#selection.active, this.#navContext())
      : selected;
    this.#apply({ filter: { before: null, after: { range, hidden: {} } } });
  }

  /** Whether `cell` is in the filter's header row (where the buttons are). */
  #filterHeaderAt(cell: CellPosition): SheetFilter | null {
    const filter = this.#model.filter;
    if (!filter || cell.row !== filter.range.top) return null;
    return cell.col >= filter.range.left && cell.col <= filter.range.right ? filter : null;
  }

  /** The column whose filter button is under a point, if any. */
  #filterButtonAt(layout: GridLayout, point: Point): number | null {
    const hit = layout.hitTest(point.x, point.y);
    if (hit.area !== 'cell' || !this.#filterHeaderAt({ row: hit.row, col: hit.col })) return null;
    const right = layout.colX(hit.col + 1) - FILTER_BUTTON_INSET - 1;
    return point.x >= right - FILTER_BUTTON && point.x <= right ? hit.col : null;
  }

  /** Opens the filter menu of column `col`, under its button. */
  #openFilterMenu(col: number) {
    const model = this.#model;
    const filter = model.filter;
    if (!filter) return;
    const layout = this.#layout();
    const values = new Set<string>();
    for (let row = filter.range.top + 1; row <= filter.range.bottom; row++) {
      values.add(model.getDisplay(row, col)?.text ?? '');
    }
    const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
    const sorted = [...values].sort((a, b) =>
      a === '' ? 1 : b === '' ? -1 : collator.compare(a, b),
    );
    const data = { ...filter.range, top: filter.range.top + 1 };
    const zoom = this.#zoom;
    const x = layout.colX(col + 1) * zoom - 240;
    this.#filterMenu.open(x, (layout.rowY(filter.range.top + 1) + 2) * zoom, {
      label: `Filter column ${columnLabel(col)}`,
      values: sorted,
      hidden: new Set(filter.hidden[col] ?? []),
      onSort: (ascending) => {
        if (data.bottom >= data.top) this.#apply(sortEdit(model, data, col, ascending));
      },
      onApply: (hidden) => {
        const current = model.filter;
        if (!current) return;
        const next = { ...current.hidden };
        if (hidden.length > 0) next[col] = hidden;
        else delete next[col];
        this.#apply({ filter: { before: current, after: { ...current, hidden: next } } });
      },
    });
  }

  /** Writes or changes the active cell's note (Shift+F2), in a box by the cell. */
  editNote() {
    if (!this.#canEdit) return;
    const { active } = this.#selection;
    const model = this.#model;
    const layout = this.#layout();
    this.#scrollIntoView(active);
    const zoom = this.#zoom;
    this.#noteBox.edit(
      model.noteAt(active.row, active.col) ?? '',
      layout.colX(active.col + 1) * zoom + 4,
      layout.rowY(active.row) * zoom,
      `Note for ${cellAddress(active)}`,
      (text) => {
        if (text !== null) this.#setNote(active, text.trim() ? text : undefined);
      },
    );
  }

  deleteNote() {
    this.#setNote(this.#selection.active, undefined);
  }

  /**
   * Paint format (the toolbar's brush): picks up the selection's formats, and the next range
   * selected with the pointer gets them, once, as in Sheets. Again (or Escape) stops.
   */
  paintFormat() {
    if (this.#paint) {
      this.#endPaint();
      return;
    }
    const range = currentRange(this.#selection);
    const formats: (CellFormat | undefined)[][] = [];
    for (let row = range.top; row <= range.bottom; row++) {
      const line: (CellFormat | undefined)[] = [];
      for (let col = range.left; col <= range.right; col++)
        line.push(this.#model.formatAt(row, col));
      formats.push(line);
    }
    this.#paint = formats;
    this.#elements.scroller.style.cursor = 'copy';
    this.#controller?.refresh();
  }

  #applyPaint() {
    const formats = this.#paint;
    if (!formats) return;
    this.#endPaint();
    const { edit, target } = pasteEdit(this.#model, currentRange(this.#selection), {
      rows: formats.length,
      cols: formats[0].length,
      input: () => null,
      format: (r, c) => formats[r][c],
      formatsOnly: true,
    });
    this.#model.ensureSize(target.bottom + 1, target.right + 1);
    this.#apply(edit);
    this.#selectRange(target);
  }

  #endPaint() {
    this.#paint = null;
    this.#elements.scroller.style.cursor = '';
    this.#controller?.refresh();
  }

  /** Insert > Function (and the toolbar's Σ): starts the active cell's formula, `=SUM(`. */
  insertFunction(name: string) {
    this.#commitEdit();
    this.#beginEdit('edit', undefined, `=${name}(`);
    this.focus();
  }

  // ---------------------------------------------------------------------------------------------
  // Smart chips: the @ menu, people, files, dates and ratings in cells

  /** A cell's smart chip as drawn: people, files and dates when the cell has a value. */
  #smartChipAt(row: number, col: number): CellSmartChip | null {
    const model = this.#model;
    const chip = model.formatAt(row, col)?.chip;
    if (!chip) return null;
    if (chip.kind === 'rating') {
      const value = model.getValue(row, col);
      const stars = typeof value === 'number' ? Math.round(value) : 0;
      return { kind: 'rating', value: Math.max(0, Math.min(5, stars)) };
    }
    const text = model.getDisplay(row, col)?.text;
    if (!text) return null;
    if (chip.kind === 'person') {
      const color = PERSON_COLORS[colorIndex(chip.id)];
      return { kind: 'person', text, initials: initials(chip.name), color };
    }
    return { kind: chip.kind, text };
  }

  /**
   * Insert > Smart chips: starts the active cell with @, which opens the smart chips menu (at a
   * section, if given), as typing @ does.
   */
  startSmartChip(section: SmartChipSection | null) {
    this.#commitEdit();
    this.#chipSection = section;
    this.#beginEdit('enter', undefined, '@');
    this.focus();
  }

  /** What the @ menu offers for what's typed after the @, in Sheets' sections. */
  #smartChipItems(query: string): SmartChipItem[] {
    const cell = this.#editor.cell;
    if (!cell) return [];
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const matches = (label: string) => words.every((word) => label.toLowerCase().includes(word));
    const section = this.#chipSection;
    const wanted = (name: SmartChipSection) => section === null || section === name;
    const sources = this.#controller?.chipSources;
    const items: SmartChipItem[] = [];
    const add = (item: SmartChipItem) => {
      if (matches(item.label)) items.push(item);
    };
    const chip = (value: CellInput, smart: SmartChip) => () => this.#insertChip(cell, smart, value);

    if (wanted('People')) {
      const me = currentUser().id;
      for (const person of (sources?.people() ?? []).filter((p) => matches(p.name)).slice(0, 6)) {
        add({
          section: 'People',
          label: person.name,
          detail: person.id === me ? 'You' : undefined,
          avatar: { initials: initials(person.name), color: PERSON_COLORS[colorIndex(person.id)] },
          pick: chip(person.name, { kind: 'person', id: person.id, name: person.name }),
        });
      }
    }
    if (wanted('Files')) {
      if (!this.#chipFiles && !this.#chipFilesLoading && sources) {
        this.#chipFilesLoading = true;
        sources
          .files()
          .then((files) => {
            this.#chipFiles = files;
            if (this.#editor.mode !== 'idle') this.#updateSuggestions();
          })
          .catch(() => {})
          .finally(() => {
            this.#chipFilesLoading = false;
          });
      }
      for (const file of (this.#chipFiles ?? []).filter((f) => matches(f.title)).slice(0, 6)) {
        add({
          section: 'Files',
          label: file.title,
          icon: 'table_view',
          pick: chip(file.title, { kind: 'file', id: file.id, title: file.title }),
        });
      }
    }
    if (wanted('Dates')) {
      const day = (offset: number) => {
        const date = new Date();
        date.setDate(date.getDate() + offset);
        return dateToSerial(date.getFullYear(), date.getMonth() + 1, date.getDate());
      };
      for (const [label, offset] of [
        ['Today', 0],
        ['Tomorrow', 1],
        ['Yesterday', -1],
      ] as const) {
        add({ section: 'Dates', label, icon: 'event', pick: chip(day(offset), { kind: 'date' }) });
      }
      add({
        section: 'Dates',
        label: 'Date picker',
        icon: 'calendar_today',
        pick: () => {
          this.#endEditor();
          this.#openDatePicker(cell);
        },
      });
    }
    if (wanted('Dropdowns')) {
      add({
        section: 'Dropdowns',
        label: 'Dropdown',
        icon: 'arrow_drop_down',
        pick: () => {
          this.#endEditor();
          this.#controller?.insertDropdown();
        },
      });
      for (const preset of DROPDOWN_PRESETS) {
        add({
          section: 'Dropdowns',
          label: preset.name,
          icon: 'arrow_drop_down',
          pick: () => {
            this.#endEditor();
            this.#controller?.insertDropdown(preset.options);
          },
        });
      }
    }
    if (wanted('Ratings')) {
      add({ section: 'Ratings', label: 'Rating', icon: 'star', pick: chip(0, { kind: 'rating' }) });
    }
    return items;
  }

  /** Ends editing and makes the cell a smart chip with this value. */
  #insertChip(cell: CellPosition, chip: SmartChip, value: CellInput) {
    this.#endEditor();
    const model = this.#model;
    const current = model.formatAt(cell.row, cell.col);
    const builder = new EditBuilder(model);
    builder.setInput(cell.row, cell.col, value);
    builder.setFormat(cell.row, cell.col, {
      ...current,
      ...(chip.kind === 'date' ? { type: 'date' as const } : {}),
      chip,
    });
    this.#apply(builder.build({ range: rangeOf(cell) }));
    this.#updateLabel();
    this.focus();
  }

  /** Clicking a rating's star: that many stars, or none if it already had that many. */
  #setRating(cell: CellPosition, stars: number) {
    const value = this.#model.getValue(cell.row, cell.col);
    const builder = new EditBuilder(this.#model);
    builder.setInput(cell.row, cell.col, value === stars ? 0 : stars);
    this.#apply(builder.build({ range: rangeOf(cell) }));
  }

  /** Clicking a smart chip: a date opens the date picker; a person or file shows its card. */
  #openChip(cell: CellPosition) {
    const chip = this.#model.formatAt(cell.row, cell.col)?.chip;
    if (chip?.kind === 'date') this.#openDatePicker(cell);
    else this.#showChipCard(cell);
  }

  /** The browser's date picker over a cell, to make it a date chip (or change its date). */
  #openDatePicker(cell: CellPosition) {
    this.#datePicker?.remove();
    const model = this.#model;
    const input = document.createElement('input');
    input.type = 'date';
    input.className = styles.datePicker;
    input.setAttribute('aria-label', `Date for ${cellAddress(cell)}`);
    const value = model.getValue(cell.row, cell.col);
    if (typeof value === 'number') input.value = serialToDate(value).toISOString().slice(0, 10);
    const layout = this.#layout();
    const zoom = this.#zoom;
    input.style.left = `${layout.colX(cell.col) * zoom}px`;
    input.style.top = `${layout.rowY(cell.row + 1) * zoom}px`;
    // Once: removing the focused input blurs it, and Chrome won't remove it again from there.
    const listeners = new AbortController();
    const done = () => {
      listeners.abort();
      input.remove();
      if (this.#datePicker === input) this.#datePicker = null;
    };
    const { signal } = listeners;
    input.addEventListener(
      'change',
      () => {
        const [year, month, day] = input.value.split('-').map(Number);
        done();
        if (year) this.#insertChip(cell, { kind: 'date' }, dateToSerial(year, month, day));
      },
      { signal },
    );
    input.addEventListener('blur', done, { signal });
    this.#elements.container.append(input);
    this.#datePicker = input;
    input.focus();
    try {
      input.showPicker();
    } catch {
      // Not allowed here (e.g. no user gesture): the input still takes a typed date.
    }
  }

  /** Shows a person or file chip's card while the pointer is over the chip. */
  #showChipCardAt(point: Point) {
    const control = this.#cellControlAt(this.#layout(), point);
    if (control?.kind === 'chip') {
      const chip = this.#model.formatAt(control.cell.row, control.cell.col)?.chip;
      if (chip?.kind === 'person' || chip?.kind === 'file') {
        clearTimeout(this.#chipCardTimer);
        this.#showChipCard(control.cell);
        return;
      }
    }
    if (this.#chipCard.key) this.#hideChipCardSoon();
  }

  #hideChipCardSoon() {
    clearTimeout(this.#chipCardTimer);
    this.#chipCardTimer = window.setTimeout(() => this.#chipCard.hide(), 300);
  }

  #showChipCard(cell: CellPosition) {
    const model = this.#model;
    const chip = model.formatAt(cell.row, cell.col)?.chip;
    const smart = this.#smartChipAt(cell.row, cell.col);
    if (
      !chip ||
      !smart ||
      smart.kind === 'rating' ||
      (chip.kind !== 'person' && chip.kind !== 'file')
    ) {
      return;
    }
    const layout = this.#layout();
    const left = layout.colX(cell.col);
    const top = layout.rowY(cell.row);
    const box = smartChipBox(
      smart,
      {
        x: left,
        y: top,
        width: layout.colX(cell.col + 1) - left - 1,
        height: layout.rowY(cell.row + 1) - top - 1,
      },
      this.#style(cell.row, cell.col),
      this.#theme.fontFamily,
    );
    const zoom = this.#zoom;
    const key = `${cell.row}:${cell.col}:${JSON.stringify(chip)}`;
    const sources = this.#controller?.chipSources;
    this.#chipCard.show(
      key,
      chip.kind === 'person'
        ? {
            title: chip.name,
            detail: chip.id === currentUser().id ? currentUser().email : '',
            avatar: { initials: initials(chip.name), color: PERSON_COLORS[colorIndex(chip.id)] },
          }
        : {
            title: chip.title,
            detail: 'Spreadsheet',
            avatar: 'file',
            action: sources ? { label: 'Open', run: () => sources.openFile(chip.id) } : undefined,
          },
      box.x * zoom,
      (box.y + box.height + 4) * zoom,
    );
  }

  /**
   * Insert > Link (Ctrl+K): the link box under the active cell (as in Sheets), to link it to a web
   * page, a sheet, a named range or a range picked on the grid. While editing, it links the text
   * selected in the cell (or linked text put in at the caret).
   */
  insertLink() {
    if (!this.#canEdit) return;
    if (this.#editor.mode !== 'idle') {
      this.#linkEditorText();
      return;
    }
    const model = this.#model;
    const { active } = this.#selection;
    this.#linkPreview.hide();
    if (model.getInput(active.row, active.col) instanceof Formula) {
      this.#showToast(NO_LINK_MESSAGE);
      return;
    }
    const display = model.getDisplay(active.row, active.col);
    const text = display?.text ?? '';
    this.#openLinkBox(active, {
      text,
      link: (display?.links && wholeLink(text, display.links)) ?? '',
      apply: (shown, link) => this.#setLink(active, shown, link),
      pickRange: () =>
        this.#pickLinkRange(active, (value, link) => this.#setLink(active, text || value, link)),
    });
  }

  /** The link box under a cell, offering the spreadsheet's sheets and named ranges to link to. */
  #openLinkBox(
    cell: CellPosition,
    request: Pick<LinkBoxRequest, 'text' | 'editText' | 'link' | 'apply' | 'pickRange'>,
  ) {
    const model = this.#model;
    this.#scrollIntoView(cell);
    const layout = this.#layout();
    const zoom = this.#zoom;
    const range = model.mergeAt(cell.row, cell.col) ?? rangeOf(cell);
    const { workbook } = model;
    this.#linkBox.open({
      ...request,
      anchor: {
        left: layout.colX(range.left) * zoom,
        top: layout.rowY(range.top) * zoom,
        bottom: layout.rowY(range.bottom + 1) * zoom,
      },
      sheets: workbook.visibleSheets.map((sheet) => ({
        label: sheet.name,
        link: `#gid=${sheet.gid}`,
        kind: 'sheet' as const,
      })),
      ranges: workbook.namedRanges.map((named) => ({
        label: named.name,
        link: rangeLink(named.sheet, named.range),
        kind: 'range' as const,
      })),
    });
  }

  /**
   * Ctrl+K while editing: the link box for the selected text (which it can change), whose link goes
   * on just that text, as in Sheets. With nothing selected, the text given is put in at the caret.
   */
  #linkEditorText() {
    const editor = this.#editor;
    const cell = editor.cell;
    if (!cell) return;
    if (editor.text.startsWith('=')) {
      this.#showToast(NO_LINK_MESSAGE);
      return;
    }
    const [start, end] = editor.selection ?? [editor.text.length, editor.text.length];
    const links = this.#syncEditLinks();
    const under = links.find((run) => run.start <= start && end <= run.end && start < run.end);
    this.#openLinkBox(cell, {
      text: editor.text.slice(start, end),
      editText: true,
      link: under?.link ?? '',
      apply: (shown, link) => {
        editor.element.focus({ preventScroll: true });
        editor.replace(start, end, shown);
        this.#addEditLink({ start, end: start + shown.length, link });
      },
    });
  }

  /**
   * The links in the text being edited, moved along with what's been typed since they were last
   * looked at (see remapRuns).
   */
  #syncEditLinks(): LinkRun[] {
    const state = this.#editLinks;
    if (!state) return [];
    const { text } = this.#editor;
    if (state.text !== text) {
      state.runs = remapRuns(state.runs, state.text, text);
      state.text = text;
    }
    return state.runs;
  }

  /**
   * Links part of the text being edited. A cell linked as a whole is then linked in parts instead:
   * the rest of its text keeps the cell's link.
   */
  #addEditLink(run: LinkRun) {
    const state = this.#editLinks;
    const cell = this.#editor.cell;
    if (!state || !cell) return;
    const runs = this.#syncEditLinks();
    const cellLink = this.#model.formatAt(cell.row, cell.col)?.link;
    if (cellLink && !state.unlink) {
      state.unlink = true;
      runs.splice(0, runs.length, { start: 0, end: state.text.length, link: cellLink });
    }
    state.runs = withRun(runs, run);
    this.#showEditLinks();
  }

  /** Shows the links in the text being edited as the cell draws them (none in a formula). */
  #showEditLinks() {
    const editor = this.#editor;
    const cell = editor.cell;
    const { text } = editor;
    if (!cell || text.startsWith('=')) {
      editor.highlightLinks([]);
      return;
    }
    const cellLink = !this.#editLinks?.unlink && this.#model.formatAt(cell.row, cell.col)?.link;
    editor.highlightLinks(cellLink ? [{ start: 0, end: text.length }] : this.#syncEditLinks());
  }

  /**
   * The link at a cell (the top-left of a merge), which must show some text to click: with a
   * point, the link under it (anywhere, for a cell linked as a whole); else the cell's first.
   */
  #linkAt(at: CellPosition, point?: Point): CellLink | null {
    const model = this.#model;
    const range = model.mergeAt(at.row, at.col) ?? rangeOf(at);
    const cell = { row: range.top, col: range.left };
    const display = this.#display(cell.row, cell.col);
    const links = (display?.text && display.links) || [];
    if (!display || links.length === 0) return null;
    let run: LinkRun | null = links[0];
    if (point) {
      const layout = this.#layout();
      const x = layout.colX(range.left);
      const y = layout.rowY(range.top);
      const box = {
        x,
        y,
        width: layout.colX(range.right + 1) - x,
        height: layout.rowY(range.bottom + 1) - y,
      };
      const format = this.#style(cell.row, cell.col);
      run = linkAtPoint(display, format, this.#theme.fontFamily, box, point);
    }
    if (!run) return null;
    return {
      cell,
      run,
      whole: wholeLink(display.text, links) !== null,
      formula: model.getInput(cell.row, cell.col) instanceof Formula,
    };
  }

  /** Points at a cell: after a moment its link's card shows (and leaving hides it), as in Sheets. */
  #showLinkPreviewAt(point: Point) {
    const layout = this.#layout();
    const hit = this.#inClientArea(point) ? layout.hitTest(point.x, point.y) : null;
    const cell = hit?.area === 'cell' ? { row: hit.row, col: hit.col } : null;
    const found = cell && this.#linkAt(cell, point);
    const key = found ? linkKey(found) : null;
    if (key && key === this.#linkPreview.key) {
      clearTimeout(this.#linkPreviewTimer);
      return;
    }
    clearTimeout(this.#linkPreviewTimer);
    if (cell && key) {
      this.#linkPreviewTimer = window.setTimeout(
        () => this.#showLinkPreview(cell, point),
        LINK_DELAY_MS,
      );
    } else if (this.#linkPreview.key) this.#hideLinkPreviewSoon();
  }

  #hideLinkPreviewSoon() {
    clearTimeout(this.#linkPreviewTimer);
    this.#linkPreviewTimer = window.setTimeout(() => this.#linkPreview.hide(), LINK_DELAY_MS);
  }

  /**
   * A link's card (the one under `point`, if given): what it links to (a web page's title and icon
   * once the server has read them), to open it, copy it, or edit or remove it (unless a formula
   * makes it).
   */
  #showLinkPreview(at: CellPosition, point?: Point) {
    clearTimeout(this.#linkPreviewTimer);
    const found = this.#linkAt(at, point);
    if (!found || this.#editor.mode !== 'idle') {
      this.#linkPreview.hide();
      return;
    }
    const { cell, run } = found;
    const { link } = run;
    const model = this.#model;
    const layout = this.#layout();
    const zoom = this.#zoom;
    const range = model.mergeAt(cell.row, cell.col) ?? rangeOf(cell);
    const place = linkPlace(model.workbook, link);
    const previews = this.#controller?.pagePreviews;
    this.#linkPreview.show(
      linkKey(found),
      {
        link,
        title: place ? place.label : link,
        detail: null,
        internal: place !== null,
        page: !place && previews && /^https?:/i.test(link) ? previews(link) : undefined,
        open: () => this.#openLink(link),
        copy: () => {
          void navigator.clipboard
            ?.writeText(new URL(link, window.location.href).href)
            .then(() => this.#showToast('Link copied to clipboard'));
        },
        ...(found.formula || !this.#canEdit
          ? {}
          : {
              edit: () => this.#editLink(found),
              remove: () => this.#removeLink(cell, found.whole ? null : run),
            }),
      },
      {
        left: layout.colX(range.left) * zoom,
        top: layout.rowY(range.top) * zoom,
        bottom: layout.rowY(range.bottom + 1) * zoom,
      },
    );
  }

  /** Follows a link: a place in this spreadsheet is shown, a web address opens in a new tab. */
  #openLink(link: string) {
    const place = linkPlace(this.#model.workbook, link);
    if (!place) {
      window.open(link, '_blank', 'noopener,noreferrer');
      return;
    }
    if (this.#controller) this.#controller.showSheet(place.sheet, place.range ?? undefined);
    else if (place.sheet === this.#model && place.range) this.select(place.range);
  }

  /**
   * Links a cell as a whole (Insert > Link); an empty one also gets the text to show. Links on parts
   * of its text go.
   */
  #setLink(cell: CellPosition, text: string, link: string) {
    const model = this.#model;
    const builder = new EditBuilder(model);
    if (model.getInput(cell.row, cell.col) === null) builder.setInput(cell.row, cell.col, text);
    const format = model.formatAt(cell.row, cell.col);
    builder.setFormat(cell.row, cell.col, compactFormat({ ...format, link, textLinks: undefined }));
    this.#apply(builder.build({ range: rangeOf(cell) }));
  }

  /** Edit link (a link's card, the cell menu): the link box for it. */
  #editLink({ cell, run, whole }: CellLink) {
    this.#selectCell(cell);
    const input = this.#model.getInput(cell.row, cell.col);
    if (whole || typeof input !== 'string') {
      this.insertLink();
      return;
    }
    // A link on part of the text: its text can be changed too.
    const text = input.slice(run.start, run.end);
    this.#openLinkBox(cell, {
      text,
      editText: true,
      link: run.link,
      apply: (shown, link) => this.#setRunLink(cell, run, shown, link),
      pickRange: () =>
        this.#pickLinkRange(cell, (_value, link) => this.#setRunLink(cell, run, text, link)),
    });
  }

  /** Changes the link on part of a cell's text to `link`, and that part's text to `text`. */
  #setRunLink(cell: CellPosition, run: LinkRun, text: string, link: string) {
    const model = this.#model;
    const input = model.getInput(cell.row, cell.col);
    const format = model.formatAt(cell.row, cell.col);
    if (typeof input !== 'string' || format?.textLinks?.text !== input) return;
    const after = input.slice(0, run.start) + text + input.slice(run.end);
    const runs = withRun(remapRuns(format.textLinks.runs, input, after), {
      start: run.start,
      end: run.start + text.length,
      link,
    });
    const builder = new EditBuilder(model);
    builder.setInput(cell.row, cell.col, after);
    builder.setFormat(cell.row, cell.col, { ...format, textLinks: { text: after, runs } });
    this.#apply(builder.build({ range: rangeOf(cell) }));
  }

  /** Remove link: a cell's links (all of them, without `run`), or the one on part of its text. */
  #removeLink(cell: CellPosition, run: LinkRun | null) {
    const model = this.#model;
    const format = model.formatAt(cell.row, cell.col);
    const textLinks = run && format?.textLinks;
    const runs = textLinks ? textLinks.runs.filter((other) => other.start !== run.start) : [];
    const builder = new EditBuilder(model);
    builder.setFormat(
      cell.row,
      cell.col,
      compactFormat({
        ...format,
        link: run ? format?.link : undefined,
        textLinks: textLinks && runs.length > 0 ? { ...textLinks, runs } : undefined,
      }),
    );
    this.#apply(builder.build({ range: rangeOf(cell) }));
  }

  /** Remove link (cell menu): the selected cells' links all go (those formulas make stay). */
  #removeLinks() {
    const model = this.#model;
    const builder = new EditBuilder(model);
    for (const range of this.#selection.ranges) {
      for (const [row, col, format] of model.formatsIn(range)) {
        if (!format.link && !format.textLinks) continue;
        builder.setFormat(
          row,
          col,
          compactFormat({ ...format, link: undefined, textLinks: undefined }),
        );
      }
    }
    this.#apply(builder.build({ range: currentRange(this.#selection) }));
  }

  /** Whether any of the selected cells shows a link (other than one a formula makes). */
  #selectionHasLinks(): boolean {
    const model = this.#model;
    return this.#selection.ranges.some((range) => {
      for (const [row, col, format] of model.formatsIn(range)) {
        if ((format.link || format.textLinks) && model.getDisplay(row, col)?.links) return true;
      }
      return false;
    });
  }

  /**
   * "Select a range of cells to link": the selection, as it's changed on the grid, is what the
   * link will go to once OK is pressed (as in Sheets). `link` gets the address and its link.
   */
  #pickLinkRange(cell: CellPosition, link: (address: string, link: string) => void) {
    const model = this.#model;
    this.#rangePrompt.show(
      formatAddress(currentRange(this.#selection), model.rowCount, model.columnCount),
      (value) => {
        this.#selectCell(cell);
        this.focus();
        const address = value === null ? null : parseAddress(value);
        if (!address) return;
        const sheet = address.sheet ? model.workbook.sheetByName(address.sheet) : model;
        if (!sheet) return;
        const range = addressRange(address, sheet.rowCount, sheet.columnCount);
        link(value ?? '', rangeLink(sheet, range));
      },
    );
  }

  /** Insert > Comment (Ctrl+Alt+M): opens the active cell's comments, to write one. */
  insertComment() {
    if (!this.#model.workbook.canComment) return;
    const { active } = this.#selection;
    this.#scrollIntoView(active);
    this.#commenting = `${active.row}:${active.col}`;
    this.#focusComment = true;
    this.#scheduleRender();
  }

  /**
   * Shows the active cell's comments by it (if it has an open thread, or one is being started),
   * as in Sheets, and keeps the card by the cell as the grid scrolls.
   */
  #updateCommentCard(layout: GridLayout) {
    const card = this.#commentCard;
    const { active } = this.#selection;
    const key = `${active.row}:${active.col}`;
    if (this.#commenting !== key) this.#commenting = null;
    const model = this.#model;
    const thread = model.commentAt(active.row, active.col);
    const shown =
      this.#editor.mode === 'idle' &&
      (this.#commenting === key ||
        (thread !== undefined && !thread.resolved) ||
        (card.key === key && card.composing));
    const range = this.#activeRange();
    const corner = shown ? cellCorner(layout, range.top, range.right, 'bottom-right') : null;
    if (!corner) {
      card.hide();
      return;
    }
    const change = (row: number, col: number) => (comment: CommentChange) =>
      model.workbook.changeComment(model, row, col, comment);
    const at = change(active.row, active.col);
    card.show(
      key,
      thread,
      `Comments on ${cellAddress(active)}`,
      {
        post: (text) => {
          const user = currentUser();
          const current = model.commentAt(active.row, active.col);
          const id = current?.id ?? crypto.randomUUID();
          const message = {
            id: crypto.randomUUID(),
            authorId: user.id,
            authorName: user.name,
            text,
            time: Date.now(),
          };
          at({ kind: 'add', thread: id, message });
          // Writing on a resolved thread opens it again.
          if (current?.resolved) at({ kind: 'resolve', thread: id, resolved: false });
        },
        resolve: () => {
          const current = model.commentAt(active.row, active.col);
          if (current) at({ kind: 'resolve', thread: current.id, resolved: true });
          this.#commenting = null;
          this.focus();
        },
        remove: (message) => {
          const current = model.commentAt(active.row, active.col);
          if (current) at({ kind: 'delete', thread: current.id, message: message.id });
          if (current?.messages[0]?.id === message.id) this.focus();
        },
        close: () => {
          this.#commenting = null;
          card.hide();
          this.focus();
        },
      },
      this.#focusComment,
    );
    this.#focusComment = false;
    const zoom = this.#zoom;
    const top = layout.paneY(range.top, range.top >= layout.frozenRows);
    card.place(corner.x * zoom + 6, top * zoom);
  }

  #setNote(cell: CellPosition, note: string | undefined) {
    const before = this.#model.noteAt(cell.row, cell.col);
    if (before === note) return;
    this.#apply({
      notes: [{ row: cell.row, col: cell.col, before, after: note }],
      range: rangeOf(cell),
    });
  }

  /** Shows the note of the cell under the pointer, if it has one. */
  #showNoteAt(point: Point) {
    if (this.#noteBox.editing) return;
    const layout = this.#layout();
    const hit = layout.hitTest(point.x, point.y);
    const note = hit.area === 'cell' ? this.#model.noteAt(hit.row, hit.col) : undefined;
    const key = note === undefined ? null : `${hit.row}:${hit.col}`;
    if (key === this.#hoverNote) return;
    this.#hoverNote = key;
    if (note === undefined) {
      this.#noteBox.hide();
      return;
    }
    const zoom = this.#zoom;
    this.#noteBox.show(note, layout.colX(hit.col + 1) * zoom + 4, layout.rowY(hit.row) * zoom);
  }

  /** Replaces the sheet's data validation rules (undoably). */
  setValidations(validations: Validation[]) {
    const before = [...this.#model.validations];
    this.#apply({ validations: { before, after: validations } });
  }

  /** Insert > Checkbox: makes the selection checkboxes; empty cells start unticked. */
  insertCheckbox() {
    const model = this.#model;
    const ranges = this.#selection.ranges;
    const id = Math.max(0, ...model.validations.map((v) => v.id)) + 1;
    const builder = new EditBuilder(model);
    for (const range of ranges) {
      for (let row = range.top; row <= range.bottom; row++) {
        for (let col = range.left; col <= range.right; col++) {
          if (model.isEmpty(row, col)) builder.setInput(row, col, false);
        }
      }
    }
    const validations = {
      before: [...model.validations],
      after: [
        ...model.validations,
        { id, ranges: [...ranges], rule: { kind: 'checkbox' as const }, reject: false },
      ],
    };
    this.#apply(builder.build({ validations }) ?? { validations });
  }

  /**
   * Insert > Dropdown: a dropdown of chips on the selection, with two options to fill in (as in
   * Sheets) or a preset's options and colours. Returns its id.
   */
  insertDropdown(
    options: [string, string][] = [
      ['Option 1', ''],
      ['Option 2', ''],
    ],
  ): number {
    const model = this.#model;
    const id = Math.max(0, ...model.validations.map((v) => v.id)) + 1;
    const colors = Object.fromEntries(options.filter(([, color]) => color));
    this.setValidations([
      ...model.validations,
      {
        id,
        ranges: [...this.#selection.ranges],
        rule: { kind: 'list', values: options.map(([value]) => value), colors, style: 'chip' },
        reject: true,
      },
    ]);
    return id;
  }

  /**
   * Ticks (or unticks, if the active cell is ticked) the checkboxes in the selection, writing
   * TRUE/FALSE or their custom checked/unchecked values.
   */
  #toggleCheckboxes() {
    const model = this.#model;
    const { active } = this.#selection;
    const activeRule = validationAt(model, active.row, active.col)?.rule;
    const tick = !(
      activeRule?.kind === 'checkbox' &&
      isChecked(activeRule, model.getValue(active.row, active.col))
    );
    const builder = new EditBuilder(model);
    for (const range of this.#selection.ranges) {
      for (let row = range.top; row <= range.bottom; row++) {
        for (let col = range.left; col <= range.right; col++) {
          const rule = validationAt(model, row, col)?.rule;
          if (rule?.kind !== 'checkbox') continue;
          if (rule.checked === undefined) builder.setInput(row, col, tick);
          else
            builder.setInput(
              row,
              col,
              parseInput((tick ? rule.checked : rule.unchecked) ?? '').value,
            );
        }
      }
    }
    this.#apply(builder.build({ range: currentRange(this.#selection) }));
  }

  /** A chip-style dropdown cell's chips: its chosen options, in their colours. */
  #chipsAt(rule: DropdownRule, row: number, col: number) {
    return chosenValues(rule, this.#model.getValue(row, col)).map((text) => {
      const colors = chipColors(rule.colors?.[text]);
      return { text, fill: colors.fill, color: colors.text };
    });
  }

  /**
   * Opens the active cell's dropdown by it: its options as chips (or text), the chosen ones ticked,
   * and a pencil to edit the dropdown in the rules panel.
   */
  #openDropdown(query?: string) {
    if (!this.#canEdit) return;
    const model = this.#model;
    const { active } = this.#selection;
    const validation = validationAt(model, active.row, active.col);
    const rule = validation?.rule;
    if (!validation || !isDropdown(rule)) return;
    this.#scrollIntoView(active);
    const layout = this.#layout();
    const zoom = this.#zoom;
    const options = dropdownOptions(model, rule).map((value) => {
      const colors = chipColors(rule.colors?.[value]);
      return { value, fill: colors.fill, color: colors.text };
    });
    const multiple = (rule.multiple ?? false) && (rule.style ?? 'chip') === 'chip';
    this.#dropdown.open({
      anchor: {
        left: layout.colX(active.col) * zoom,
        top: layout.rowY(active.row) * zoom,
        bottom: layout.rowY(active.row + 1) * zoom,
      },
      options,
      chosen: chosenValues(rule, model.getValue(active.row, active.col)),
      chips: (rule.style ?? 'chip') === 'chip',
      multiple,
      onChange: (values) => this.#apply(inputEdit(model, active, values.join(', '))),
      onEdit: this.#controller ? () => this.#controller?.editValidation(validation.id) : null,
      query,
      onType: (text) => {
        this.focus();
        this.#beginEdit('enter', undefined, text);
      },
    });
  }

  /** Whether a cell's dropdown takes several options (it's edited in its list, not as text). */
  #multiSelectAt(cell: CellPosition): boolean {
    const rule = validationAt(this.#model, cell.row, cell.col)?.rule;
    return isDropdown(rule) && (rule.multiple ?? false) && (rule.style ?? 'chip') === 'chip';
  }

  /** A checkbox or dropdown arrow under a point (in a cell with data validation), if any. */
  #cellControlAt(
    layout: GridLayout,
    point: Point,
  ): {
    kind: 'checkbox' | 'dropdown' | 'chip' | 'rating' | 'more';
    cell: CellPosition;
    star?: number;
    /** Which of a dropdown's chips (chip style). */
    chip?: number;
    /** An arrow-style dropdown's arrow. */
    arrow?: boolean;
  } | null {
    const hit = layout.hitTest(point.x, point.y);
    if (hit.area !== 'cell') return null;
    const rule = validationAt(this.#model, hit.row, hit.col)?.rule;
    const smart = this.#smartChipAt(hit.row, hit.col);
    if (!smart && (!rule || rule.kind === 'condition')) return null;
    const cell = { row: hit.row, col: hit.col };
    const left = layout.colX(hit.col);
    const top = layout.rowY(hit.row);
    // The cell's box as drawn (without its gridlines), for the same geometry as the painter.
    const box = {
      x: left,
      y: top,
      width: layout.colX(hit.col + 1) - left - 1,
      height: layout.rowY(hit.row + 1) - top - 1,
    };
    const inside = (b: { x: number; y: number; width: number; height: number }) =>
      point.x >= b.x && point.x <= b.x + b.width && point.y >= b.y && point.y <= b.y + b.height;
    const format = this.#style(hit.row, hit.col);
    if (smart?.kind === 'rating') {
      const star = ratingStars(box, format).findIndex(inside);
      return star === -1 ? null : { kind: 'rating', cell, star };
    }
    if (smart) {
      const chip = smartChipBox(smart, box, format, this.#theme.fontFamily);
      return inside(chip) ? { kind: 'chip', cell } : null;
    }
    if (!rule || rule.kind === 'condition') return null;
    if (rule.kind === 'checkbox') {
      return inside(checkboxBox(box, format)) ? { kind: 'checkbox', cell } : null;
    }
    const style = rule.style ?? 'chip';
    if (style === 'chip') {
      const { chips, more } = chipBoxes(
        this.#chipsAt(rule, hit.row, hit.col),
        box,
        format,
        this.#theme.fontFamily,
        rule.multiple ?? false,
      );
      if (more && inside(more)) return { kind: 'more', cell };
      const chip = chips.findIndex(inside);
      return chip === -1 ? null : { kind: 'dropdown', cell, chip };
    }
    // The arrow, with 2px round it.
    const arrow = style === 'arrow' ? dropdownArrowBox(box, format) : null;
    return arrow &&
      inside({
        x: arrow.x - 2,
        y: arrow.y - 2,
        width: arrow.width + 4,
        height: arrow.height + 4,
      })
      ? { kind: 'dropdown', cell, arrow: true }
      : null;
  }

  /**
   * Insert > Chart: a column chart of the selection (or, for one cell, the data around it), next
   * to it; its editor opens.
   */
  insertChart() {
    const model = this.#model;
    const selected = currentRange(this.#selection);
    const range = isSingleCell(selected)
      ? dataRegion(this.#selection.active, this.#navContext())
      : selected;
    // A first row with text names the series.
    let headers = false;
    for (let col = range.left; col <= range.right; col++) {
      if (typeof model.getValue(range.top, col) === 'string') headers = true;
    }
    const id = Math.max(0, ...model.charts.map((chart) => chart.id)) + 1;
    const chart: SheetChart = {
      id,
      type: 'column',
      range,
      headers: headers && range.bottom > range.top,
      title: '',
      anchor: {
        row: range.top,
        col: Math.min(range.right + 2, model.columnCount - 1),
        dx: 0,
        dy: 0,
      },
      width: 480,
      height: 300,
    };
    this.#apply({ charts: { before: [...model.charts], after: [...model.charts, chart] } });
    this.#selectedChart = id;
    this.#controller?.openChartEditor(id);
  }

  /** Replaces a chart with a changed version (undoably). */
  setChart(chart: SheetChart) {
    const before = [...this.#model.charts];
    const after = before.map((c) => (c.id === chart.id ? chart : c));
    this.#apply({ charts: { before, after } });
  }

  removeChart(id: number) {
    const before = [...this.#model.charts];
    this.#selectedChart = null;
    this.#apply({ charts: { before, after: before.filter((chart) => chart.id !== id) } });
    this.focus();
  }

  #changeChart(id: number, patch: Partial<SheetChart>) {
    const chart = this.#model.charts.find((c) => c.id === id);
    if (chart) this.setChart({ ...chart, ...patch });
  }

  /** A dragged chart's new top-left corner (sheet px) as the cell it's in and an offset. */
  #moveChart(id: number, x: number, y: number) {
    const layout = this.#layout();
    const col = layout.columnAt(Math.max(HEADER_WIDTH, x));
    const row = layout.rowAt(Math.max(HEADER_HEIGHT, y));
    this.#changeChart(id, {
      anchor: {
        row,
        col,
        dx: Math.max(0, x - layout.colX(col)),
        dy: Math.max(0, y - layout.rowY(row)),
      },
    });
  }

  /** Freezes the first `rows` rows and `columns` columns (undoably). */
  setFrozen(rows: number, columns: number) {
    const model = this.#model;
    const before: [number, number] = [model.frozenRows, model.frozenColumns];
    if (before[0] === rows && before[1] === columns) return;
    this.#apply({ frozen: { before, after: [rows, columns] } });
  }

  /** Freezes the first `count` rows/columns, if they fit in the view with room to scroll. */
  #freezeTo(axis: Axis, count: number) {
    const model = this.#model;
    const layout = this.#layout();
    const sizes = axis === 'rows' ? layout.rows : layout.columns;
    const room = axis === 'rows' ? layout.height - HEADER_HEIGHT : layout.width - HEADER_WIDTH;
    if (sizes.offset(count) > room - FREEZE_ROOM) return;
    if (axis === 'rows') this.setFrozen(count, model.frozenColumns);
    else this.setFrozen(model.frozenRows, count);
  }

  #changeStructure(change: StructureChange, select?: CellRange) {
    this.#commitEdit();
    this.#clip = null;
    // Named ranges on this sheet follow the lines (or go with them).
    const workbook = this.#model.workbook;
    const map = lineMap(change);
    const before = workbook.namedRanges;
    const after = before.flatMap((named) => {
      if (named.sheet !== this.#model) return [named];
      const range = mapRange(named.range, change.axis, map);
      return range ? [{ ...named, range }] : [];
    });
    const renamed = before.some((named) => named.sheet === this.#model);
    workbook.apply(
      structureEdits(this.#model, change, select),
      renamed ? { namedRanges: { before, after } } : {},
    );
    if (select) this.#selectRange(select);
    else this.#clampSelection();
  }

  /** After rows/columns go, keeps the selection on the sheet. */
  #clampSelection() {
    const model = this.#model;
    const fits = (r: CellRange) => r.bottom < model.rowCount && r.right < model.columnCount;
    if (this.#selection.ranges.every(fits)) return;
    this.#selectCell(clampCell(this.#selection.active, this.#navContext()));
  }

  focus() {
    // Don't bring up a touch keyboard just because a cell was tapped.
    this.#editor.element.inputMode = this.#touchMode && this.#editor.mode === 'idle' ? 'none' : '';
    this.#editor.element.focus({ preventScroll: true });
  }

  // ---------------------------------------------------------------------------------------------
  // Rendering and scrolling

  #onModelChange = () => {
    this.#version++;
    this.#conditional.clear();
    this.#syncSpacer();
    this.#updateLabel();
    this.#controller?.refresh();
    this.#scheduleRender();
  };

  #syncSpacer() {
    const { spacer } = this.#elements;
    const zoom = this.#zoom;
    const width = (HEADER_WIDTH + this.#model.columns.total) * zoom;
    const height = (HEADER_HEIGHT + this.#model.rows.total) * zoom;
    spacer.style.width = `${Math.min(width, MAX_SCROLL_SIZE)}px`;
    spacer.style.height = `${Math.min(height, MAX_SCROLL_SIZE)}px`;
  }

  #onScroll = () => {
    this.#linkPreview.hide();
    const { scroller } = this.#elements;
    this.#scrollPosition = { left: scroller.scrollLeft, top: scroller.scrollTop };
    this.#scheduleRender();
  };

  #scheduleRender = () => {
    if (this.#frame) return;
    this.#frame = requestAnimationFrame(() => {
      this.#frame = 0;
      this.#render();
    });
  };

  #resize = () => {
    const dpr = window.devicePixelRatio || 1;
    const { canvas, container, scroller, overlay, controls } = this.#elements;
    const zoom = this.#zoom;
    const width = scroller.clientWidth / zoom;
    const height = scroller.clientHeight / zoom;

    this.#dpr = dpr;
    this.#width = width;
    this.#height = height;
    canvas.width = Math.round(scroller.clientWidth * dpr);
    canvas.height = Math.round(scroller.clientHeight * dpr);
    // DOM layers are laid out unzoomed and scaled, like the canvas.
    for (const layer of [overlay, controls]) {
      Object.assign(layer.style, {
        width: `${width}px`,
        height: `${height}px`,
        transform: zoom === 1 ? '' : `scale(${zoom})`,
        transformOrigin: '0 0',
      });
    }
    canvas.style.width = `${canvas.width / dpr}px`;
    canvas.style.height = `${canvas.height / dpr}px`;

    // Shift the canvas so its top-left lands on a whole device pixel, keeping 1px lines crisp.
    const rect = container.getBoundingClientRect();
    const dx = (Math.round(rect.left * dpr) - rect.left * dpr) / dpr;
    const dy = (Math.round(rect.top * dpr) - rect.top * dpr) / dpr;
    canvas.style.transform = `translate(${dx}px, ${dy}px)`;

    if (this.#reveal && width > 0 && height > 0) {
      this.#reveal = false;
      this.#scrollIntoView(this.#selection.active);
    }
    // Resizing cleared the canvas, so repaint now rather than show a blank frame.
    this.#render();
  };

  #watchDpr() {
    this.#dprQuery?.removeEventListener('change', this.#onDprChange);
    this.#dprQuery = matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    this.#dprQuery.addEventListener('change', this.#onDprChange);
  }

  /** The controller changed: a new zoom, or a formula typed on another sheet to outline here. */
  #onControllerChange = () => {
    const zoom = this.#controller?.zoom ?? 1;
    if (zoom === this.#zoom) {
      this.#scheduleRender();
      return;
    }
    // Keep the same cells at the top left.
    const before = this.#layout();
    this.#zoom = zoom;
    this.#editor.zoom = zoom;
    this.#syncSpacer();
    this.#resize();
    this.#scrollContentTo(before.scrollLeft, before.scrollTop);
  };

  #onDprChange = () => {
    this.#watchDpr();
    this.#resize();
  };

  #render() {
    if (this.#frame) {
      cancelAnimationFrame(this.#frame);
      this.#frame = 0;
    }
    if (this.#width === 0 || this.#height === 0) return;

    const layout = this.#layout();
    const model = this.#model;
    const drag = this.#drag;
    paintGrid({
      ctx: this.#ctx,
      // The canvas maps unzoomed px to device px.
      dpr: this.#dpr * this.#zoom,
      layout,
      display: this.#display,
      merges: model.merges,
      hiddenRows: model.hiddenRows,
      hiddenColumns: model.hiddenColumns,
      editing: this.#editor.cell,
      selection: this.#selection,
      theme: this.#theme,
      style: this.#style,
      marks: this.#marks,
      hover: drag ? null : this.#hover,
      fontFamily: this.#theme.fontFamily,
      filter: model.filter
        ? {
            range: model.filter.range,
            active: new Set(Object.keys(model.filter.hidden).map(Number)),
          }
        : null,
      headerFont: this.#headerFont,
      headerSelectedFont: this.#headerSelectedFont,
    });
    this.#overlays.update(layout, {
      selection: this.#selection,
      activeRange: this.#activeRange(),
      copyRange: this.#clip?.visible ? this.#clip.range : null,
      fillRange: drag?.kind === 'fill' ? drag.target : null,
      moveRange:
        drag?.kind === 'move' && !rangesEqual(drag.target, drag.source) ? drag.target : null,
      references: this.#overlayReferences(),
      collaborators: (this.#controller?.collaborators ?? []).filter(
        (other) => other.sheet === model.gid,
      ),
    });
    this.#controls.update(
      layout,
      currentRange(this.#selection),
      // No fill handle where nothing can be edited (a touch selection still has its handles).
      this.#editor.mode !== 'idle' || (!this.#canEdit && !this.#touchMode)
        ? 'none'
        : this.#touchMode
          ? 'touch'
          : 'mouse',
    );
    if (this.#editor.cell) this.#placeEditor(layout);
    this.#updateCommentCard(layout);
    this.#charts.update(layout, model, this.#selectedChart, this.#zoom, this.#version);
    this.#mirror.scheduleUpdate(() => this.#mirrorSnapshot(layout));
    this.#growIfNearEnd(layout);
  }

  /**
   * What a cell shows; a checkbox, a dropdown shown as chips, or a smart chip shows no text (they're
   * drawn instead, see #marks).
   */
  #display = (row: number, col: number) => {
    if (this.#smartChipAt(row, col)) return { text: '', align: 'left' as const };
    const rule = validationAt(this.#model, row, col)?.rule;
    if (rule?.kind === 'checkbox' || (isDropdown(rule) && (rule.style ?? 'chip') === 'chip')) {
      return { text: '', align: 'center' as const };
    }
    return this.#model.getDisplay(row, col);
  };

  /** Notes, invalid data, dropdowns and checkboxes in a range of cells (for painting). */
  #marks = (range: CellRange): Map<string, CellMarks> => {
    const model = this.#model;
    const marks = new Map<string, CellMarks>();
    const mark = (row: number, col: number) => {
      const key = `${row}:${col}`;
      let found = marks.get(key);
      if (!found) {
        found = {};
        marks.set(key, found);
      }
      return found;
    };
    for (const [row, col] of model.notesIn(range)) mark(row, col).note = true;
    for (const [row, col, format] of model.formatsIn(range)) {
      if (!format.chip) continue;
      const chip = this.#smartChipAt(row, col);
      if (chip) mark(row, col).smartChip = chip;
    }
    for (const [row, col, thread] of model.commentsIn(range)) {
      if (!thread.resolved) mark(row, col).comment = true;
    }
    for (const validation of model.validations) {
      for (const r of validation.ranges) {
        const top = Math.max(r.top, range.top);
        const bottom = Math.min(r.bottom, range.bottom);
        const left = Math.max(r.left, range.left);
        const right = Math.min(r.right, range.right);
        for (let row = top; row <= bottom; row++) {
          if (model.isRowHidden(row)) continue;
          for (let col = left; col <= right; col++) {
            if (validationAt(model, row, col) !== validation) continue;
            const value = model.getValue(row, col);
            const found = mark(row, col);
            const { rule } = validation;
            if (rule.kind === 'checkbox') found.checkbox = isChecked(rule, value);
            else if (isDropdown(rule)) {
              const style = rule.style ?? 'chip';
              if (style === 'chip') {
                found.chips = this.#chipsAt(rule, row, col);
                found.multiple = rule.multiple ?? false;
              } else if (style === 'arrow') found.dropdown = true;
            }
            if (!isValid(model, validation, row, col, value)) found.invalid = true;
          }
        }
      }
    }
    return marks;
  };

  showMessage(message: string) {
    this.#showToast(message);
  }

  /** Shows a short message at the bottom of the grid (e.g. why input was rejected). */
  #showToast(message: string) {
    this.#toast.textContent = message;
    this.#toast.hidden = false;
    clearTimeout(this.#toastTimer);
    this.#toastTimer = window.setTimeout(() => {
      this.#toast.hidden = true;
    }, 4000);
  }

  /** A cell's format as drawn: its own, with conditional formatting over it. */
  #style = (row: number, col: number): CellFormat | undefined => {
    const own = this.#model.formatAt(row, col);
    const conditional = this.#conditional.styleAt(row, col);
    return conditional ? { ...own, ...conditional } : own;
  };

  #layout(): GridLayout {
    const model = this.#model;
    const { scroller } = this.#elements;
    return new GridLayout(
      model.rows,
      model.columns,
      model.frozenRows,
      model.frozenColumns,
      this.#width,
      this.#height,
      toContent(
        scroller.scrollLeft / this.#zoom,
        (scroller.scrollWidth - scroller.clientWidth) / this.#zoom,
        model.columns.total - (this.#width - HEADER_WIDTH),
      ),
      toContent(
        scroller.scrollTop / this.#zoom,
        (scroller.scrollHeight - scroller.clientHeight) / this.#zoom,
        model.rows.total - (this.#height - HEADER_HEIGHT),
      ),
    );
  }

  #scrollContentTo(left: number, top: number) {
    const model = this.#model;
    const { scroller } = this.#elements;
    const zoom = this.#zoom;
    scroller.scrollLeft =
      toScroll(
        Math.max(0, left),
        (scroller.scrollWidth - scroller.clientWidth) / zoom,
        model.columns.total - (this.#width - HEADER_WIDTH),
      ) * zoom;
    scroller.scrollTop =
      toScroll(
        Math.max(0, top),
        (scroller.scrollHeight - scroller.clientHeight) / zoom,
        model.rows.total - (this.#height - HEADER_HEIGHT),
      ) * zoom;
  }

  /** Scrolls the least amount that shows `cell` (cells in frozen rows/columns are always shown). */
  #scrollIntoView(cell: CellPosition) {
    const layout = this.#layout();
    let { scrollLeft, scrollTop } = layout;
    if (cell.row >= layout.frozenRows) {
      const start = layout.rows.offset(cell.row) - layout.frozenHeight;
      const end = layout.rows.offset(cell.row + 1) - layout.frozenHeight;
      if (start < scrollTop) scrollTop = start;
      else if (end > scrollTop + layout.viewHeight)
        scrollTop = Math.min(start, end - layout.viewHeight);
    }
    if (cell.col >= layout.frozenColumns) {
      const start = layout.columns.offset(cell.col) - layout.frozenWidth;
      const end = layout.columns.offset(cell.col + 1) - layout.frozenWidth;
      if (start < scrollLeft) scrollLeft = start;
      else if (end > scrollLeft + layout.viewWidth)
        scrollLeft = Math.min(start, end - layout.viewWidth);
    }
    if (scrollLeft !== layout.scrollLeft || scrollTop !== layout.scrollTop) {
      this.#scrollContentTo(scrollLeft, scrollTop);
    }
  }

  /** Adds rows/columns when scrolling comes within one viewport of the end. */
  #growIfNearEnd(layout: GridLayout) {
    const remainingRows =
      layout.rows.total - layout.frozenHeight - layout.scrollTop - layout.viewHeight;
    const remainingColumns =
      layout.columns.total - layout.frozenWidth - layout.scrollLeft - layout.viewWidth;
    this.#grow('rows', remainingRows < layout.viewHeight, ROW_GROWTH);
    this.#grow('columns', remainingColumns < layout.viewWidth, COLUMN_GROWTH);
  }

  #grow(axis: Axis, nearEnd: boolean, by: number) {
    const count = axis === 'rows' ? this.#model.rowCount : this.#model.columnCount;
    if (!nearEnd || this.#grownAt[axis] === count) return;
    this.#grownAt[axis] = count;
    this.#model.grow(axis, by);
  }

  #mirrorSnapshot(layout: GridLayout) {
    const model = this.#model;
    const [rowStart, rowEnd] = layout.visibleRows();
    const [colStart, colEnd] = layout.visibleColumns();
    const span = (from: number, to: number) =>
      Array.from({ length: to - from }, (_, i) => from + i);
    const ranges = this.#selection.ranges;
    return {
      label: model.name,
      rowCount: model.rowCount,
      columnCount: model.columnCount,
      rows: [...span(0, layout.frozenRows), ...span(rowStart, rowEnd)].filter(
        (row) => !model.isRowHidden(row),
      ),
      columns: [...span(0, layout.frozenColumns), ...span(colStart, colEnd)],
      columnLabel,
      text: (row: number, col: number) => model.getDisplay(row, col)?.text ?? '',
      selected: (row: number, col: number) => ranges.some((r) => containsCell(r, { row, col })),
    };
  }

  // ---------------------------------------------------------------------------------------------
  // Selection

  #setSelection(
    selection: Selection,
    {
      scrollTo,
      keepTabOrigin = false,
      keepSelectAll = false,
    }: { scrollTo?: CellPosition; keepTabOrigin?: boolean; keepSelectAll?: boolean } = {},
  ) {
    this.#selection = selection;
    if (this.#rangePrompt.isOpen) {
      const model = this.#model;
      this.#rangePrompt.update(
        formatAddress(currentRange(selection), model.rowCount, model.columnCount),
      );
    }
    if (!keepTabOrigin) this.#tabOrigin = null;
    if (!keepSelectAll) this.#selectAllCycle = null;
    if (scrollTo) this.#scrollIntoView(scrollTo);
    this.#updateLabel();
    this.#announceSelection();
    this.#controller?.refresh();
    this.#scheduleRender();
  }

  /** Selects one cell, or the whole merged cell it belongs to. */
  #selectCell(cell: CellPosition, scroll = true) {
    const merge = this.#model.mergeAt(cell.row, cell.col);
    const active = merge ? { row: merge.top, col: merge.left } : cell;
    this.#setSelection(
      { ranges: [merge ?? rangeOf(cell)], active, anchor: active },
      { scrollTo: scroll ? cell : undefined },
    );
  }

  #selectRange(range: CellRange) {
    const corner = { row: range.top, col: range.left };
    this.#setSelection({ ranges: [range], active: corner, anchor: corner }, { scrollTo: corner });
  }

  #activeRange(): CellRange {
    const { active } = this.#selection;
    return this.#model.mergeAt(active.row, active.col) ?? rangeOf(active);
  }

  #withMerges(range: CellRange): CellRange {
    return expandToMerges(range, this.#model.merges);
  }

  /** Whole rows/columns from `from` to `to`. */
  #lineRange(axis: Axis, from: number, to: number): CellRange {
    const model = this.#model;
    return axis === 'columns'
      ? { top: 0, bottom: model.rowCount - 1, left: Math.min(from, to), right: Math.max(from, to) }
      : {
          left: 0,
          right: model.columnCount - 1,
          top: Math.min(from, to),
          bottom: Math.max(from, to),
        };
  }

  #isWholeLines(range: CellRange, axis: Axis): boolean {
    const model = this.#model;
    return axis === 'columns'
      ? range.top === 0 && range.bottom === model.rowCount - 1
      : range.left === 0 && range.right === model.columnCount - 1;
  }

  /** Every row (or column) covered by the selection, in order. */
  #selectedLines(axis: Axis): number[] {
    const lines = new Set<number>();
    for (const range of this.#selection.ranges) {
      const [start, end] = axis === 'rows' ? [range.top, range.bottom] : [range.left, range.right];
      for (let i = start; i <= end && lines.size < MAX_RESIZE_LINES; i++) lines.add(i);
    }
    return [...lines].sort((a, b) => a - b);
  }

  #crossesFreeze(range: CellRange): boolean {
    const { frozenRows, frozenColumns } = this.#model;
    return (
      (frozenRows > 0 && range.top < frozenRows && range.bottom >= frozenRows) ||
      (frozenColumns > 0 && range.left < frozenColumns && range.right >= frozenColumns)
    );
  }

  #navContext(): NavContext {
    const model = this.#model;
    return {
      rowCount: model.rowCount,
      columnCount: model.columnCount,
      isEmpty: (row, col) => model.isEmpty(row, col),
      isHidden: (row) => model.isRowHidden(row),
      isColumnHidden: (col) => model.isColumnHidden(col),
      mergeAt: (row, col) => model.mergeAt(row, col),
    };
  }

  /** Describes the active cell through the focused editor's label (read when focus arrives). */
  #updateLabel() {
    const { active } = this.#selection;
    const address = cellAddress(active);
    const value = this.#model.getDisplay(active.row, active.col)?.text;
    this.#editor.element.setAttribute(
      'aria-label',
      this.#editor.mode === 'idle'
        ? `Cell ${address}${value ? `, ${value}` : ''}`
        : `Editing cell ${address}`,
    );
  }

  /** Tells screen readers what's selected now. */
  #announceSelection() {
    const { ranges, active } = this.#selection;
    const range = currentRange(this.#selection);
    if (ranges.length === 1 && rangesEqual(range, this.#activeRange())) {
      const value = this.#model.getDisplay(active.row, active.col)?.text;
      this.#mirror.announce(`${cellAddress(active)}, ${value || 'empty'}`);
    } else {
      const from = cellAddress({ row: range.top, col: range.left });
      const to = cellAddress({ row: range.bottom, col: range.right });
      this.#mirror.announce(`${from} to ${to} selected`);
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Pointer

  /** Where an event happened in the grid, in unzoomed px (as the layout measures). */
  #localPoint(event: MouseEvent): Point {
    const rect = this.#elements.container.getBoundingClientRect();
    return {
      x: (event.clientX - rect.left) / this.#zoom,
      y: (event.clientY - rect.top) / this.#zoom,
    };
  }

  /** Inside the grid and not on a scrollbar. */
  #inClientArea({ x, y }: Point): boolean {
    const { scroller } = this.#elements;
    const zoom = this.#zoom;
    return x >= 0 && y >= 0 && x < scroller.clientWidth / zoom && y < scroller.clientHeight / zoom;
  }

  #cellAtClamped(point: Point): CellPosition {
    const layout = this.#layout();
    const x = Math.min(Math.max(point.x, HEADER_WIDTH), layout.width - 1);
    const y = Math.min(Math.max(point.y, HEADER_HEIGHT), layout.height - 1);
    return { row: layout.rowAt(y), col: layout.columnAt(x) };
  }

  #onMouseDown = (event: MouseEvent) => {
    // Keep focus in the editor and stop text selection, but leave the scrollbars working.
    if (this.#inClientArea(this.#localPoint(event))) event.preventDefault();
  };

  #onPointerDown = (event: PointerEvent) => {
    // On a Mac, Ctrl+click is a right-click.
    if (event.button !== 0 || (IS_MAC && event.ctrlKey)) return;
    const point = this.#localPoint(event);
    if (!this.#inClientArea(point)) return;

    this.#touchMode = event.pointerType === 'touch';
    if (this.#selectedChart !== null) {
      this.#selectedChart = null;
      this.#scheduleRender();
    }
    if (!this.#touchMode && this.#startPointing(point, event)) return;
    this.focus();
    this.#menu.close(false);
    this.#commitEdit();
    if (this.#touchMode) {
      // A touch drag scrolls natively; it only selects if it turns out to be a tap.
      this.#tap = { pointerId: event.pointerId, ...point };
      this.#scheduleRender();
      return;
    }

    const layout = this.#layout();
    // Without edit access, the grid only selects (and opens links' cards).
    const canEdit = this.#canEdit;
    if (canEdit && this.#unhideAt(layout, point)) return;
    const filterColumn = canEdit ? this.#filterButtonAt(layout, point) : null;
    if (filterColumn !== null) {
      this.#openFilterMenu(filterColumn);
      return;
    }
    const control = canEdit ? this.#cellControlAt(layout, point) : null;
    if (control && !event.shiftKey && !event.ctrlKey && !event.metaKey) {
      this.#selectCell(control.cell, false);
      if (control.kind === 'checkbox') this.#toggleCheckboxes();
      // "⋯" opens the dropdown too, as in Sheets (its chosen options are ticked there).
      else if (control.kind === 'dropdown' || control.kind === 'more') this.#openDropdown();
      else if (control.kind === 'rating') this.#setRating(control.cell, (control.star ?? 0) + 1);
      else this.#openChip(control.cell);
      return;
    }
    const resize = canEdit ? this.#resizeTarget(layout, point) : null;
    if (resize) {
      const sizes = resize.axis === 'columns' ? layout.columns : layout.rows;
      const frozen = resize.axis === 'columns' ? layout.frozenColumns : layout.frozenRows;
      const scrolled = resize.index >= frozen;
      const edge =
        resize.axis === 'columns'
          ? layout.paneX(resize.index, scrolled)
          : layout.paneY(resize.index, scrolled);
      const size = sizes.size(resize.index);
      this.#drag = {
        kind: 'resize',
        ...resize,
        origin: resize.axis === 'columns' ? point.x : point.y,
        edge,
        startSize: size,
        size,
      };
      this.#overlays.showResizeLine(resize.axis, edge + size, layout);
      this.#elements.scroller.setPointerCapture(event.pointerId);
      return;
    }

    const plain = !event.shiftKey && !event.ctrlKey && !event.metaKey;
    const grab =
      plain && canEdit
        ? (this.#freezeDragAt(layout, point) ??
          this.#lineDragAt(layout, point) ??
          this.#moveDragAt(layout, point))
        : null;
    if (grab) {
      this.#drag = grab;
      this.#pointer = point;
      this.#elements.scroller.style.cursor = 'grabbing';
      this.#elements.scroller.setPointerCapture(event.pointerId);
      return;
    }

    const mode = this.#selectAt(
      layout,
      point,
      event.shiftKey,
      IS_MAC ? event.metaKey : event.ctrlKey,
    );
    if (mode) {
      this.#pointer = point;
      this.#drag = { kind: 'select', mode };
      this.#elements.scroller.setPointerCapture(event.pointerId);
    }
  };

  /** Selects what's under a click or tap. Returns how a drag from there would extend it, if at all. */
  #selectAt(
    layout: GridLayout,
    point: Point,
    extend: boolean,
    add: boolean,
  ): 'cells' | Axis | null {
    const hit = layout.hitTest(point.x, point.y);
    const selection = this.#selection;
    if (hit.area === 'outside') return null;
    if (hit.area === 'corner') {
      this.#setSelection({
        ranges: [this.#lineRange('rows', 0, this.#model.rowCount - 1)],
        active: selection.active,
        anchor: { row: 0, col: 0 },
      });
      return null;
    }
    if (hit.area !== 'cell') {
      const axis = hit.area === 'column-header' ? 'columns' : 'rows';
      this.#selectLineByPointer(axis, axis === 'columns' ? hit.col : hit.row, extend, add, layout);
      return axis;
    }

    const cell = { row: hit.row, col: hit.col };
    if (extend) {
      this.#setSelection(
        withCurrentRange(selection, this.#withMerges(rangeOf(selection.anchor, cell))),
      );
      return 'cells';
    }
    if (add) {
      const index = selection.ranges.findIndex((range) => containsCell(range, cell));
      if (index >= 0 && (selection.ranges.length > 1 || !isSingleCell(selection.ranges[0]))) {
        // Cmd/Ctrl+click inside the selection takes that cell out of it (as in Sheets).
        const ranges = [
          ...selection.ranges.slice(0, index),
          ...subtractCell(selection.ranges[index], cell),
          ...selection.ranges.slice(index + 1),
        ];
        if (ranges.length === 0) return null;
        const last = ranges[ranges.length - 1];
        const corner = { row: last.top, col: last.left };
        this.#setSelection({ ranges, active: corner, anchor: corner });
        return null;
      }
      const range = this.#withMerges(rangeOf(cell));
      const active = { row: range.top, col: range.left };
      this.#setSelection({ ranges: addRange(selection.ranges, range), active, anchor: active });
      return 'cells';
    }
    this.#selectCell(cell, false);
    return 'cells';
  }

  #selectLineByPointer(
    axis: Axis,
    index: number,
    extend: boolean,
    add: boolean,
    layout: GridLayout,
  ) {
    const selection = this.#selection;
    if (extend) {
      const from = axis === 'columns' ? selection.anchor.col : selection.anchor.row;
      this.#setSelection(withCurrentRange(selection, this.#lineRange(axis, from, index)));
      return;
    }
    // The active cell becomes the first visible cell of the row/column (as in Sheets).
    const firstRow = layout.frozenRows > 0 ? 0 : layout.visibleRows()[0];
    const firstCol = layout.frozenColumns > 0 ? 0 : layout.visibleColumns()[0];
    const range = this.#lineRange(axis, index, index);
    this.#setSelection({
      ranges: add ? [...selection.ranges, range] : [range],
      active: axis === 'columns' ? { row: firstRow, col: index } : { row: index, col: firstCol },
      anchor: axis === 'columns' ? { row: 0, col: index } : { row: index, col: 0 },
    });
  }

  #onPointerMove = (event: PointerEvent) => {
    const point = this.#localPoint(event);
    const tap = this.#tap;
    if (tap && event.pointerId === tap.pointerId) {
      if (Math.hypot(point.x - tap.x, point.y - tap.y) > TAP_SLOP) this.#tap = null;
      return;
    }
    const drag = this.#drag;
    if (!drag) {
      // Over the scroller or its spacer (which covers the sheet), not the editor or handles.
      if (event.pointerType === 'mouse' && this.#elements.scroller.contains(event.target as Node)) {
        this.#updateCursor(point);
        this.#updateHover(point);
        this.#showNoteAt(point);
        this.#showChipCardAt(point);
        this.#showLinkPreviewAt(point);
      } else this.#updateHover(null);
      return;
    }
    this.#pointer = point;
    switch (drag.kind) {
      case 'resize': {
        const along = drag.axis === 'columns' ? point.x : point.y;
        drag.size = Math.min(
          MAX_SIZE,
          Math.max(MIN_SIZE, Math.round(drag.startSize + along - drag.origin)),
        );
        this.#overlays.showResizeLine(drag.axis, drag.edge + drag.size, this.#layout());
        return;
      }
      case 'fill':
        drag.target = this.#fillTarget(drag.source, this.#cellAtClamped(point));
        this.#scheduleRender();
        break;
      case 'handle':
      case 'select':
        this.#dragSelectTo(point);
        break;
      case 'reference':
        this.#pointAt(this.#cellAtClamped(point));
        break;
      case 'lines':
      case 'move':
      case 'freeze':
        this.#dragGrabbedTo(point);
        break;
    }
    if (!this.#autoScrollFrame && this.#autoScrollDelta(point)) {
      this.#autoScrollFrame = requestAnimationFrame(this.#autoScroll);
    }
  };

  #onPointerUp = (event: PointerEvent) => {
    const tap = this.#tap;
    if (tap && event.pointerId === tap.pointerId) {
      this.#tap = null;
      if (event.type === 'pointerup') this.#selectAt(this.#layout(), tap, false, false);
      if (event.type === 'pointerup') this.#applyPaint();
      return;
    }
    const drag = this.#drag;
    if (!drag) return;
    this.#drag = null;
    cancelAnimationFrame(this.#autoScrollFrame);
    this.#autoScrollFrame = 0;
    const target = event.target as Element;
    if (target.hasPointerCapture?.(event.pointerId)) target.releasePointerCapture(event.pointerId);
    if (event.type !== 'pointerup') {
      this.#overlays.hideResizeLine();
      this.#scheduleRender();
      return;
    }

    if (drag.kind === 'resize') {
      this.#overlays.hideResizeLine();
      if (drag.size !== drag.startSize) this.#resizeLines(drag.axis, drag.index, () => drag.size);
    } else if (drag.kind === 'lines') {
      this.#overlays.hideResizeLine();
      this.#elements.scroller.style.cursor = '';
      if (drag.dragged) this.moveLines(drag.axis, drag.from, drag.count, drag.to);
      else this.#selectLineByPointer(drag.axis, drag.index, false, false, this.#layout());
    } else if (drag.kind === 'move') {
      this.#elements.scroller.style.cursor = '';
      this.#moveCells(drag.source, drag.target);
    } else if (drag.kind === 'freeze') {
      this.#overlays.hideResizeLine();
      this.#elements.scroller.style.cursor = '';
      this.#freezeTo(drag.axis, drag.count);
    } else if (drag.kind === 'select') {
      this.#applyPaint();
      const { active } = this.#selection;
      if (rangesEqual(currentRange(this.#selection), this.#activeRange())) {
        this.#showLinkPreview(active, this.#localPoint(event));
      }
    } else if (drag.kind === 'fill') {
      if (drag.target) {
        const toggle = IS_MAC ? event.altKey : event.ctrlKey;
        this.#apply(fillEdit(this.#model, drag.source, drag.target, toggle));
        const filled = unionRange(drag.source, drag.target);
        this.#setSelection({ ...this.#selection, ranges: [filled] });
      }
      this.#scheduleRender();
    }
  };

  #onDoubleClick = (event: MouseEvent) => {
    const point = this.#localPoint(event);
    // Still editing: the clicks pointed at a cell for a formula.
    if (!this.#inClientArea(point) || this.#editor.mode !== 'idle') return;
    const layout = this.#layout();
    const resize = this.#canEdit ? this.#resizeTarget(layout, point) : null;
    if (resize) {
      this.#autofit(resize.axis, resize.index);
      return;
    }
    if (layout.hitTest(point.x, point.y).area === 'cell') this.#beginEdit('edit');
  };

  #onFillHandleDown = (event: PointerEvent) => {
    if (event.button !== 0 || !this.#canEdit) return;
    event.preventDefault();
    event.stopPropagation();
    this.focus();
    this.#commitEdit();
    this.#drag = { kind: 'fill', source: currentRange(this.#selection), target: null };
    (event.currentTarget as Element).setPointerCapture(event.pointerId);
  };

  /** Double-click the fill handle: fill down alongside the neighbouring column's data. */
  #onFillHandleDoubleClick = () => {
    const source = currentRange(this.#selection);
    const target = fillDownTarget(this.#model, source);
    if (!target) return;
    this.#apply(fillEdit(this.#model, source, target, false));
    this.#setSelection({ ...this.#selection, ranges: [target] });
  };

  #onTouchHandleDown = (event: PointerEvent) => {
    event.preventDefault();
    event.stopPropagation();
    const range = currentRange(this.#selection);
    const fixed =
      event.currentTarget === this.#controls.startHandle
        ? { row: range.bottom, col: range.right }
        : { row: range.top, col: range.left };
    this.#drag = { kind: 'handle', fixed };
    (event.currentTarget as Element).setPointerCapture(event.pointerId);
  };

  /**
   * Where a fill-handle drag to `cell` fills: the selection extended along whichever axis the
   * pointer is further outside it (ties go vertical), or null while inside it (as in Sheets).
   */
  #fillTarget(source: CellRange, cell: CellPosition): CellRange | null {
    const down = cell.row - source.bottom;
    const up = source.top - cell.row;
    const right = cell.col - source.right;
    const left = source.left - cell.col;
    const vertical = Math.max(down, up, 0);
    const horizontal = Math.max(right, left, 0);
    if (vertical === 0 && horizontal === 0) return null;
    if (vertical >= horizontal) {
      return down > 0 ? { ...source, bottom: cell.row } : { ...source, top: cell.row };
    }
    return right > 0 ? { ...source, right: cell.col } : { ...source, left: cell.col };
  }

  /** Shades the checkbox or chip under the mouse (`null`: none), as Sheets does. */
  #updateHover(point: Point | null) {
    const control =
      point && this.#inClientArea(point) ? this.#cellControlAt(this.#layout(), point) : null;
    const next: CellHover | null =
      control && control.kind !== 'rating'
        ? {
            ...control.cell,
            chip: control.chip,
            more: control.kind === 'more',
            arrow: control.arrow ?? false,
          }
        : null;
    const hover = this.#hover;
    if (
      hover?.row === next?.row &&
      hover?.col === next?.col &&
      hover?.chip === next?.chip &&
      hover?.more === next?.more &&
      hover?.arrow === next?.arrow
    ) {
      return;
    }
    this.#hover = next;
    this.#scheduleRender();
  }

  #updateCursor(point: Point) {
    const layout = this.#layout();
    if (!this.#canEdit) {
      this.#elements.scroller.style.cursor = '';
      return;
    }
    const target = this.#inClientArea(point) ? this.#resizeTarget(layout, point) : null;
    const grab =
      !target &&
      (this.#freezeDragAt(layout, point) ??
        this.#lineDragAt(layout, point) ??
        this.#moveDragAt(layout, point));
    this.#elements.scroller.style.cursor =
      this.#unhideBand(layout, point) || this.#filterButtonAt(layout, point) !== null
        ? 'pointer'
        : target
          ? target.axis === 'columns'
            ? 'col-resize'
            : 'row-resize'
          : grab
            ? 'grab'
            : '';
  }

  /**
   * Pressing on a freeze bar (the line after frozen rows/columns, in the headers; with none frozen,
   * the edge of the corner box) starts dragging it.
   */
  #freezeDragAt(layout: GridLayout, { x, y }: Point): Drag | null {
    const rowBar = layout.frozenRows > 0 ? layout.bodyTop : HEADER_HEIGHT;
    const columnBar = layout.frozenColumns > 0 ? layout.bodyLeft : HEADER_WIDTH;
    if (x < HEADER_WIDTH && Math.abs(y - rowBar) <= 3) {
      return { kind: 'freeze', axis: 'rows', count: layout.frozenRows };
    }
    if (y < HEADER_HEIGHT && Math.abs(x - columnBar) <= 3) {
      return { kind: 'freeze', axis: 'columns', count: layout.frozenColumns };
    }
    return null;
  }

  /** Pressing on a header of the selected rows/columns picks them up to move (as in Sheets). */
  #lineDragAt(layout: GridLayout, point: Point): Drag | null {
    const hit = layout.hitTest(point.x, point.y);
    if (hit.area !== 'row-header' && hit.area !== 'column-header') return null;
    if (this.#resizeTarget(layout, point) || this.#unhideBand(layout, point)) return null;
    const axis: Axis = hit.area === 'row-header' ? 'rows' : 'columns';
    const index = axis === 'rows' ? hit.row : hit.col;
    const range = currentRange(this.#selection);
    if (this.#selection.ranges.length !== 1 || !this.#isWholeLines(range, axis)) return null;
    const [start, end] = axis === 'rows' ? [range.top, range.bottom] : [range.left, range.right];
    if (index < start || index > end) return null;
    return {
      kind: 'lines',
      axis,
      from: start,
      count: end - start + 1,
      to: start,
      index,
      dragged: false,
    };
  }

  /** Pressing on the selection's border picks its cells up to move (as in Sheets). */
  #moveDragAt(layout: GridLayout, point: Point): Drag | null {
    if (this.#selection.ranges.length !== 1 || this.#editor.mode !== 'idle') return null;
    if (layout.hitTest(point.x, point.y).area !== 'cell') return null;
    const range = currentRange(this.#selection);
    if (this.#isWholeLines(range, 'rows') || this.#isWholeLines(range, 'columns')) return null;
    const left = layout.colX(range.left);
    const right = layout.colX(range.right + 1);
    const top = layout.rowY(range.top);
    const bottom = layout.rowY(range.bottom + 1);
    const near = (a: number, b: number) => Math.abs(a - b) <= 3;
    const withinX = point.x >= left - 3 && point.x <= right + 3;
    const withinY = point.y >= top - 3 && point.y <= bottom + 3;
    const onBorder =
      (withinY && (near(point.x, left) || near(point.x, right))) ||
      (withinX && (near(point.y, top) || near(point.y, bottom)));
    if (!onBorder) return null;
    const cell = this.#cellAtClamped(point);
    const grab = {
      row: Math.min(Math.max(cell.row - range.top, 0), range.bottom - range.top),
      col: Math.min(Math.max(cell.col - range.left, 0), range.right - range.left),
    };
    return { kind: 'move', source: range, grab, target: range };
  }

  /** Follows the pointer while rows/columns or cells are being dragged to a new place. */
  #dragGrabbedTo(point: Point) {
    const drag = this.#drag;
    const layout = this.#layout();
    if (drag?.kind === 'lines') {
      drag.dragged = true;
      const rows = drag.axis === 'rows';
      const along = rows ? Math.max(point.y, HEADER_HEIGHT) : Math.max(point.x, HEADER_WIDTH);
      const index = rows ? layout.rowAt(along) : layout.columnAt(along);
      const edge = (i: number) => (rows ? layout.rowY(i) : layout.colX(i));
      let boundary = along - edge(index) > (edge(index + 1) - edge(index)) / 2 ? index + 1 : index;
      // Dropping inside the dragged lines leaves them where they are.
      if (boundary > drag.from && boundary < drag.from + drag.count) boundary = drag.from;
      drag.to = boundary <= drag.from ? boundary : boundary - drag.count;
      this.#overlays.showResizeLine(drag.axis, edge(boundary), layout);
    } else if (drag?.kind === 'freeze') {
      // Measured from the top/left of the sheet: frozen lines are always the first ones.
      const rows = drag.axis === 'rows';
      const sizes = rows ? layout.rows : layout.columns;
      const along = Math.max(0, rows ? point.y - HEADER_HEIGHT : point.x - HEADER_WIDTH);
      const room =
        (rows ? layout.height - HEADER_HEIGHT : layout.width - HEADER_WIDTH) - FREEZE_ROOM;
      const index = sizes.indexAt(along);
      let count = along - sizes.offset(index) > sizes.size(index) / 2 ? index + 1 : index;
      while (count > 0 && sizes.offset(count) > room) count--;
      drag.count = count;
      const at = sizes.offset(count) + (rows ? HEADER_HEIGHT : HEADER_WIDTH);
      this.#overlays.showResizeLine(drag.axis, at, layout);
    } else if (drag?.kind === 'move') {
      const model = this.#model;
      const cell = this.#cellAtClamped(point);
      const height = drag.source.bottom - drag.source.top;
      const width = drag.source.right - drag.source.left;
      const top = Math.min(Math.max(cell.row - drag.grab.row, 0), model.rowCount - 1 - height);
      const left = Math.min(Math.max(cell.col - drag.grab.col, 0), model.columnCount - 1 - width);
      drag.target = { top, left, bottom: top + height, right: left + width };
      this.#scheduleRender();
    }
  }

  /** Moves the cells `source` to `target` (same size), and selects them there. */
  #moveCells(source: CellRange, target: CellRange) {
    if (rangesEqual(source, target)) return;
    this.#clip = null;
    const to = { row: target.top, col: target.left };
    this.#model.workbook.apply(moveCellsEdits(this.#model, source, to));
    const { active } = this.#selection;
    const moved = {
      row: active.row + target.top - source.top,
      col: active.col + target.left - source.left,
    };
    this.#setSelection({ ranges: [target], active: moved, anchor: moved });
  }

  /** The row/column boundary under a point in the headers, if it's close enough to drag. */
  #resizeTarget(layout: GridLayout, { x, y }: Point): { axis: Axis; index: number } | null {
    if (y < HEADER_HEIGHT && x >= HEADER_WIDTH) {
      const col = layout.columnAt(x);
      const scrolled = col >= layout.frozenColumns;
      const index = boundaryAt(
        x,
        col,
        layout.paneX(col, scrolled),
        layout.paneX(col + 1, scrolled),
        scrolled ? layout.bodyLeft : HEADER_WIDTH,
      );
      return index === null ? null : { axis: 'columns', index };
    }
    if (x < HEADER_WIDTH && y >= HEADER_HEIGHT) {
      const row = layout.rowAt(y);
      const scrolled = row >= layout.frozenRows;
      const index = boundaryAt(
        y,
        row,
        layout.paneY(row, scrolled),
        layout.paneY(row + 1, scrolled),
        scrolled ? layout.bodyTop : HEADER_HEIGHT,
      );
      return index === null ? null : { axis: 'rows', index };
    }
    return null;
  }

  /** The band of hidden rows/columns whose marker (in the headers) is under a point. */
  #unhideBand(layout: GridLayout, { x, y }: Point): { axis: Axis; lines: number[] } | null {
    const reach = HIDDEN_MARKER * 2 + 6;
    const axis: Axis | null =
      x < reach && y >= HEADER_HEIGHT ? 'rows' : y < reach && x >= HEADER_WIDTH ? 'columns' : null;
    if (!axis) return null;
    const model = this.#model;
    const along = axis === 'rows' ? y : x;
    const index = axis === 'rows' ? layout.rowAt(y) : layout.columnAt(x);
    const edge = (i: number) => (axis === 'rows' ? layout.rowY(i) : layout.colX(i));
    const lines: number[] = [];
    if (edge(index + 1) - along <= HIDDEN_MARKER + 4) {
      for (let i = index + 1; model.isHidden(axis, i); i++) lines.push(i);
    }
    if (lines.length === 0 && along - edge(index) <= HIDDEN_MARKER + 4) {
      for (let i = index - 1; i >= 0 && model.isHidden(axis, i); i--) lines.push(i);
    }
    return lines.length > 0 ? { axis, lines } : null;
  }

  #unhideAt(layout: GridLayout, point: Point): boolean {
    const band = this.#unhideBand(layout, point);
    if (band) this.#apply(hideLinesEdit(this.#model, band.axis, band.lines, false));
    return band !== null;
  }

  #dragSelectTo(point: Point) {
    const drag = this.#drag;
    if (drag?.kind !== 'select' && drag?.kind !== 'handle') return;
    const layout = this.#layout();
    const cell = this.#cellAtClamped(point);
    const selection = this.#selection;
    if (drag.kind === 'handle') {
      const range = this.#withMerges(rangeOf(drag.fixed, cell));
      this.#setSelection({ ...withCurrentRange(selection, range), anchor: drag.fixed });
      return;
    }
    const range =
      drag.mode === 'columns'
        ? this.#lineRange(
            'columns',
            selection.anchor.col,
            layout.columnAt(Math.max(point.x, HEADER_WIDTH)),
          )
        : drag.mode === 'rows'
          ? this.#lineRange(
              'rows',
              selection.anchor.row,
              layout.rowAt(Math.max(point.y, HEADER_HEIGHT)),
            )
          : this.#withMerges(rangeOf(selection.anchor, cell));
    if (!rangesEqual(range, currentRange(selection))) {
      this.#setSelection(withCurrentRange(selection, range));
    }
  }

  /** How far the pointer is past the scrolling area while dragging, or `null` if inside. */
  #autoScrollDelta(point: Point): Point | null {
    const drag = this.#drag;
    if (!drag || drag.kind === 'resize' || drag.kind === 'freeze') return null;
    const mode = drag.kind === 'select' ? drag.mode : drag.kind === 'lines' ? drag.axis : 'cells';
    const layout = this.#layout();
    let x = 0;
    let y = 0;
    if (mode !== 'rows') {
      if (point.x >= layout.width) x = point.x - layout.width + 1;
      else if (point.x < layout.bodyLeft && layout.scrollLeft > 0) x = point.x - layout.bodyLeft;
    }
    if (mode !== 'columns') {
      if (point.y >= layout.height) y = point.y - layout.height + 1;
      else if (point.y < layout.bodyTop && layout.scrollTop > 0) y = point.y - layout.bodyTop;
    }
    return x || y ? { x, y } : null;
  }

  /** While the pointer is past an edge, scroll faster the further past it is. */
  #autoScroll = () => {
    this.#autoScrollFrame = 0;
    const delta = this.#autoScrollDelta(this.#pointer);
    if (!delta) return;
    const speed = (distance: number) =>
      distance === 0
        ? 0
        : Math.sign(distance) * Math.min(100, Math.max(2, Math.abs(distance) * 0.4));
    const layout = this.#layout();
    this.#scrollContentTo(layout.scrollLeft + speed(delta.x), layout.scrollTop + speed(delta.y));
    const drag = this.#drag;
    if (drag?.kind === 'fill') {
      drag.target = this.#fillTarget(drag.source, this.#cellAtClamped(this.#pointer));
      this.#scheduleRender();
    } else if (drag?.kind === 'reference') {
      this.#pointAt(this.#cellAtClamped(this.#pointer));
    } else if (drag?.kind === 'lines' || drag?.kind === 'move' || drag?.kind === 'freeze') {
      this.#dragGrabbedTo(this.#pointer);
    } else {
      this.#dragSelectTo(this.#pointer);
    }
    this.#autoScrollFrame = requestAnimationFrame(this.#autoScroll);
  };

  // ---------------------------------------------------------------------------------------------
  // Context menus (row headers, column headers, cells)

  #onContextMenu = (event: MouseEvent) => {
    const point = this.#localPoint(event);
    // Outside a Mac, Ctrl+click adds to the selection (pointerdown), it isn't a right-click.
    if (!this.#inClientArea(point) || (!IS_MAC && event.ctrlKey && event.button === 0)) return;
    const layout = this.#layout();
    const hit = layout.hitTest(point.x, point.y);
    if (hit.area === 'corner' || hit.area === 'outside') return;
    event.preventDefault();
    this.#commitEdit();
    if (hit.area === 'cell') {
      // Right-clicking outside the selection selects the cell first.
      const cell = { row: hit.row, col: hit.col };
      if (!this.#selection.ranges.some((range) => containsCell(range, cell))) {
        this.#selectCell(cell, false);
      }
      this.#openCellMenu(point.x, point.y);
      return;
    }
    const axis: Axis = hit.area === 'row-header' ? 'rows' : 'columns';
    const index = axis === 'rows' ? hit.row : hit.col;
    // Right-clicking a row/column outside the selected ones selects it first.
    const inSelected = this.#selection.ranges.some((range) => {
      const [start, end] = axis === 'rows' ? [range.top, range.bottom] : [range.left, range.right];
      return this.#isWholeLines(range, axis) && index >= start && index <= end;
    });
    if (!inSelected) this.#selectLineByPointer(axis, index, false, false, layout);
    this.#openLineMenu(axis, point.x, point.y);
  };

  /** Insert, delete, hide and unhide for the selected rows or columns (as Sheets' header menus). */
  #openLineMenu(axis: Axis, x: number, y: number) {
    this.#linkPreview.hide();
    if (!this.#canEdit) return;
    const model = this.#model;
    const range = currentRange(this.#selection);
    const rows = axis === 'rows';
    const [start, end] = rows ? [range.top, range.bottom] : [range.left, range.right];
    const label = (i: number) => (rows ? String(i + 1) : columnLabel(i));
    const count = end - start + 1;
    const noun = rows ? (count === 1 ? 'row' : 'rows') : count === 1 ? 'column' : 'columns';
    const span = count === 1 ? label(start) : `${label(start)} – ${label(end)}`;
    const items: MenuItem[] = [
      {
        label: `Insert ${count} ${noun} ${rows ? 'above' : 'left'}`,
        action: () => this.insertLines(axis, false),
      },
      {
        label: `Insert ${count} ${noun} ${rows ? 'below' : 'right'}`,
        action: () => this.insertLines(axis, true),
      },
      { label: `Delete ${noun} ${span}`, action: () => this.deleteLines(axis) },
      { label: `Hide ${noun} ${span}`, action: () => this.hideLines(axis) },
      ...(rows
        ? []
        : [
            { label: 'Sort sheet A → Z', action: () => this.sortSheet(start, true) },
            { label: 'Sort sheet Z → A', action: () => this.sortSheet(start, false) },
          ]),
      {
        label: `Freeze up to ${rows ? 'row' : 'column'} ${label(end)}`,
        action: () => this.#freezeTo(axis, end + 1),
      },
    ];
    if ((rows ? model.frozenRows : model.frozenColumns) > 0) {
      items.push({
        label: `Unfreeze ${rows ? 'rows' : 'columns'}`,
        action: () => this.#freezeTo(axis, 0),
      });
    }
    const lines = this.#selectedLines(axis);
    const nearHidden =
      lines.some((i) => model.isHidden(axis, i)) ||
      model.isHidden(axis, lines[0] - 1) ||
      model.isHidden(axis, lines[lines.length - 1] + 1);
    if (nearHidden) {
      items.push({
        label: `Unhide ${rows ? 'rows' : 'columns'}`,
        action: () => this.unhideLines(axis),
      });
    }
    this.#menu.open(x * this.#zoom, y * this.#zoom, rows ? 'Row actions' : 'Column actions', items);
  }

  /** Inserting and deleting rows/columns around the selected cells. */
  #openCellMenu(x: number, y: number) {
    this.#linkPreview.hide();
    // Without edit access, all there is to do is comment (for a commenter).
    if (!this.#canEdit) {
      if (!this.#model.workbook.canComment) return;
      this.#menu.open(x * this.#zoom, y * this.#zoom, 'Cell actions', [
        { label: 'Comment', action: () => this.insertComment() },
      ]);
      return;
    }
    const range = currentRange(this.#selection);
    const rowCount = range.bottom - range.top + 1;
    const colCount = range.right - range.left + 1;
    const rows = rowCount === 1 ? '1 row' : `${rowCount} rows`;
    const cols = colCount === 1 ? '1 column' : `${colCount} columns`;
    const { active } = this.#selection;
    const sorts =
      rowCount > 1
        ? [
            {
              label: `Sort range by column ${columnLabel(active.col)}, A → Z`,
              action: () => this.sortRange(true),
            },
            {
              label: `Sort range by column ${columnLabel(active.col)}, Z → A`,
              action: () => this.sortRange(false),
            },
          ]
        : [];
    const pastes = [
      { label: 'Paste values only', action: () => void this.#pasteValuesFromMenu() },
      ...(this.#clip ? [{ label: 'Paste format only', action: () => this.#pasteFormats() }] : []),
    ];
    // Insert or edit the link (the one right-clicked, in a cell linked in parts), and remove the
    // selected cells' links.
    const found = this.#linkAt(active, { x, y }) ?? this.#linkAt(active);
    const formula = this.#model.getInput(active.row, active.col) instanceof Formula;
    const links = [
      ...(found && !found.formula
        ? [{ label: 'Edit link', action: () => this.#editLink(found) }]
        : formula
          ? []
          : [{ label: 'Insert link', action: () => this.insertLink() }]),
      ...(this.#selectionHasLinks()
        ? [{ label: 'Remove link', action: () => this.#removeLinks() }]
        : []),
    ];
    const hasNote = this.#model.noteAt(active.row, active.col) !== undefined;
    const notes = [
      { label: 'Comment', action: () => this.insertComment() },
      { label: hasNote ? 'Edit note' : 'Insert note', action: () => this.editNote() },
      ...(hasNote ? [{ label: 'Delete note', action: () => this.deleteNote() }] : []),
    ];
    this.#menu.open(x * this.#zoom, y * this.#zoom, 'Cell actions', [
      ...pastes,
      ...links,
      ...notes,
      ...sorts,
      { label: `Insert ${rows} above`, action: () => this.insertLines('rows', false) },
      { label: `Insert ${rows} below`, action: () => this.insertLines('rows', true) },
      { label: `Insert ${cols} left`, action: () => this.insertLines('columns', false) },
      { label: `Insert ${cols} right`, action: () => this.insertLines('columns', true) },
      {
        label: rowCount === 1 ? 'Delete row' : 'Delete rows',
        action: () => this.deleteLines('rows'),
      },
      {
        label: colCount === 1 ? 'Delete column' : 'Delete columns',
        action: () => this.deleteLines('columns'),
      },
    ]);
  }

  // ---------------------------------------------------------------------------------------------
  // Keyboard

  #onKeyDown = (event: KeyboardEvent) => {
    if (event.isComposing || event.keyCode === 229) return;
    if (this.#editor.mode === 'idle') this.#onIdleKey(event);
    else this.#onEditingKey(event);
  };

  #onEditingKey(event: KeyboardEvent) {
    const { key, shiftKey } = event;
    const plain = !event.altKey && !event.ctrlKey && !event.metaKey;
    if (this.#dropdownSuggestions.isOpen && plain) {
      // The dropdown's options take ↑/↓, ←/→ move the caret, Escape hides them, and Enter or Tab
      // puts the highlighted one in the cell (or, with none highlighted, what's typed).
      if (key === 'ArrowDown' || key === 'ArrowUp') {
        event.preventDefault();
        this.#dropdownSuggestions.move(key === 'ArrowDown' ? 1 : -1);
        return;
      }
      if (key === 'ArrowLeft' || key === 'ArrowRight') return;
      if (key === 'Escape') {
        event.preventDefault();
        this.#suggestionsDismissed = true;
        this.#dropdownSuggestions.hide();
        return;
      }
      const picked = this.#dropdownSuggestions.selected;
      if ((key === 'Enter' || key === 'Tab') && picked !== null) this.#editor.setText(picked);
    }
    if (this.#smartMenu.isOpen && plain) {
      // The smart chips menu takes the arrows, Enter/Tab (insert) and Escape (hide).
      if (key === 'ArrowDown' || key === 'ArrowUp') {
        event.preventDefault();
        this.#smartMenu.move(key === 'ArrowDown' ? 1 : -1);
        return;
      }
      if ((key === 'Enter' || key === 'Tab') && !shiftKey) {
        event.preventDefault();
        this.#smartMenu.pick();
        return;
      }
      if (key === 'Escape') {
        event.preventDefault();
        this.#suggestionsDismissed = true;
        this.#smartMenu.hide();
        return;
      }
    }
    if (this.#suggestions.isOpen && plain) {
      // The function suggestions take the arrows, Enter/Tab (pick) and Escape (hide).
      if (key === 'ArrowDown' || key === 'ArrowUp') {
        event.preventDefault();
        this.#suggestions.move(key === 'ArrowDown' ? 1 : -1);
        return;
      }
      if ((key === 'Enter' || key === 'Tab') && !shiftKey) {
        event.preventDefault();
        this.#acceptSuggestion(this.#suggestions.selected);
        return;
      }
      if (key === 'Escape') {
        event.preventDefault();
        this.#suggestionsDismissed = true;
        this.#suggestions.hide();
        return;
      }
    }
    // Link the selected text (Ctrl+K), as in Sheets.
    if (
      (IS_MAC ? event.metaKey : event.ctrlKey) &&
      !event.altKey &&
      !shiftKey &&
      event.code === 'KeyK'
    ) {
      event.preventDefault();
      this.insertLink();
      return;
    }
    if (key === 'Escape') {
      event.preventDefault();
      this.#cancelEdit();
    } else if (key === 'Enter' && !event.altKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      if (this.#commitEdit(true)) this.#advance(shiftKey ? 'up' : 'down');
    } else if (key === 'Tab') {
      event.preventDefault();
      if (this.#commitEdit(true)) this.#advance(shiftKey ? 'left' : 'right');
    } else if (this.#editor.mode === 'enter' && ARROWS[key]) {
      // After typing into a cell, arrow keys point at cells for a formula, or commit and move (in
      // caret mode they move the caret).
      event.preventDefault();
      if (plain && this.#pointByKey(ARROWS[key], shiftKey)) return;
      if (!this.#commitEdit(true)) return;
      this.#onIdleKey(event);
    }
  }

  #onIdleKey(event: KeyboardEvent) {
    const { key, code, shiftKey, altKey } = event;
    const shortcut = IS_MAC ? event.metaKey : event.ctrlKey;
    // On a Mac both Ctrl and Cmd jump with the arrow keys (as in Sheets).
    const jump = event.ctrlKey || (IS_MAC && event.metaKey);

    if (event.ctrlKey && shiftKey && !altKey && FORMAT_SHORTCUTS[code]) {
      event.preventDefault();
      const format = FORMAT_SHORTCUTS[code];
      this.#apply(formatEdit(this.#model, this.#selection.ranges, () => format));
      return;
    }
    // Text styles and alignment, as in Sheets.
    const strikethrough = IS_MAC
      ? event.metaKey && shiftKey && code === 'KeyX'
      : altKey && shiftKey && code === 'Digit5';
    if (strikethrough) {
      event.preventDefault();
      this.#toggleStyle('strikethrough');
      return;
    }
    if (shortcut && !altKey) {
      const style = { KeyB: 'bold', KeyI: 'italic', KeyU: 'underline' } as const;
      const align = { KeyL: 'left', KeyE: 'center', KeyR: 'right' } as const;
      if (!shiftKey && code in style) {
        event.preventDefault();
        this.#toggleStyle(style[code as keyof typeof style]);
        return;
      }
      if (shiftKey && code in align) {
        event.preventDefault();
        this.setStyle({ align: align[code as keyof typeof align] });
        return;
      }
      if (code === 'Backslash') {
        event.preventDefault();
        this.clearFormatting();
        return;
      }
    }
    // Hide/unhide rows (9) and columns (0) with Alt / Shift, as in Sheets.
    if (shortcut && (code === 'Digit9' || code === 'Digit0') && (altKey || shiftKey)) {
      event.preventDefault();
      const axis: Axis = code === 'Digit9' ? 'rows' : 'columns';
      if (altKey) this.hideLines(axis);
      else this.unhideLines(axis);
      return;
    }
    // Insert (=) or delete (-) the selected rows, or columns if whole columns are selected.
    if (shortcut && altKey && (code === 'Equal' || code === 'Minus')) {
      event.preventDefault();
      const range = currentRange(this.#selection);
      const axis: Axis = this.#isWholeLines(range, 'columns') ? 'columns' : 'rows';
      if (code === 'Equal') this.insertLines(axis, false);
      else this.deleteLines(axis);
      return;
    }
    // Paste special: values only (Ctrl+Shift+V: the browser's plain-text paste follows) and
    // formats only (Ctrl+Alt+V).
    if (shortcut && code === 'KeyV' && (shiftKey || altKey)) {
      if (altKey) {
        event.preventDefault();
        this.#pasteFormats();
      } else this.#pasteValuesOnly = true;
      return;
    }
    // Insert a comment (Ctrl+Alt+M) or a link (Ctrl+K), as in Sheets.
    if (shortcut && altKey && code === 'KeyM') {
      event.preventDefault();
      this.insertComment();
      return;
    }
    if (shortcut && !altKey && !shiftKey && code === 'KeyK') {
      event.preventDefault();
      this.insertLink();
      return;
    }
    // Toggle the filter (Ctrl+Shift+L), and open a filter button's menu (Alt+Down).
    if (shortcut && shiftKey && code === 'KeyL') {
      event.preventDefault();
      this.toggleFilter();
      return;
    }
    if (altKey && key === 'ArrowDown' && this.#filterHeaderAt(this.#selection.active)) {
      event.preventDefault();
      this.#openFilterMenu(this.#selection.active.col);
      return;
    }
    const { active } = this.#selection;
    const activeRule = validationAt(this.#model, active.row, active.col)?.rule;
    if (
      altKey &&
      key === 'ArrowDown' &&
      (activeRule?.kind === 'list' || activeRule?.kind === 'range')
    ) {
      event.preventDefault();
      this.#openDropdown();
      return;
    }
    if (
      key === ' ' &&
      !shiftKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      activeRule?.kind === 'checkbox'
    ) {
      event.preventDefault();
      this.#toggleCheckboxes();
      return;
    }
    if (shortcut && !altKey && !shiftKey && code === 'KeyP') {
      event.preventDefault();
      this.#controller?.print();
      return;
    }
    // Find (Ctrl+F) and find and replace (Ctrl+H; Cmd+Shift+H on a Mac), as in Sheets.
    if (shortcut && !altKey && (code === 'KeyF' || code === 'KeyH')) {
      event.preventDefault();
      // Replacing is for those who can edit.
      const find = (code === 'KeyF' && !shiftKey) || !this.#canEdit;
      this.#controller?.openFinder(find ? 'find' : 'replace');
      return;
    }
    if (shortcut && !altKey) {
      switch (key.toLowerCase()) {
        case 'z':
          event.preventDefault();
          if (shiftKey) this.redo();
          else this.undo();
          return;
        case 'y':
          if (!IS_MAC) {
            event.preventDefault();
            this.redo();
          }
          return;
        case 'a':
          event.preventDefault();
          this.#selectAll();
          return;
      }
    }

    const direction = ARROWS[key];
    if (direction) {
      event.preventDefault();
      this.#navigate(direction, shiftKey, jump);
      return;
    }

    switch (key) {
      case 'Tab':
        event.preventDefault();
        this.#advance(shiftKey ? 'left' : 'right');
        break;
      case 'Enter':
        // Alt+Enter opens the cell's (first) link, as in Sheets.
        if (altKey && this.#linkAt(this.#selection.active)) {
          event.preventDefault();
          this.#openLink(this.#linkAt(this.#selection.active)?.run.link ?? '');
          break;
        }
        event.preventDefault();
        if (!rangesEqual(currentRange(this.#selection), this.#activeRange())) {
          this.#advance(shiftKey ? 'up' : 'down');
        } else if (shiftKey) this.#navigate('up', false, false);
        else this.#beginEdit('edit');
        break;
      case 'F2':
        event.preventDefault();
        if (shiftKey) this.editNote();
        else this.#beginEdit('edit');
        break;
      case 'Delete':
      case 'Backspace':
        event.preventDefault();
        this.#apply(clearEdit(this.#model, this.#selection.ranges, currentRange(this.#selection)));
        break;
      case 'Escape':
        if (this.#paint) {
          this.#endPaint();
          break;
        }
        if (this.#linkPreview.key) {
          this.#linkPreview.hide();
          break;
        }
        // Abandons a drag in progress (nothing is filled or resized when it's released).
        if (this.#drag) {
          this.#drag = null;
          cancelAnimationFrame(this.#autoScrollFrame);
          this.#autoScrollFrame = 0;
          this.#overlays.hideResizeLine();
          this.#scheduleRender();
          break;
        }
        // Hides the copy border; what was copied can still be pasted (as in Sheets).
        if (this.#clip?.visible) {
          this.#clip.visible = false;
          this.#scheduleRender();
        }
        break;
      case 'Home':
      case 'End':
        event.preventDefault();
        this.#goToEdge(key === 'Home' ? 'start' : 'end', jump);
        break;
      case 'PageUp':
      case 'PageDown':
        event.preventDefault();
        this.#page(key === 'PageDown' ? 1 : -1, altKey, shiftKey);
        break;
      case ' ':
        if (shiftKey && !event.ctrlKey && !event.metaKey) {
          event.preventDefault();
          this.#selectWholeLines('rows');
        } else if (event.ctrlKey && !shiftKey) {
          event.preventDefault();
          this.#selectWholeLines('columns');
        }
        break;
      case 'ContextMenu':
      case 'F10':
        // The Menu key or Shift+F10 opens the menu for the selected rows, columns or cells.
        if (key === 'F10' && !shiftKey) break;
        event.preventDefault();
        if (this.#selection.ranges.every((range) => this.#isWholeLines(range, 'rows'))) {
          this.#openLineMenu('rows', 4, HEADER_HEIGHT + 4);
        } else if (this.#selection.ranges.every((range) => this.#isWholeLines(range, 'columns'))) {
          this.#openLineMenu('columns', HEADER_WIDTH + 4, 4);
        } else {
          this.#openCellMenu(HEADER_WIDTH + 4, HEADER_HEIGHT + 4);
        }
        break;
    }
  }

  /**
   * Arrow keys: move the active cell (over merged cells, skipping hidden rows), or with Shift
   * extend the current range; with Ctrl/Cmd, jump to the edge of the data.
   */
  #navigate(direction: Direction, extend: boolean, jump: boolean) {
    const [dRow, dCol] = DELTAS[direction];
    const ctx = this.#navContext();
    const selection = this.#selection;
    if (extend) {
      const corner = movingCorner(currentRange(selection), selection.anchor);
      const to = jump ? dataEdge(corner, dRow, dCol, ctx) : stepCell(corner, dRow, dCol, ctx);
      this.#setSelection(
        withCurrentRange(selection, this.#withMerges(rangeOf(selection.anchor, to))),
        { scrollTo: to },
      );
      return;
    }
    const to = jump
      ? dataEdge(selection.active, dRow, dCol, ctx)
      : moveCell(selection.active, dRow, dCol, ctx);
    this.#selectCell(to);
  }

  /** Tab/Enter: cycle within a multi-cell range, otherwise move (Enter returns to the Tab start column). */
  #advance(direction: Direction) {
    const selection = this.#selection;
    const range = currentRange(selection);
    if (!rangesEqual(range, this.#activeRange())) {
      let active = selection.active;
      const cells = (range.bottom - range.top + 1) * (range.right - range.left + 1);
      for (let i = 0; i < cells; i++) {
        active = cycleWithin(range, active, direction);
        const merge = this.#model.mergeAt(active.row, active.col);
        const isAnchor = !merge || (merge.top === active.row && merge.left === active.col);
        if (!this.#model.isRowHidden(active.row) && isAnchor) break;
      }
      this.#setSelection({ ...selection, active }, { scrollTo: active, keepTabOrigin: true });
      return;
    }
    const horizontal = direction === 'left' || direction === 'right';
    const origin = horizontal ? (this.#tabOrigin ?? selection.active.col) : null;
    const from =
      direction === 'down' && this.#tabOrigin !== null
        ? { row: selection.active.row, col: this.#tabOrigin }
        : selection.active;
    const [dRow, dCol] = DELTAS[direction];
    this.#selectCell(moveCell(from, dRow, dCol, this.#navContext()));
    this.#tabOrigin = origin;
  }

  /** Home/End: first unfrozen / last column of the row; with Ctrl/Cmd, first unfrozen / last cell. */
  #goToEdge(edge: 'start' | 'end', jump: boolean) {
    const model = this.#model;
    const { active } = this.#selection;
    const target = clampCell(
      edge === 'start'
        ? { row: jump ? model.frozenRows : active.row, col: model.frozenColumns }
        : { row: jump ? model.rowCount - 1 : active.row, col: model.columnCount - 1 },
      this.#navContext(),
    );
    this.#selectCell(target);
  }

  /** PageUp/PageDown (Alt: horizontally): scroll a viewport and move the active cell with it. */
  #page(direction: 1 | -1, horizontal: boolean, extend: boolean) {
    const layout = this.#layout();
    const [start, end] = horizontal ? layout.visibleColumns() : layout.visibleRows();
    // The last partly visible row/column becomes the first one (as in Sheets).
    const delta = direction * Math.max(1, end - start - 1);
    const sizes = horizontal ? layout.columns : layout.rows;
    const frozen = horizontal ? layout.frozenColumns : layout.frozenRows;
    const frozenSize = horizontal ? layout.frozenWidth : layout.frozenHeight;
    const newStart = Math.min(Math.max(start + delta, frozen), sizes.count - 1);
    const offset = sizes.offset(newStart) - frozenSize;
    if (horizontal) this.#scrollContentTo(offset, layout.scrollTop);
    else this.#scrollContentTo(layout.scrollLeft, offset);

    const selection = this.#selection;
    const ctx = this.#navContext();
    const from = extend
      ? movingCorner(currentRange(selection), selection.anchor)
      : selection.active;
    const to = clampCell(
      horizontal
        ? { row: from.row, col: from.col + delta }
        : { row: from.row + delta, col: from.col },
      ctx,
    );
    if (extend) {
      this.#setSelection(
        withCurrentRange(selection, this.#withMerges(rangeOf(selection.anchor, to))),
        { scrollTo: to },
      );
    } else this.#selectCell(to);
  }

  /** Cmd/Ctrl+A: the data around the active cell, then the whole sheet, then back to the start. */
  #selectAll() {
    const selection = this.#selection;
    const cycle = this.#selectAllCycle;
    if (cycle?.stage === 2) {
      this.#setSelection(cycle.original);
      return;
    }
    const all = this.#lineRange('rows', 0, this.#model.rowCount - 1);
    const select = (range: CellRange) =>
      this.#setSelection(
        { ranges: [range], active: selection.active, anchor: { row: range.top, col: range.left } },
        { keepSelectAll: true },
      );
    if (cycle?.stage === 1) {
      select(all);
      this.#selectAllCycle = { original: cycle.original, stage: 2 };
      return;
    }
    const region = dataRegion(selection.active, this.#navContext());
    const useRegion =
      !isSingleCell(region) &&
      !(selection.ranges.length === 1 && rangesEqual(currentRange(selection), region));
    select(useRegion ? region : all);
    this.#selectAllCycle = { original: selection, stage: useRegion ? 1 : 2 };
  }

  /** Shift+Space / Ctrl+Space: whole rows / columns of the current range. */
  #selectWholeLines(axis: Axis) {
    const selection = this.#selection;
    const range = currentRange(selection);
    const whole =
      axis === 'rows'
        ? this.#lineRange('rows', range.top, range.bottom)
        : this.#lineRange('columns', range.left, range.right);
    this.#setSelection({
      ranges: [whole],
      active: selection.active,
      anchor: { row: whole.top, col: whole.left },
    });
  }

  // ---------------------------------------------------------------------------------------------
  // Editing

  /** Starts editing as soon as text is typed (including IME composition) into the idle editor. */
  #onBeforeInput = (event: InputEvent) => {
    if (this.#editor.mode !== 'idle') return;
    // Typing changes nothing without edit access.
    if (!this.#canEdit) {
      event.preventDefault();
      return;
    }
    if (
      !event.inputType.startsWith('insert') ||
      event.inputType === 'insertParagraph' ||
      event.inputType === 'insertLineBreak'
    ) {
      event.preventDefault();
      return;
    }
    // A dropdown that takes several options opens its list instead, searching for what's typed
    // (as in Sheets).
    if (this.#multiSelectAt(this.#selection.active)) {
      event.preventDefault();
      this.#openDropdown(event.data ?? '');
      return;
    }
    // The editor is empty while idle, so the typed text replaces the cell.
    this.#beginEdit('enter');
  };

  /** Starts editing the active cell; `barText` when it's being typed in the formula bar. */
  #beginEdit(mode: 'enter' | 'edit', barText?: string, text?: string) {
    if (!this.#canEdit) return;
    const cell = this.#selection.active;
    if (barText === undefined && text === undefined && this.#multiSelectAt(cell)) {
      this.#openDropdown();
      return;
    }
    this.#typed = mode === 'enter';
    this.#linkPreview.hide();
    this.#scrollIntoView(cell);
    const model = this.#model;
    const editor = this.#editor;
    if (barText === undefined) {
      editor.begin(
        mode,
        cell,
        text ??
          (mode === 'edit'
            ? editText(model.getInput(cell.row, cell.col), model.formatAt(cell.row, cell.col))
            : undefined),
      );
    } else {
      // Leave the page's selection (and focus) in the formula bar.
      editor.begin(mode, cell);
      editor.setText(barText);
    }
    editor.element.inputMode = '';
    const format = model.formatAt(cell.row, cell.col);
    editor.applyFormat(cellFont(format, this.#theme.fontFamily), format);
    // Editing the cell's text keeps its links (typing over it doesn't).
    const input = model.getInput(cell.row, cell.col);
    const textLinks = format?.textLinks;
    this.#editLinks =
      mode === 'edit' && typeof input === 'string'
        ? { text: input, runs: textLinks?.text === input ? [...textLinks.runs] : [], unlink: false }
        : { text: '', runs: [], unlink: false };
    this.#placeEditor(this.#layout());
    this.#updateFormulaAssist();
    this.#updateLabel();
    this.#controller?.refresh();
    this.#scheduleRender();
  }

  #onEditorInput = () => {
    if (!this.#editor.cell) return;
    if (!this.#replacing) {
      this.#pointed = null;
      this.#keyPoint = null;
      this.#suggestionsDismissed = false;
      this.#typed = true;
    }
    this.#placeEditor(this.#layout());
    this.#updateFormulaAssist();
    this.#controller?.refresh();
  };

  /**
   * Positions the editor over the cell being edited (the whole merged cell, if merged). As its
   * text grows it widens a whole column at a time, up to the grid's right edge, then wraps.
   */
  #placeEditor(layout: GridLayout) {
    const cell = this.#editor.cell;
    if (!cell) return;
    const range = this.#model.mergeAt(cell.row, cell.col) ?? rangeOf(cell);
    const scrolledX = range.left >= layout.frozenColumns;
    const scrolledY = range.top >= layout.frozenRows;
    const x = layout.paneX(range.left, scrolledX) - 1;
    const y = layout.paneY(range.top, scrolledY) - 1;
    this.#editor.place(
      x,
      y,
      layout.paneX(range.right + 1, scrolledX) - x,
      layout.paneY(range.bottom + 1, scrolledY) - y,
      layout.width - x,
      layout.height - y,
    );
    this.#editor.fit((width) => layout.colX(layout.columnAt(x + width - 1) + 1) - x);
    this.#suggestions.position();
    this.#dropdownSuggestions.position();
    this.#hint.position();
  }

  /**
   * Writes the editor's text to its cell. Input a data validation rule rejects isn't written: the
   * reason shows, and editing carries on (`keepOnReject`) or is cancelled. Returns whether it was
   * written (or there was nothing to write).
   */
  #commitEdit(keepOnReject = false): boolean {
    const { cell } = this.#editor;
    if (!cell) return true;
    const text = this.#editor.text;
    const model = this.#model;
    const validation = validationAt(model, cell.row, cell.col);
    if (validation?.reject) {
      const input = parseInput(text, model.formatAt(cell.row, cell.col)).value;
      if (!(input instanceof Formula) && !isValid(model, validation, cell.row, cell.col, input)) {
        this.#showToast(`There was a problem: ${invalidMessage(validation)}`);
        this.#mirror.announce(invalidMessage(validation));
        if (!keepOnReject) this.#cancelEdit();
        return false;
      }
    }
    const links = this.#syncEditLinks();
    const unlink = this.#editLinks?.unlink ?? false;
    this.#endEditor();
    this.#apply(inputEdit(model, cell, text, links, unlink));
    this.#updateLabel();
    this.#scheduleRender();
    return true;
  }

  #cancelEdit() {
    this.#endEditor();
    this.#updateLabel();
    this.#scheduleRender();
  }

  /**
   * Commit when focus moves to something else on the page (not when the window loses focus), except
   * the formula bar, where editing carries on.
   */
  #onFocusOut = (event: FocusEvent) => {
    const to = event.relatedTarget as Element | null;
    if (!to || to.closest('[data-formula-bar]')) return;
    // The link box for the text selected in the cell (Ctrl+K).
    if (this.#linkBox.contains(to)) return;
    // Clicking another sheet's tab where a reference can go keeps the formula going, to point at
    // cells there (as in Sheets).
    const editor = this.#editor;
    const caret = editor.caret ?? editor.text.length;
    if (
      to.closest('[role=tab][data-sheet-id]') &&
      editor.cell &&
      this.#controller &&
      referenceTarget(editor.text, caret)
    ) {
      this.#controller.startSession({
        sheet: this.#model,
        cell: editor.cell,
        text: editor.text,
        caret,
        pointed: this.#pointed,
      });
      this.#endEditor();
      return;
    }
    this.#commitEdit();
  };

  /** Back on its sheet, a formula typed while pointing at other sheets goes back into the cell. */
  #resumeSession(session: FormulaSession) {
    this.#controller?.endSession();
    this.#selectCell(session.cell);
    this.#beginEdit('enter', session.text);
    this.#editor.setCaret(session.caret);
    this.#pointed = session.pointed;
    this.focus();
  }

  #endEditor() {
    this.#editor.end();
    this.#editLinks = null;
    this.#formulaRefs = [];
    this.#pointed = null;
    this.#keyPoint = null;
    this.#hint.hide();
    this.#suggestionsDismissed = false;
    this.#suggestions.hide();
    this.#smartMenu.hide();
    this.#dropdownSuggestions.hide();
    this.#chipSection = null;
    this.#controller?.refresh();
  }

  // ---------------------------------------------------------------------------------------------
  // Formula editing: coloured references, pointing at cells, function suggestions

  /**
   * Colours the references in the formula being edited (text and grid), or the links in other text,
   * and updates suggestions.
   */
  #updateFormulaAssist() {
    const refs = formulaReferences(this.#editor.text);
    const colors = referenceColors(refs, REFERENCE_COLORS);
    this.#formulaRefs = refs.map((ref, i) => ({ ...ref, color: colors[i] }));
    this.#editor.highlight(this.#formulaRefs);
    this.#showEditLinks();
    this.#updateSuggestions();
    this.#scheduleRender();
  }

  /** The formula's references to this sheet, as boxes to outline. */
  #overlayReferences(): OverlayReference[] {
    const model = this.#model;
    const session = this.#controller?.session;
    const remote = session && session.sheet !== model ? session : null;
    if (!this.#editor.cell && !remote) return [];
    const sheet = model.name.toLowerCase();
    let refs = this.#formulaRefs;
    if (remote) {
      const found = formulaReferences(remote.text);
      const colors = referenceColors(found, REFERENCE_COLORS);
      refs = found.map((ref, i) => ({ ...ref, color: colors[i] }));
    }
    const pointed = remote ? remote.pointed : this.#pointed;
    // A reference without a sheet name is to the formula's own sheet.
    const here = (name: string | undefined) => (name ? name.toLowerCase() === sheet : !remote);
    return refs
      .filter((ref) => here(ref.sheet) && ref.range.top < model.rowCount)
      .map((ref) => ({
        range: {
          ...ref.range,
          bottom: Math.min(ref.range.bottom, model.rowCount - 1),
          right: Math.min(ref.range.right, model.columnCount - 1),
        },
        color: ref.color,
        pointing: pointed?.start === ref.start && pointed.end === ref.end,
      }));
  }

  #onSelectionChange = () => {
    if (this.#editor.mode !== 'idle' && document.activeElement === this.#editor.element) {
      this.#updateSuggestions();
    }
  };

  /** Updates the function/name suggestions and, when they're closed, the argument hint. */
  #updateSuggestions() {
    const editor = this.#editor;
    const caret = editor.caret;
    const editing = editor.mode !== 'idle' && caret !== null;
    if (editing && this.#suggestDropdown()) {
      this.#suggestions.hide();
      this.#smartMenu.hide();
      this.#hint.hide();
      return;
    }
    this.#dropdownSuggestions.hide();
    // @ at the start of a cell opens the smart chips menu, as in Sheets.
    if (editing && editor.text.startsWith('@') && !this.#suggestionsDismissed) {
      this.#suggestions.hide();
      this.#hint.hide();
      const items = this.#smartChipItems(editor.text.slice(1));
      if (items.length > 0) this.#smartMenu.show(items);
      else this.#smartMenu.hide();
      return;
    }
    this.#smartMenu.hide();
    const found =
      editing && !this.#suggestionsDismissed
        ? functionSuggestions(editor.text, caret, this.#rangeNames())
        : null;
    if (found) this.#suggestions.show(found.names);
    else this.#suggestions.hide();
    const call = editing && !found ? callAt(editor.text, caret) : null;
    const help = call && FUNCTION_HELP[call.name];
    if (call && help) this.#hint.show(call.name, help, call.argument);
    else this.#hint.hide();
  }

  /**
   * In a dropdown's cell, shows its options that match the text as it's typed (as Sheets suggests
   * them); returns whether any show.
   */
  #suggestDropdown(): boolean {
    const cell = this.#editor.cell;
    if (!cell || this.#suggestionsDismissed) return false;
    const model = this.#model;
    const validation = validationAt(model, cell.row, cell.col);
    const rule = validation?.rule;
    if (!validation || !isDropdown(rule) || this.#multiSelectAt(cell)) return false;
    const options = dropdownOptions(model, rule).map((value) => {
      const colors = chipColors(rule.colors?.[value]);
      return { value, fill: colors.fill, color: colors.text };
    });
    const text = this.#editor.text;
    const shown = matchingOptions(options, text, this.#typed);
    if (shown.length === 0) return false;
    this.#dropdownSuggestions.show({
      options: shown,
      query: this.#typed ? text : '',
      chips: (rule.style ?? 'chip') === 'chip',
      chosen: chosenValues(rule, model.getValue(cell.row, cell.col))[0] ?? null,
      // One that rejects other input starts on the option already in the cell, or the first.
      highlight: validation.reject
        ? Math.max(
            0,
            shown.findIndex((o) => o.value.toLowerCase() === text.trim().toLowerCase()),
          )
        : -1,
      pick: (value) => {
        this.#editor.setText(value);
        this.#commitEdit();
      },
      onEdit: this.#controller
        ? () => {
            this.#commitEdit();
            this.#controller?.editValidation(validation.id);
          }
        : null,
    });
    return true;
  }

  #rangeNames(): string[] {
    return this.#model.workbook.namedRanges.map((named) => named.name);
  }

  /** Replaces the name being typed with `name(` (or just `name`, before an existing bracket). */
  #acceptSuggestion(name: string | undefined) {
    const editor = this.#editor;
    const caret = editor.caret;
    const found =
      caret === null ? null : functionSuggestions(editor.text, caret, this.#rangeNames());
    if (!name || caret === null || !found) return;
    // A named range goes in as it is; a function gets its opening bracket.
    if (!FUNCTION_NAMES.includes(name)) {
      this.#replaceInEditor(found.start, caret, name);
      return;
    }
    const bracket = editor.text[caret] === '(';
    this.#replaceInEditor(found.start, caret, bracket ? name : `${name}(`);
    if (bracket) editor.setCaret(found.start + name.length + 1);
  }

  #replaceInEditor(start: number, end: number, text: string) {
    this.#replacing = true;
    try {
      this.#editor.replace(start, end, text);
    } finally {
      this.#replacing = false;
    }
  }

  /**
   * While a formula is typed, pressing on a cell puts its reference at the caret, or replaces the
   * reference there; dragging makes it a range and Shift extends it (as in Sheets). Returns
   * whether the press was used for that.
   */
  #startPointing(point: Point, event: PointerEvent): boolean {
    const editor = this.#editor;
    const session = this.#controller?.session;
    const remote = session && session.sheet !== this.#model ? session : null;
    const text = remote ? remote.text : editor.text;
    const caret = remote ? remote.caret : editor.caret;
    if ((!remote && editor.mode === 'idle') || caret === null) return false;
    const hit = this.#layout().hitTest(point.x, point.y);
    const lines: Axis | undefined =
      hit.area === 'column-header' ? 'columns' : hit.area === 'row-header' ? 'rows' : undefined;
    const target = hit.area === 'cell' || lines ? referenceTarget(text, caret) : null;
    if (!target) return false;
    // A header points at its whole column/row (`B:B`, `3:3`), as in Sheets.
    const cell = lines
      ? { row: Math.max(0, hit.row), col: Math.max(0, hit.col) }
      : this.#mergeCorner({ row: hit.row, col: hit.col });
    const anchor = event.shiftKey && target.anchor ? target.anchor : cell;
    this.#keyPoint = null;
    this.#drag = {
      kind: 'reference',
      start: target.start,
      end: target.end,
      anchor,
      lines,
      remote: remote !== null,
    };
    this.#pointAt(cell);
    this.#pointer = point;
    this.#elements.scroller.setPointerCapture(event.pointerId);
    return true;
  }

  /** Points the reference being dragged out at `cell`: that cell, or the range from its anchor. */
  #pointAt(cell: CellPosition) {
    const drag = this.#drag;
    if (drag?.kind !== 'reference' || (!drag.remote && this.#editor.mode === 'idle')) return;
    const reference =
      drag.lines === 'columns'
        ? lineReferenceText('columns', drag.anchor.col, cell.col)
        : drag.lines === 'rows'
          ? lineReferenceText('rows', drag.anchor.row, cell.row)
          : referenceText(rangeOf(drag.anchor, this.#mergeCorner(cell)));
    const session = drag.remote ? this.#controller?.session : null;
    if (session) {
      // On another sheet the reference names this sheet: `Sheet2!B3`.
      const text = `${quoteSheetName(this.#model.name)}!${reference}`;
      const formula = session.text.slice(0, drag.start) + text + session.text.slice(drag.end);
      drag.end = drag.start + text.length;
      this.#controller?.updateSession(formula, drag.end, { start: drag.start, end: drag.end });
      return;
    }
    const text = reference;
    if (this.#editor.text.slice(drag.start, drag.end) !== text) {
      this.#replaceInEditor(drag.start, drag.end, text);
      drag.end = drag.start + text.length;
    }
    this.#pointed = { start: drag.start, end: drag.end };
    this.#scheduleRender();
  }

  /**
   * Arrow keys while typing a formula, as in Sheets: where a reference can start, the first press
   * puts in the cell next to the one being edited, and later presses move it (with Shift, extend
   * it to a range). Returns whether the key was used.
   */
  #pointByKey(direction: Direction, extend: boolean): boolean {
    const editor = this.#editor;
    const caret = editor.caret;
    const editing = editor.cell;
    if (caret === null || !editing) return false;
    let span = this.#pointed;
    let anchor = editing;
    let cursor = editing;
    if (!span || span.end !== caret) {
      const target = referenceTarget(editor.text, caret);
      if (!target || target.start !== target.end) return false;
      span = { start: caret, end: caret };
      extend = false;
    } else if (this.#keyPoint) {
      ({ anchor, cursor } = this.#keyPoint);
    } else {
      // Carry on from a reference pointed at with the mouse.
      const from = span;
      const ref = formulaReferences(editor.text).find(
        (r) => r.start === from.start && r.end === from.end,
      );
      if (!ref) return false;
      anchor = ref.anchor;
      cursor = movingCorner(ref.range, ref.anchor);
    }
    const [dRow, dCol] = DELTAS[direction];
    const ctx = this.#navContext();
    cursor = extend ? stepCell(cursor, dRow, dCol, ctx) : moveCell(cursor, dRow, dCol, ctx);
    if (!extend) anchor = cursor;
    const text = referenceText(rangeOf(anchor, cursor));
    this.#replaceInEditor(span.start, span.end, text);
    this.#pointed = { start: span.start, end: span.start + text.length };
    this.#keyPoint = { anchor, cursor };
    this.#scrollIntoView(cursor);
    this.#scheduleRender();
    return true;
  }

  /** The top-left cell of the merged cell `cell` is in, or `cell` itself. */
  #mergeCorner(cell: CellPosition): CellPosition {
    const merge = this.#model.mergeAt(cell.row, cell.col);
    return merge ? { row: merge.top, col: merge.left } : cell;
  }

  // ---------------------------------------------------------------------------------------------
  // Edits

  /** Applies an edit (if any). Changing cell contents ends a pending cut, as in Sheets. */
  #apply(edit: Edit | null) {
    if (!edit) return;
    if (edit.cells?.length && this.#clip?.cut) this.#clip = null;
    this.#model.apply(edit);
  }

  undo() {
    this.#showStep(this.#model.workbook.undo());
  }

  redo() {
    this.#showStep(this.#model.workbook.redo());
  }

  /** Shows what an undo/redo changed: its range, on its sheet (switching sheets, as Sheets does). */
  #showStep(step: Step | null) {
    // Steps that change the sheets themselves (adding, removing, renaming, reordering) leave the
    // workbook to decide which sheet shows.
    if (!step || step.sheets || step.names || step.edits.length === 0) return;
    const { sheet, edit } = step.edits[0];
    if (sheet !== this.#model) {
      this.#controller?.showSheet(sheet, edit.range);
      return;
    }
    if (edit.range) this.#selectRange(edit.range);
    else this.#clampSelection();
  }

  /** Rows/columns a resize applies to: every whole selected one, if the dragged one is among them. */
  #linesToResize(axis: Axis, index: number): number[] {
    const whole = this.#selection.ranges.filter((range) => this.#isWholeLines(range, axis));
    const span = (range: CellRange) =>
      axis === 'columns' ? [range.left, range.right] : [range.top, range.bottom];
    const selected = whole.some((range) => {
      const [from, to] = span(range);
      return index >= from && index <= to;
    });
    if (!selected) return [index];
    const indexes = new Set<number>();
    for (const range of whole) {
      const [from, to] = span(range);
      for (let i = from; i <= to && indexes.size < MAX_RESIZE_LINES; i++) indexes.add(i);
    }
    return [...indexes];
  }

  #resizeLines(axis: Axis, index: number, sizeFor: (index: number) => number | undefined) {
    const model = this.#model;
    const changes = this.#linesToResize(axis, index)
      .map((i) => ({ axis, index: i, before: model.sizeOverride(axis, i), after: sizeFor(i) }))
      .filter((change) => change.before !== change.after);
    if (changes.length > 0) model.apply({ sizes: changes });
  }

  /** Double-click a boundary: fit columns to their widest text; reset rows to the default height. */
  #autofit(axis: Axis, index: number) {
    const model = this.#model;
    this.#resizeLines(axis, index, (i) => {
      if (axis === 'rows') return undefined;
      let widest = 0;
      const column = { top: 0, bottom: model.rowCount - 1, left: i, right: i };
      for (const [row, col] of model.cellsIn(column)) {
        const text = model.getDisplay(row, col)?.text;
        if (!text) continue;
        const font = cellFont(model.formatAt(row, col), this.#theme.fontFamily);
        for (const line of textLines(text, font, null)) {
          widest = Math.max(widest, textWidth(line, font));
        }
      }
      return widest === 0
        ? undefined
        : Math.min(MAX_SIZE, Math.max(MIN_SIZE, Math.ceil(widest + CELL_H_INSET)));
    });
  }

  // ---------------------------------------------------------------------------------------------
  // Clipboard

  #onCopy = (event: ClipboardEvent) => this.#copy(event, false);

  // Without edit access, cutting copies.
  #onCut = (event: ClipboardEvent) => this.#copy(event, this.#canEdit);

  /**
   * Puts the current range on the clipboard as shown (TSV and an HTML table), and remembers its
   * formulas and formats for pasting back here. A cut is completed by the next paste.
   */
  #copy(event: ClipboardEvent, cut: boolean) {
    if (this.#editor.mode !== 'idle' || !event.clipboardData) return;
    const range = currentRange(this.#selection);
    const cells = (range.bottom - range.top + 1) * (range.right - range.left + 1);
    if (cells > MAX_CLIPBOARD_CELLS) return;
    event.preventDefault();

    const model = this.#model;
    const texts: string[][] = [];
    const links: (LinkRun[] | undefined)[][] = [];
    const inputs: (CellInput | null)[][] = [];
    const formats: (CellFormat | undefined)[][] = [];
    const values: Value[][] = [];
    for (let row = range.top; row <= range.bottom; row++) {
      const rowTexts: string[] = [];
      const rowLinks: (LinkRun[] | undefined)[] = [];
      const rowInputs: (CellInput | null)[] = [];
      const rowFormats: (CellFormat | undefined)[] = [];
      const rowValues: Value[] = [];
      for (let col = range.left; col <= range.right; col++) {
        const display = model.getDisplay(row, col);
        rowTexts.push(display?.text ?? '');
        // Links go along to other apps, a place here as this page's address with it.
        rowLinks.push(
          display?.links?.map((run) => ({
            ...run,
            link: new URL(run.link, window.location.href).href,
          })),
        );
        rowInputs.push(model.getInput(row, col));
        rowFormats.push(model.formatAt(row, col));
        rowValues.push(model.getValue(row, col));
      }
      texts.push(rowTexts);
      links.push(rowLinks);
      inputs.push(rowInputs);
      formats.push(rowFormats);
      values.push(rowValues);
    }
    const text = toTsv(texts, IS_WINDOWS ? '\r\n' : '\n');
    event.clipboardData.setData('text/plain', text);
    event.clipboardData.setData('text/html', toHtml(texts, links));
    this.#clip = { range, inputs, formats, values, text, cut, visible: true };
    this.#scheduleRender();
  }

  #onPaste = (event: ClipboardEvent) => {
    if (this.#editor.mode !== 'idle' || !event.clipboardData) return;
    event.preventDefault();
    if (!this.#canEdit) return;
    const valuesOnly = this.#pasteValuesOnly;
    this.#pasteValuesOnly = false;
    const data = event.clipboardData;
    this.#paste(data.getData('text/plain'), () => data.getData('text/html'), valuesOnly);
  };

  /**
   * Pastes clipboard text at the selection: our own copy with its formulas (shifted, unless cut)
   * and formats, or parsed text. With `valuesOnly`, just values: no formulas, formats kept.
   */
  #paste(text: string, html: () => string, valuesOnly: boolean) {
    const clip = this.#clip;
    let source: PasteSource;
    if (clip && normalizeNewlines(text) === normalizeNewlines(clip.text)) {
      source = valuesOnly
        ? {
            rows: clip.values.length,
            cols: clip.values[0].length,
            input: (r, c) => valueInput(clip.values[r][c]),
            format: () => undefined,
            formatsDetected: true,
          }
        : {
            rows: clip.inputs.length,
            cols: clip.inputs[0].length,
            input: (r, c) => clip.inputs[r][c],
            format: (r, c) => clip.formats[r][c],
            origin: { row: clip.range.top, col: clip.range.left },
            cutRange: clip.cut ? clip.range : undefined,
          };
    } else {
      const markup = html();
      const rows = text ? parseTsv(text) : (parseHtmlTable(markup) ?? []);
      if (rows.length === 0) return;
      const parsed = rows.map((row) => row.map((cell) => parseInput(cell)));
      // Links copied with the text (from a web page, or another app's cells) stay links.
      const links = matchLinks(
        rows,
        markup ? htmlLinks(markup).map((found) => ({ ...found, link: localLink(found.link) })) : [],
      );
      source = {
        rows: parsed.length,
        cols: Math.max(...parsed.map((row) => row.length)),
        input: (r, c) => parsed[r][c]?.value ?? null,
        format: (r, c) => (valuesOnly ? undefined : parsed[r][c]?.format),
        formatsDetected: true,
        links: valuesOnly
          ? undefined
          : (r, c) => ({ text: rows[r][c] ?? '', runs: links[r][c] ?? [] }),
      };
    }

    const { edit, target } = pasteEdit(this.#model, currentRange(this.#selection), source);
    this.#model.ensureSize(target.bottom + 1, target.right + 1);
    this.#apply(edit);
    if (clip?.cut && source.cutRange) this.#clip = null;
    this.#selectRange(target);
  }

  /** Paste special, values only, from the cell menu (reads the clipboard, which may ask first). */
  async #pasteValuesFromMenu() {
    let text = this.#clip?.text ?? '';
    try {
      text = await navigator.clipboard.readText();
    } catch {
      // Not allowed: fall back to our own last copy.
    }
    this.#paste(text, () => '', true);
  }

  /** Paste special, formats only: our own last copy's formats (as Sheets uses its own clipboard). */
  #pasteFormats() {
    const clip = this.#clip;
    if (!clip) return;
    const { edit, target } = pasteEdit(this.#model, currentRange(this.#selection), {
      rows: clip.formats.length,
      cols: clip.formats[0].length,
      input: () => null,
      format: (r, c) => clip.formats[r][c],
      formatsOnly: true,
    });
    this.#model.ensureSize(target.bottom + 1, target.right + 1);
    this.#apply(edit);
    this.#selectRange(target);
  }
}

/** A copied value as pasted with "values only": errors as their text. */
function valueInput(value: Value): CellInput | null {
  return value instanceof FormulaError ? value.code : value;
}

/** Boundary of the row/column at `pointer`: its far edge, or its near edge if visible (the previous one). */
function boundaryAt(
  pointer: number,
  index: number,
  start: number,
  end: number,
  paneStart: number,
): number | null {
  if (Math.abs(end - pointer) <= RESIZE_HANDLE) return index;
  if (pointer - start < RESIZE_HANDLE && start > paneStart) return index - 1;
  return null;
}

/**
 * Content offset for a scroll position. Clamped because elastic overscroll can report positions
 * past the edges; mapped proportionally when the spacer is capped below the content size.
 */
function toContent(scroll: number, maxScroll: number, maxContent: number): number {
  const clamped = Math.min(Math.max(scroll, 0), Math.max(maxScroll, 0));
  if (maxScroll <= 0 || maxContent <= maxScroll) return clamped;
  return (clamped / maxScroll) * maxContent;
}

function toScroll(content: number, maxScroll: number, maxContent: number): number {
  if (maxScroll <= 0 || maxContent <= maxScroll) return content;
  return (content / maxContent) * maxScroll;
}

function normalizeNewlines(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}

function readTheme(element: HTMLElement): GridTheme {
  const style = getComputedStyle(element);
  const read = (name: string) => style.getPropertyValue(name).trim();
  return {
    background: read('--grid-bg'),
    outsideBackground: read('--grid-outside-bg'),
    gridLine: read('--grid-line'),
    text: read('--grid-text'),
    headerBackground: read('--grid-header-bg'),
    headerText: read('--grid-header-text'),
    headerLine: read('--grid-header-line'),
    headerSelectedBackground: read('--grid-header-selected-bg'),
    headerSelectedText: read('--grid-header-selected-text'),
    headerFullBackground: read('--grid-header-full-bg'),
    headerFullText: read('--grid-header-full-text'),
    freezeLine: read('--grid-freeze-line'),
    accent: read('--grid-selection'),
    fontFamily: read('--grid-font'),
  };
}

/** How long the pointer rests on (or leaves) a link before its card shows (or hides), as in Sheets. */
const LINK_DELAY_MS = 250;

/** Why a cell can't be linked (a formula's is its own to make, with =HYPERLINK), as Sheets says. */
const NO_LINK_MESSAGE =
  'Cannot create hyperlink. Cell may be non-editable or may contain a formula.';

/** A link in a cell (see GridView#linkAt). */
interface CellLink {
  /** The cell (the top-left of a merge). */
  cell: CellPosition;
  run: LinkRun;
  /** The cell is linked as a whole: by Insert > Link, =HYPERLINK, or as an address it's all of. */
  whole: boolean;
  /** =HYPERLINK makes the link. */
  formula: boolean;
}

/**
 * A link to a place in this spreadsheet as copied from it (this page's address and `#gid=…`) as the
 * place itself; other links as they are.
 */
function localLink(link: string): string {
  const here = new URL(window.location.href);
  const url = new URL(link, here);
  return url.origin === here.origin &&
    url.pathname === here.pathname &&
    url.hash.startsWith('#gid=')
    ? url.hash
    : link;
}

/** Which link a card is for. */
function linkKey({ cell, run }: CellLink): string {
  return `${cell.row}:${cell.col}:${run.start}`;
}
