import type { CellFormat } from './format.ts';
import type { CellPosition } from './selection.ts';

/** `enter`: typing replaced the cell, arrow keys commit. `edit`: caret editing, arrows move the caret. */
export type EditMode = 'idle' | 'enter' | 'edit';

/** Part of the text shown in colour `color` (see `::highlight(formula-ref-N)` in Grid.module.css). */
export interface TextHighlight {
  start: number;
  end: number;
  color: number;
}

const HIGHLIGHT_PREFIX = 'formula-ref-';
/** Linked parts of the text (see `::highlight(cell-link)` in Grid.module.css). */
const LINK_HIGHLIGHT = 'cell-link';

/**
 * The element that holds keyboard focus for the grid. While idle it is an invisible 1px box, so
 * typing, IME composition and clipboard events all land in a real editable element (as in
 * Sheets). When editing starts it is moved over the cell.
 */
export class CellEditor {
  readonly element: HTMLElement;
  mode: EditMode = 'idle';
  cell: CellPosition | null = null;
  /** The grid's zoom: the editor is laid out unzoomed and scaled, like the canvas. */
  zoom = 1;

  constructor(element: HTMLElement) {
    this.element = element;
  }

  /** Starts editing `cell`. With `text`, shows it with the caret at the end. */
  begin(mode: 'enter' | 'edit', cell: CellPosition, text?: string) {
    this.mode = mode;
    this.cell = cell;
    this.element.toggleAttribute('data-editing', true);
    if (text === undefined) return;
    this.element.textContent = text;
    this.setCaret(text.length);
  }

  /** Shows the text as the cell does: its font, colour, underline/strikethrough and fill. */
  applyFormat(font: string, format: CellFormat | undefined) {
    const { style } = this.element;
    style.font = font;
    style.lineHeight = '1.2';
    const decoration = [format?.underline && 'underline', format?.strikethrough && 'line-through'];
    style.textDecoration = decoration.filter(Boolean).join(' ');
    style.color = format?.color ?? '';
    style.background = format?.fill ?? '';
  }

  get text(): string {
    return this.element.textContent ?? '';
  }

  /** Replaces the text without touching the page's selection (it's typed elsewhere). */
  setText(text: string) {
    if (this.text !== text) this.element.textContent = text;
  }

  /** The caret's offset into `text`, or `null` if the page's selection isn't in the editor. */
  get caret(): number | null {
    const selection = getSelection();
    if (!selection?.focusNode || !this.element.contains(selection.focusNode)) return null;
    return this.#offset(selection.focusNode, selection.focusOffset);
  }

  /**
   * The selected part of `text` as `[start, end]` (the same for a caret), or `null` if the page's
   * selection isn't in the editor.
   */
  get selection(): [number, number] | null {
    const selection = getSelection();
    const { anchorNode, focusNode } = selection ?? {};
    if (!selection || !anchorNode || !focusNode) return null;
    if (!this.element.contains(anchorNode) || !this.element.contains(focusNode)) return null;
    const anchor = this.#offset(anchorNode, selection.anchorOffset);
    const focus = this.#offset(focusNode, selection.focusOffset);
    return [Math.min(anchor, focus), Math.max(anchor, focus)];
  }

  /** Selects `text[start, end)`. */
  select(start: number, end: number) {
    getSelection()?.setBaseAndExtent(...this.#position(start), ...this.#position(end));
  }

  /** How many characters of the text come before a DOM position in the editor. */
  #offset(node: Node, nodeOffset: number): number {
    const range = document.createRange();
    range.setStart(this.element, 0);
    range.setEnd(node, nodeOffset);
    return range.toString().length;
  }

  setCaret(offset: number) {
    const [node, nodeOffset] = this.#position(offset);
    getSelection()?.setBaseAndExtent(node, nodeOffset, node, nodeOffset);
  }

  /**
   * Replaces `text[start, end)` with `insert`, leaving the caret after it. Goes through the
   * browser's editing commands so it fires `input` and Ctrl/Cmd+Z undoes it like typing.
   */
  replace(start: number, end: number, insert: string) {
    const [startNode, startOffset] = this.#position(start);
    const [endNode, endOffset] = this.#position(end);
    getSelection()?.setBaseAndExtent(startNode, startOffset, endNode, endOffset);
    if (document.execCommand('insertText', false, insert)) return;
    const text = this.text;
    this.element.textContent = text.slice(0, start) + insert + text.slice(end);
    this.setCaret(start + insert.length);
    this.element.dispatchEvent(new Event('input', { bubbles: true }));
  }

  /**
   * Colours parts of the text through the CSS Custom Highlight API, which leaves the editable DOM
   * (and so IME composition and undo) alone. Does nothing where the API isn't supported.
   */
  highlight(highlights: readonly TextHighlight[]) {
    if (typeof CSS === 'undefined' || !CSS.highlights) return;
    for (const name of [...CSS.highlights.keys()]) {
      if (name.startsWith(HIGHLIGHT_PREFIX)) CSS.highlights.delete(name);
    }
    for (const { start, end, color } of highlights) {
      const range = document.createRange();
      range.setStart(...this.#position(start));
      range.setEnd(...this.#position(end));
      const name = `${HIGHLIGHT_PREFIX}${color}`;
      const existing = CSS.highlights.get(name);
      if (existing) existing.add(range);
      else CSS.highlights.set(name, new Highlight(range));
    }
  }

  /** Shows linked parts of the text as the cell draws them (link blue, underlined). */
  highlightLinks(links: readonly { start: number; end: number }[]) {
    if (typeof CSS === 'undefined' || !CSS.highlights) return;
    CSS.highlights.delete(LINK_HIGHLIGHT);
    if (links.length === 0) return;
    const highlight = new Highlight();
    for (const { start, end } of links) {
      const range = document.createRange();
      range.setStart(...this.#position(start));
      range.setEnd(...this.#position(end));
      highlight.add(range);
    }
    CSS.highlights.set(LINK_HIGHLIGHT, highlight);
  }

  /** The DOM position `offset` characters into the text. */
  #position(offset: number): [Node, number] {
    const walker = document.createTreeWalker(this.element, NodeFilter.SHOW_TEXT);
    let remaining = offset;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const { length } = node as Text;
      if (remaining <= length) return [node, remaining];
      remaining -= length;
    }
    return [this.element, this.element.childNodes.length];
  }

  /** Positions the editor over a cell; it grows with its text up to `maxWidth` × `maxHeight`. */
  place(x: number, y: number, width: number, height: number, maxWidth: number, maxHeight: number) {
    Object.assign(this.element.style, {
      left: `${x * this.zoom}px`,
      top: `${y * this.zoom}px`,
      transform: this.zoom === 1 ? '' : `scale(${this.zoom})`,
      transformOrigin: '0 0',
      minWidth: `${width}px`,
      minHeight: `${height}px`,
      maxWidth: `${Math.max(width, maxWidth)}px`,
      maxHeight: `${Math.max(height, maxHeight)}px`,
    });
  }

  /**
   * Sets the width from the width its text needs, rounded up by `snap` (to a column boundary, so
   * the editor never ends partway through a cell, as in Sheets).
   */
  fit(snap: (width: number) => number) {
    const { style } = this.element;
    style.removeProperty('width');
    const width = this.element.getBoundingClientRect().width / this.zoom;
    style.width = `${snap(Math.ceil(width))}px`;
  }

  end() {
    this.mode = 'idle';
    this.cell = null;
    this.element.toggleAttribute('data-editing', false);
    this.element.textContent = '';
    this.highlight([]);
    this.highlightLinks([]);
    for (const property of [
      'left',
      'top',
      'width',
      'text-decoration',
      'color',
      'background',
      'min-width',
      'min-height',
      'max-width',
      'max-height',
    ]) {
      this.element.style.removeProperty(property);
    }
  }
}
