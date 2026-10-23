import { sliceFromHtml, sliceHtml, sliceText } from './clipboard.ts';
import styles from './Editor.module.css';
import type { Editor } from './editor.ts';
import { PAGE_HEIGHT, PAGE_WIDTH } from './layout.ts';
import type { DocumentLayout, Place } from './layout.ts';
import { clearMeasurements } from './measure.ts';
import { paintPage } from './render.ts';
import { Ruler } from './ruler.ts';

const IS_MAC = /Mac|iPhone|iPad/.test(navigator.userAgent);
/** Space around and between pages (screen pixels). */
const PAGE_GAP = 12;
const PADDING = 16;
/** Clicks this close in time and place count as a double or triple click. */
const MULTI_CLICK_MS = 500;
const MULTI_CLICK_DISTANCE = 4;
/** Others' name flags show while they move, and this long after. */
const NAME_FLAG_MS = 1_300;
/** The caret is kept this far inside the visible area when it moves. */
const SCROLL_MARGIN = 40;

export interface EditorElements {
  /** The scroll container. */
  scroller: HTMLDivElement;
  /** Sized to the pages; page canvases go in it. */
  content: HTMLDivElement;
  /** Over the pages: the caret and others' carets. */
  overlay: HTMLDivElement;
  /** Takes all keyboard, IME and clipboard input. */
  input: HTMLTextAreaElement;
  /** Over the scroll container: the ruler (hidden when View > Show ruler is off). */
  ruler: HTMLDivElement;
}

interface PageTile {
  element: HTMLDivElement;
  canvas: HTMLCanvasElement;
  page: number;
  /** What it was last painted with (it's painted again only when this changes). */
  painted: string;
}

interface RemoteCaret {
  element: HTMLDivElement;
  flag: HTMLDivElement;
  position: string;
  timer: number;
}

/**
 * The editor on screen, built as Docs' (docs/GOOGLE_DOCS_EDITOR_INTERNALS.md §2–5): pages are
 * canvases, and only those near the viewport exist, their elements reused for pages scrolled to
 * (§3.1, §4). Text and selections are painted; the caret and others' carets are elements over the
 * pages. All input goes through one off-screen textarea kept at the caret, so keys, IME, the
 * clipboard and screen readers work through the browser's own events.
 */
export class EditorView {
  readonly #editor: Editor;
  readonly #elements: EditorElements;
  readonly #caret: HTMLDivElement;
  readonly #ruler: Ruler;
  #tiles: PageTile[] = [];
  readonly #remote = new Map<string, RemoteCaret>();
  #frame = 0;
  #focused = false;
  #composing = false;
  /** Ctrl+Shift+V: the next paste is plain text. */
  #plainPaste = false;
  /** After a key or an edit, the caret is scrolled into view. */
  #reveal = false;
  #clicks = { count: 0, time: 0, x: 0, y: 0 };
  #dragging: number | null = null;
  readonly #layoutIds = new WeakMap<DocumentLayout, number>();
  #nextLayoutId = 1;
  readonly #cleanup: (() => void)[] = [];

  constructor(elements: EditorElements, editor: Editor) {
    this.#editor = editor;
    this.#elements = elements;
    this.#caret = document.createElement('div');
    this.#caret.className = styles.caret;
    elements.overlay.append(this.#caret);
    this.#ruler = new Ruler(elements.ruler, editor, () => this.focus());

    const { scroller, content, input } = elements;
    this.#listen(scroller, 'scroll', () => this.#schedule());
    this.#listen(content, 'pointerdown', (event) => this.#onPointerDown(event));
    this.#listen(content, 'pointermove', (event) => this.#onPointerMove(event));
    this.#listen(content, 'pointerup', (event) => this.#onPointerUp(event));
    this.#listen(content, 'pointercancel', () => (this.#dragging = null));
    this.#listen(input, 'keydown', (event) => this.#onKeyDown(event));
    this.#listen(input, 'beforeinput', (event) => this.#onBeforeInput(event));
    this.#listen(input, 'input', () => this.#onInput());
    this.#listen(input, 'compositionstart', () => {
      this.#composing = true;
      this.#schedule();
    });
    this.#listen(input, 'compositionend', (event) => {
      this.#composing = false;
      input.value = '';
      this.#reveal = true;
      this.#editor.insertText(event.data);
    });
    this.#listen(input, 'copy', (event) => this.#onCopy(event, false));
    this.#listen(input, 'cut', (event) => this.#onCopy(event, true));
    this.#listen(input, 'paste', (event) => this.#onPaste(event));
    this.#listen(input, 'focus', () => {
      this.#focused = true;
      this.#schedule();
    });
    this.#listen(input, 'blur', () => {
      this.#focused = false;
      this.#schedule();
    });
    // Web fonts measure differently once they've loaded.
    this.#listen(document.fonts, 'loadingdone', () => {
      clearMeasurements();
      this.#editor.relayout();
    });
    const resize = new ResizeObserver(() => this.#schedule());
    resize.observe(scroller);
    this.#cleanup.push(() => resize.disconnect());
    this.#cleanup.push(this.#editor.subscribe(() => this.#schedule()));
    this.#schedule();
  }

  destroy() {
    cancelAnimationFrame(this.#frame);
    for (const cleanup of this.#cleanup) cleanup();
    for (const caret of this.#remote.values()) {
      clearTimeout(caret.timer);
      caret.element.remove();
    }
    for (const tile of this.#tiles) tile.element.remove();
    this.#caret.remove();
    this.#ruler.destroy();
  }

  focus() {
    const { input } = this.#elements;
    input.focus({ preventScroll: true });
    // It may have had focus already (then there's no focus event).
    this.#focused = document.activeElement === input;
    this.#schedule();
  }

  /** Scrolls the caret into view (after a command from the toolbar or menus, say). */
  revealCaret() {
    this.#reveal = true;
    this.#schedule();
  }

  #listen<K extends string>(
    target: EventTarget,
    type: K,
    listener: (event: K extends keyof HTMLElementEventMap ? HTMLElementEventMap[K] : Event) => void,
  ) {
    const handler = listener as EventListener;
    target.addEventListener(type, handler);
    this.#cleanup.push(() => target.removeEventListener(type, handler));
  }

  // -----------------------------------------------------------------------------------------------
  // Geometry: pages are stacked down the middle, `PAGE_GAP` apart, scaled by the zoom.

  get #zoom(): number {
    return this.#editor.zoom;
  }

  #pageLeft(): number {
    const width = PAGE_WIDTH * this.#zoom;
    return Math.max(PADDING, (this.#elements.scroller.clientWidth - width) / 2);
  }

  #pageTop(page: number): number {
    return PADDING + page * (PAGE_HEIGHT * this.#zoom + PAGE_GAP);
  }

  /** The page and page point under a point on screen. */
  #pagePoint(clientX: number, clientY: number): { page: number; x: number; y: number } {
    const rect = this.#elements.content.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    const pages = this.#editor.layout.pages.length;
    const step = PAGE_HEIGHT * this.#zoom + PAGE_GAP;
    const page = Math.max(0, Math.min(pages - 1, Math.floor((y - PADDING + PAGE_GAP / 2) / step)));
    return {
      page,
      x: (x - this.#pageLeft()) / this.#zoom,
      y: (y - this.#pageTop(page)) / this.#zoom,
    };
  }

  #placeAt(clientX: number, clientY: number): Place {
    const { page, x, y } = this.#pagePoint(clientX, clientY);
    return this.#editor.layout.hit(page, x, y);
  }

  // -----------------------------------------------------------------------------------------------
  // Drawing, once per frame

  #schedule() {
    if (!this.#frame) this.#frame = requestAnimationFrame(() => this.#render());
  }

  #render() {
    this.#frame = 0;
    const editor = this.#editor;
    const layout = editor.layout;
    const { scroller, content } = this.#elements;
    const zoom = this.#zoom;
    const pageCount = layout.pages.length;
    const pageWidth = PAGE_WIDTH * zoom;
    const pageHeight = PAGE_HEIGHT * zoom;
    content.style.width = `${Math.max(scroller.clientWidth, pageWidth + 2 * PADDING)}px`;
    content.style.height = `${2 * PADDING + pageCount * pageHeight + (pageCount - 1) * PAGE_GAP}px`;

    // Pages near the viewport get a tile (as Docs' tile manager, §3.1); others' tiles are reused.
    const margin = scroller.clientHeight / 2;
    const top = scroller.scrollTop - margin;
    const bottom = scroller.scrollTop + scroller.clientHeight + margin;
    const visible: number[] = [];
    for (let page = 0; page < pageCount; page++) {
      const pageTop = this.#pageTop(page);
      if (pageTop + pageHeight >= top && pageTop <= bottom) visible.push(page);
    }
    const free = this.#tiles.filter((tile) => !visible.includes(tile.page));
    for (const page of visible) {
      if (this.#tiles.some((tile) => tile.page === page)) continue;
      const tile = free.pop() ?? this.#newTile();
      tile.page = page;
      tile.painted = '';
    }
    for (const tile of free) {
      tile.element.remove();
      this.#tiles = this.#tiles.filter((t) => t !== tile);
    }

    const scale = zoom * devicePixelRatio;
    const { from, to } = editor.range;
    const selection = from < to ? { from, to } : null;
    const collaborators = editor.collaborators
      .filter((c) => c.anchor !== c.focus)
      .map((c) => ({
        from: Math.min(c.anchor, c.focus),
        to: Math.max(c.anchor, c.focus),
        color: c.color,
      }));
    const key = `${this.#layoutId(layout)}|${scale}|${from}-${to}|${JSON.stringify(collaborators)}`;
    const left = this.#pageLeft();
    for (const tile of this.#tiles) {
      const { element, canvas } = tile;
      element.style.transform = `translate(${left}px, ${this.#pageTop(tile.page)}px)`;
      element.style.width = `${pageWidth}px`;
      element.style.height = `${pageHeight}px`;
      if (!element.isConnected) content.prepend(element);
      if (tile.painted === `${tile.page}|${key}`) continue;
      const width = Math.ceil(PAGE_WIDTH * scale);
      const height = Math.ceil(PAGE_HEIGHT * scale);
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) continue;
      paintPage(ctx, layout, tile.page, { scale, selection, collaborators });
      tile.painted = `${tile.page}|${key}`;
    }

    // The ruler sits over the pages and scrolls sideways with them.
    this.#ruler.render({ pageLeft: left - scroller.scrollLeft, zoom });
    this.#renderCaret(layout);
    this.#renderRemoteCarets(layout);
  }

  #layoutId(layout: DocumentLayout): number {
    let id = this.#layoutIds.get(layout);
    if (id === undefined) {
      id = this.#nextLayoutId++;
      this.#layoutIds.set(layout, id);
    }
    return id;
  }

  #newTile(): PageTile {
    const element = document.createElement('div');
    element.className = styles.page;
    const canvas = document.createElement('canvas');
    canvas.className = styles.pageCanvas;
    element.append(canvas);
    const tile = { element, canvas, page: -1, painted: '' };
    this.#tiles.push(tile);
    return tile;
  }

  #renderCaret(layout: DocumentLayout) {
    const editor = this.#editor;
    const caret = layout.caret(editor.place);
    const zoom = this.#zoom;
    const x = this.#pageLeft() + caret.x * zoom;
    const y = this.#pageTop(caret.page) + caret.top * zoom;
    const height = caret.height * zoom;
    const { anchor, focus } = editor.selection;
    const style = this.#caret.style;
    const moved = style.left !== `${x}px` || style.top !== `${y}px`;
    style.left = `${x}px`;
    style.top = `${y}px`;
    style.height = `${height}px`;
    this.#caret.hidden = !this.#focused || anchor !== focus || this.#composing;
    // The caret stays solid while it moves, then blinks.
    if (moved) for (const animation of this.#caret.getAnimations()) animation.currentTime = 0;

    // The input sits at the caret, so the IME's window opens there; while composing it shows.
    const input = this.#elements.input;
    input.style.left = `${x}px`;
    input.style.top = `${y}px`;
    input.style.fontSize = `${Math.max(1, height * 0.8)}px`;
    input.style.lineHeight = `${height}px`;
    input.dataset.composing = String(this.#composing);

    if (this.#reveal) {
      this.#reveal = false;
      const scroller = this.#elements.scroller;
      if (y - SCROLL_MARGIN < scroller.scrollTop) {
        scroller.scrollTop = y - SCROLL_MARGIN;
      } else if (y + height + SCROLL_MARGIN > scroller.scrollTop + scroller.clientHeight) {
        scroller.scrollTop = y + height + SCROLL_MARGIN - scroller.clientHeight;
      }
    }
  }

  /** Others' carets: a bar in their colour with a flag, and their name while they move. */
  #renderRemoteCarets(layout: DocumentLayout) {
    const zoom = this.#zoom;
    const seen = new Set<string>();
    for (const collaborator of this.#editor.collaborators) {
      seen.add(collaborator.sessionId);
      let remote = this.#remote.get(collaborator.sessionId);
      if (!remote) {
        const element = document.createElement('div');
        element.className = styles.remoteCaret;
        const flag = document.createElement('div');
        flag.className = styles.remoteName;
        element.append(flag);
        this.#elements.overlay.append(element);
        remote = { element, flag, position: '', timer: 0 };
        this.#remote.set(collaborator.sessionId, remote);
      }
      const caret = layout.caret({ position: collaborator.focus, atLineEnd: false });
      const x = this.#pageLeft() + caret.x * zoom;
      const y = this.#pageTop(caret.page) + caret.top * zoom;
      const style = remote.element.style;
      style.left = `${x}px`;
      style.top = `${y}px`;
      style.height = `${caret.height * zoom}px`;
      style.setProperty('--person', collaborator.color);
      remote.flag.textContent = collaborator.name;
      const position = `${x},${y}`;
      if (position !== remote.position) {
        remote.position = position;
        remote.element.dataset.moving = 'true';
        clearTimeout(remote.timer);
        const element = remote.element;
        remote.timer = window.setTimeout(() => delete element.dataset.moving, NAME_FLAG_MS);
      }
    }
    for (const [sessionId, remote] of this.#remote) {
      if (seen.has(sessionId)) continue;
      clearTimeout(remote.timer);
      remote.element.remove();
      this.#remote.delete(sessionId);
    }
  }

  // -----------------------------------------------------------------------------------------------
  // Pointer: click to place the caret, double-click a word, triple-click a paragraph, drag to select

  #onPointerDown(event: PointerEvent) {
    if (event.button !== 0 || (IS_MAC && event.ctrlKey)) {
      this.focus();
      return;
    }
    event.preventDefault();
    this.focus();
    const editor = this.#editor;
    const point = this.#pagePoint(event.clientX, event.clientY);
    const place = editor.layout.hit(point.page, point.x, point.y);

    // A checklist item's box ticks it.
    const line = editor.layout.lines[editor.layout.lineIndexAt(place)];
    const { marker, style } = line.paragraph;
    if (
      marker &&
      style.list === 'check' &&
      line === line.paragraph.lines[0] &&
      point.x >= marker.x - 2 &&
      point.x <= marker.x + marker.face.size + 2 &&
      point.y >= line.top &&
      point.y <= line.top + line.shape.height
    ) {
      editor.toggleChecked(place.position);
      return;
    }

    const now = performance.now();
    const clicks = this.#clicks;
    const near =
      Math.abs(event.clientX - clicks.x) <= MULTI_CLICK_DISTANCE &&
      Math.abs(event.clientY - clicks.y) <= MULTI_CLICK_DISTANCE;
    clicks.count = near && now - clicks.time < MULTI_CLICK_MS ? (clicks.count % 3) + 1 : 1;
    clicks.time = now;
    clicks.x = event.clientX;
    clicks.y = event.clientY;
    if (clicks.count === 2) editor.selectWord(place.position);
    else if (clicks.count === 3) editor.selectParagraph(place.position);
    else editor.moveTo(place, event.shiftKey);
    this.#dragging = event.pointerId;
    this.#elements.content.setPointerCapture(event.pointerId);
  }

  #onPointerMove(event: PointerEvent) {
    if (this.#dragging !== event.pointerId || this.#clicks.count > 1) return;
    const scroller = this.#elements.scroller;
    const bounds = scroller.getBoundingClientRect();
    // Dragging past the top or bottom scrolls.
    if (event.clientY < bounds.top) scroller.scrollTop -= bounds.top - event.clientY;
    else if (event.clientY > bounds.bottom) scroller.scrollTop += event.clientY - bounds.bottom;
    this.#editor.moveTo(this.#placeAt(event.clientX, event.clientY), true);
  }

  #onPointerUp(event: PointerEvent) {
    if (this.#dragging !== event.pointerId) return;
    this.#dragging = null;
    if (this.#editor.getState().paintFormat) this.#editor.applyPaintFormat();
  }

  // -----------------------------------------------------------------------------------------------
  // Keyboard

  #onKeyDown(event: KeyboardEvent) {
    if (event.isComposing || event.keyCode === 229) return;
    const editor = this.#editor;
    const mod = IS_MAC ? event.metaKey : event.ctrlKey;
    const word = IS_MAC ? event.altKey : event.ctrlKey;
    const shift = event.shiftKey;
    this.#plainPaste = mod && shift && event.code === 'KeyV';
    let handled = true;
    switch (event.key) {
      case 'ArrowLeft':
      case 'ArrowRight': {
        const direction = event.key === 'ArrowLeft' ? -1 : 1;
        if (IS_MAC && event.metaKey) {
          editor.moveToLineBoundary(direction < 0 ? 'start' : 'end', shift);
        } else {
          editor.moveHorizontal(direction, word ? 'word' : 'char', shift);
        }
        break;
      }
      case 'ArrowUp':
      case 'ArrowDown': {
        const direction = event.key === 'ArrowUp' ? -1 : 1;
        if (IS_MAC && event.metaKey) {
          editor.moveToDocumentBoundary(direction < 0 ? 'start' : 'end', shift);
        } else {
          editor.moveVertical(direction, shift);
        }
        break;
      }
      case 'Home':
      case 'End': {
        const edge = event.key === 'Home' ? 'start' : 'end';
        if (event.ctrlKey || event.metaKey) editor.moveToDocumentBoundary(edge, shift);
        else editor.moveToLineBoundary(edge, shift);
        break;
      }
      case 'PageUp':
      case 'PageDown':
        this.#movePage(event.key === 'PageUp' ? -1 : 1, shift);
        break;
      case 'Backspace':
        editor.deleteBackward(IS_MAC && event.metaKey ? 'line' : word ? 'word' : 'char');
        break;
      case 'Delete':
        editor.deleteForward(word ? 'word' : 'char');
        break;
      case 'Enter':
        if (mod) editor.insertPageBreak();
        else if (shift) editor.insertLineBreak();
        else editor.insertParagraph();
        break;
      case 'Tab': {
        // In a list, or across paragraphs, Tab indents; otherwise it's a tab character.
        const { from, to } = editor.range;
        const paragraphs = editor.model.paragraphEnd(from) < to;
        if (mod || event.altKey) handled = false;
        else if (editor.getState().format.list || paragraphs || shift)
          editor.indent(shift ? -1 : 1);
        else editor.insertText('\t');
        break;
      }
      case 'Escape':
        if (editor.getState().paintFormat) editor.togglePaintFormat();
        else handled = false;
        break;
      default:
        handled = mod && this.#shortcut(event);
    }
    if (handled) {
      event.preventDefault();
      this.#reveal = true;
    }
  }

  /** Docs' keyboard shortcuts (⌘ or Ctrl with a key). Returns whether one was used. */
  #shortcut(event: KeyboardEvent): boolean {
    const editor = this.#editor;
    const { shiftKey: shift, altKey: alt, code } = event;
    const key = event.key.toLowerCase();
    if (alt && /^Digit[0-6]$/.test(code)) {
      const level = Number(code.slice(5));
      editor.setNamedStyle(level === 0 ? 'normal' : (`h${level}` as 'h1'));
      return true;
    }
    if (shift && code === 'Digit7') editor.toggleList('number');
    else if (shift && code === 'Digit8') editor.toggleList('bullet');
    else if (shift && code === 'Digit9') editor.toggleList('check');
    else if (shift && code === 'Period') editor.stepFontSize(1);
    else if (shift && code === 'Comma') editor.stepFontSize(-1);
    else if (code === 'Period') editor.toggleVerticalAlign('superscript');
    else if (code === 'Comma') editor.toggleVerticalAlign('subscript');
    else if (code === 'BracketLeft') editor.indent(-1);
    else if (code === 'BracketRight') editor.indent(1);
    else if (code === 'Backslash') editor.clearFormatting();
    else if (key === 'z') {
      if (shift) editor.redo();
      else editor.undo();
    } else if (key === 'y') editor.redo();
    else if (key === 'a') editor.selectAll();
    else if (key === 'b') editor.toggleTextStyle('bold');
    else if (key === 'i') editor.toggleTextStyle('italic');
    else if (key === 'u') editor.toggleTextStyle('underline');
    else if (shift && key === 'x') editor.toggleTextStyle('strikethrough');
    else if (shift && key === 'l') editor.setParagraphStyle({ align: null });
    else if (shift && key === 'e') editor.setParagraphStyle({ align: 'center' });
    else if (shift && key === 'r') editor.setParagraphStyle({ align: 'right' });
    else if (shift && key === 'j') editor.setParagraphStyle({ align: 'justify' });
    else return false;
    return true;
  }

  /** Page Up and Page Down: the caret moves a screen's height, and the page scrolls with it. */
  #movePage(direction: -1 | 1, extend: boolean) {
    const editor = this.#editor;
    const scroller = this.#elements.scroller;
    const caret = editor.layout.caret(editor.place);
    const distance = scroller.clientHeight * direction;
    const rect = this.#elements.content.getBoundingClientRect();
    const x = rect.left + this.#pageLeft() + caret.x * this.#zoom;
    const y = rect.top + this.#pageTop(caret.page) + caret.top * this.#zoom + distance;
    editor.moveTo(this.#placeAt(x, y), extend);
    scroller.scrollTop += distance;
  }

  // -----------------------------------------------------------------------------------------------
  // Text input and the clipboard

  #onBeforeInput(event: InputEvent) {
    if (this.#composing || event.isComposing) return;
    const editor = this.#editor;
    switch (event.inputType) {
      case 'insertText':
      case 'insertReplacementText':
        if (event.data) editor.insertText(event.data);
        break;
      case 'insertParagraph':
        editor.insertParagraph();
        break;
      case 'insertLineBreak':
        editor.insertLineBreak();
        break;
      case 'deleteContentBackward':
        editor.deleteBackward('char');
        break;
      case 'deleteContentForward':
        editor.deleteForward('char');
        break;
      default:
        return;
    }
    event.preventDefault();
    this.#reveal = true;
  }

  /** Text that reached the textarea anyway (an input method that couldn't be stopped). */
  #onInput() {
    const input = this.#elements.input;
    if (this.#composing || !input.value) return;
    const text = input.value;
    input.value = '';
    this.#reveal = true;
    this.#editor.insertText(text);
  }

  #onCopy(event: ClipboardEvent, cut: boolean) {
    event.preventDefault();
    const slice = this.#editor.copySelection();
    if (slice.length === 0 || !event.clipboardData) return;
    event.clipboardData.setData('text/plain', sliceText(slice));
    event.clipboardData.setData('text/html', sliceHtml(slice));
    if (cut) {
      this.#reveal = true;
      this.#editor.deleteBackward('char');
    }
  }

  #onPaste(event: ClipboardEvent) {
    event.preventDefault();
    const data = event.clipboardData;
    if (!data) return;
    const plain = this.#plainPaste;
    this.#plainPaste = false;
    this.#reveal = true;
    const html = data.getData('text/html');
    const slice = !plain && html ? sliceFromHtml(html) : null;
    if (slice) this.#editor.insertSlice(slice);
    else this.#editor.insertPlainText(data.getData('text/plain'));
  }
}
