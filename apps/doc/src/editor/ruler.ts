import styles from './Editor.module.css';
import type { Editor } from './editor.ts';
import { PAGE_WIDTH } from './layout.ts';
import { PX_PER_PT } from './measure.ts';
import { DEFAULT_MARGIN } from './styles.ts';

/** The page's width in points. */
const PAGE_POINTS = PAGE_WIDTH / PX_PER_PT;
/** Markers snap to the ruler's eighths of an inch. */
const SNAP = 9;
/** Margins leave at least an inch for text, and indents half an inch for each line. */
const MIN_TEXT_WIDTH = 72;
const MIN_LINE_WIDTH = 36;
/** The ruler's strip (it's the bar's height, less a gap above and below), in CSS pixels. */
const STRIP_TOP = 3;
const STRIP_HEIGHT = 18;

type Handle = 'marginLeft' | 'marginRight' | 'indentStart' | 'indentFirstLine' | 'indentEnd';

/** Where the margins and the first selected paragraph's indents are, in points. */
interface RulerValues {
  marginLeft: number;
  marginRight: number;
  indentStart: number;
  indentFirstLine: number;
  indentEnd: number;
}

const LABELS: Record<Handle, string> = {
  marginLeft: 'Left margin',
  marginRight: 'Right margin',
  indentStart: 'Left indent',
  indentFirstLine: 'First line indent',
  indentEnd: 'Right indent',
};

/** Where the editor's pages are: the page's left edge in the editor, and the zoom. */
export interface RulerGeometry {
  pageLeft: number;
  zoom: number;
}

const snap = (points: number) => Math.round(points / SNAP) * SNAP;
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

/**
 * The ruler over the pages, as Docs': inches from the left margin, the margins shaded at each end,
 * and markers for the selected paragraphs' indents (the first line's bar over the left indent's
 * triangle, and the right indent's). Dragging a margin's edge sets the document's margins; dragging
 * a marker sets the paragraphs' indents (the left indent takes the first line with it). While
 * dragging, a tip says where it is and a line runs down the page; the change is made on letting go,
 * as one change to undo.
 */
export class Ruler {
  readonly #element: HTMLDivElement;
  readonly #editor: Editor;
  readonly #focusEditor: () => void;
  /** As wide as the page, and moved with it. */
  readonly #page: HTMLDivElement;
  readonly #canvas: HTMLCanvasElement;
  readonly #handles = new Map<Handle, HTMLDivElement>();
  readonly #tip: HTMLDivElement;
  readonly #guide: HTMLDivElement;
  #geometry: RulerGeometry = { pageLeft: 0, zoom: 1 };
  #painted = '';
  #drag: { handle: Handle; pointerId: number; start: RulerValues; values: RulerValues } | null =
    null;

  constructor(element: HTMLDivElement, editor: Editor, focusEditor: () => void) {
    this.#element = element;
    this.#editor = editor;
    this.#focusEditor = focusEditor;
    this.#page = document.createElement('div');
    this.#page.className = styles.rulerPage;
    this.#canvas = document.createElement('canvas');
    this.#canvas.className = styles.rulerCanvas;
    this.#page.append(this.#canvas);
    // Margins' edges go under the markers, which win where they meet.
    for (const handle of [
      'marginLeft',
      'marginRight',
      'indentStart',
      'indentEnd',
      'indentFirstLine',
    ] as const) {
      const element = document.createElement('div');
      element.className = handle.startsWith('margin')
        ? styles.rulerMargin
        : handle === 'indentFirstLine'
          ? styles.rulerFirstLine
          : styles.rulerIndent;
      element.title = LABELS[handle];
      element.addEventListener('pointerdown', (event) => this.#onPointerDown(event, handle));
      this.#handles.set(handle, element);
      this.#page.append(element);
    }
    this.#tip = document.createElement('div');
    this.#tip.className = styles.rulerTip;
    this.#tip.hidden = true;
    this.#page.append(this.#tip);
    element.append(this.#page);
    this.#guide = document.createElement('div');
    this.#guide.className = styles.rulerGuide;
    this.#guide.hidden = true;
    element.after(this.#guide);
    this.#page.addEventListener('pointermove', (event) => this.#onPointerMove(event));
    this.#page.addEventListener('pointerup', (event) => this.#onPointerUp(event));
    this.#page.addEventListener('pointercancel', () => this.#endDrag());
  }

  destroy() {
    this.#page.remove();
    this.#guide.remove();
  }

  /** Draws the ruler over the page (the view calls this whenever it draws). */
  render(geometry: RulerGeometry) {
    this.#geometry = geometry;
    if (this.#element.hidden) return;
    const { pageLeft, zoom } = geometry;
    const width = PAGE_WIDTH * zoom;
    this.#page.style.transform = `translateX(${pageLeft}px)`;
    this.#page.style.width = `${width}px`;
    const values = this.#drag?.values ?? this.#values();
    this.#paint(values, zoom);
    for (const [handle, element] of this.#handles) {
      element.style.left = `${this.#x(handle, values) * PX_PER_PT * zoom}px`;
    }
  }

  /** The margins, and the indents of the paragraph the selection starts in. */
  #values(): RulerValues {
    const { margins, format } = this.#editor.getState();
    return {
      marginLeft: margins.marginLeft,
      marginRight: margins.marginRight,
      indentStart: format.indentStart,
      indentFirstLine: format.indentFirstLine,
      indentEnd: format.indentEnd,
    };
  }

  /** Where a handle is, in points from the page's left edge. */
  #x(handle: Handle, values: RulerValues): number {
    const right = PAGE_POINTS - values.marginRight;
    switch (handle) {
      case 'marginLeft':
        return values.marginLeft;
      case 'marginRight':
        return right;
      case 'indentStart':
        return values.marginLeft + values.indentStart;
      case 'indentFirstLine':
        return values.marginLeft + values.indentFirstLine;
      case 'indentEnd':
        return right - values.indentEnd;
    }
  }

  /** The strip: white between the margins, shaded in them, with eighths of an inch and numbers. */
  #paint(values: RulerValues, zoom: number) {
    const scale = devicePixelRatio;
    const key = `${zoom}|${scale}|${values.marginLeft}|${values.marginRight}`;
    if (key === this.#painted) return;
    this.#painted = key;
    const width = PAGE_WIDTH * zoom;
    const height = this.#element.clientHeight;
    const canvas = this.#canvas;
    canvas.width = Math.ceil(width * scale);
    canvas.height = Math.ceil(height * scale);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    const toX = (points: number) => points * PX_PER_PT * zoom;
    const left = toX(values.marginLeft);
    const right = toX(PAGE_POINTS - values.marginRight);
    ctx.fillStyle = '#e3e7ed';
    ctx.fillRect(0, STRIP_TOP, width, STRIP_HEIGHT);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(left, STRIP_TOP, right - left, STRIP_HEIGHT);

    // Inches count out from the left margin both ways, as in Docs.
    ctx.fillStyle = '#5e5e5e';
    ctx.font = '10px Roboto, Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const middle = STRIP_TOP + STRIP_HEIGHT / 2;
    const first = -Math.floor(values.marginLeft / SNAP);
    const last = Math.floor((PAGE_POINTS - values.marginLeft) / SNAP);
    for (let eighth = first; eighth <= last; eighth++) {
      const x = Math.round(toX(values.marginLeft + eighth * SNAP)) + 0.5;
      if (eighth % 8 === 0) {
        if (eighth !== 0) ctx.fillText(String(Math.abs(eighth / 8)), x, middle + 0.5);
        continue;
      }
      // Half inches are longer than quarters, and quarters than eighths.
      const length = eighth % 4 === 0 ? 6 : eighth % 2 === 0 ? 3 : 2;
      ctx.fillRect(x - 0.5, middle - length / 2, 1, length);
    }
  }

  // -----------------------------------------------------------------------------------------------
  // Dragging

  #onPointerDown(event: PointerEvent, handle: Handle) {
    if (event.button !== 0) return;
    // The keyboard stays with the document.
    event.preventDefault();
    event.stopPropagation();
    const start = this.#values();
    this.#drag = { handle, pointerId: event.pointerId, start, values: start };
    this.#page.setPointerCapture(event.pointerId);
    this.#element.dataset.dragging = 'true';
    this.#preview();
  }

  #onPointerMove(event: PointerEvent) {
    const drag = this.#drag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const rect = this.#page.getBoundingClientRect();
    const points = (event.clientX - rect.left) / this.#geometry.zoom / PX_PER_PT;
    drag.values = this.#moved(drag.handle, drag.start, points);
    this.#preview();
  }

  #onPointerUp(event: PointerEvent) {
    const drag = this.#drag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    this.#endDrag();
    this.#commit(drag.handle, drag.start, drag.values);
    this.#focusEditor();
  }

  #endDrag() {
    this.#drag = null;
    delete this.#element.dataset.dragging;
    this.#tip.hidden = true;
    this.#guide.hidden = true;
    this.render(this.#geometry);
  }

  /** The values with `handle` dragged to `points` from the page's left edge (snapped, kept in bounds). */
  #moved(handle: Handle, start: RulerValues, points: number): RulerValues {
    const values = { ...start };
    const textWidth = PAGE_POINTS - start.marginLeft - start.marginRight;
    const fromLeft = snap(points - start.marginLeft);
    switch (handle) {
      case 'marginLeft':
        values.marginLeft = clamp(
          snap(points),
          0,
          PAGE_POINTS - start.marginRight - MIN_TEXT_WIDTH,
        );
        break;
      case 'marginRight':
        values.marginRight = clamp(
          snap(PAGE_POINTS - points),
          0,
          PAGE_POINTS - start.marginLeft - MIN_TEXT_WIDTH,
        );
        break;
      case 'indentStart': {
        // The first line keeps where it is relative to the others.
        const room = textWidth - start.indentEnd - MIN_LINE_WIDTH;
        const offset = start.indentFirstLine - start.indentStart;
        values.indentStart = clamp(fromLeft, Math.max(0, -offset), room - Math.max(0, offset));
        values.indentFirstLine = values.indentStart + offset;
        break;
      }
      case 'indentFirstLine':
        values.indentFirstLine = clamp(fromLeft, 0, textWidth - start.indentEnd - MIN_LINE_WIDTH);
        break;
      case 'indentEnd': {
        const widest = Math.max(start.indentStart, start.indentFirstLine);
        values.indentEnd = clamp(
          snap(PAGE_POINTS - start.marginRight - points),
          0,
          textWidth - widest - MIN_LINE_WIDTH,
        );
        break;
      }
    }
    return values;
  }

  /** Shows the dragged marker where it would go, its value, and a line down the page. */
  #preview() {
    const drag = this.#drag;
    if (!drag) return;
    this.render(this.#geometry);
    const { pageLeft, zoom } = this.#geometry;
    const x = this.#x(drag.handle, drag.values) * PX_PER_PT * zoom;
    const value = drag.values[drag.handle];
    this.#tip.textContent = `${LABELS[drag.handle]}: ${(value / 72).toFixed(2)} in`;
    this.#tip.style.left = `${x}px`;
    this.#tip.hidden = false;
    this.#guide.style.left = `${pageLeft + x}px`;
    this.#guide.style.top = `${this.#element.offsetTop + this.#element.offsetHeight}px`;
    this.#guide.hidden = false;
  }

  /** Makes the change the drag shows (nothing if it's back where it was). */
  #commit(handle: Handle, start: RulerValues, values: RulerValues) {
    const editor = this.#editor;
    if (handle === 'marginLeft' || handle === 'marginRight') {
      const value = values[handle];
      if (value !== start[handle])
        editor.setMargins({ [handle]: value === DEFAULT_MARGIN ? null : value });
      return;
    }
    if (handle === 'indentStart') {
      if (values.indentStart === start.indentStart) return;
      editor.setIndents({
        indentStart: values.indentStart,
        indentFirstLine: values.indentFirstLine,
      });
    } else if (values[handle] !== start[handle]) {
      editor.setIndents({ [handle]: values[handle] });
    }
  }
}
