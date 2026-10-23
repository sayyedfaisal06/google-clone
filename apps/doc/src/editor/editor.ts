import { Layouter } from './layout.ts';
import type { DocumentLayout, Place } from './layout.ts';
import { DocModel } from './model.ts';
import { LINE_BREAK, PAGE_BREAK, PARAGRAPH_END, SECTION_START } from './mutations.ts';
import type { Mutation } from './mutations.ts';
import {
  applyStyleMap,
  EMPTY_TEXT,
  LIST_HANG,
  NAMED_STYLES,
  PARAGRAPH_KEYS,
  pick,
  resolveDocument,
  resolveParagraph,
  resolveText,
  TEXT_KEYS,
  toStyleMap,
} from './styles.ts';
import type {
  Alignment,
  ListType,
  NamedStyle,
  ResolvedDocumentStyle,
  ResolvedTextStyle,
  StyleMap,
  StyleValue,
  TextStyle,
} from './styles.ts';
import { transformLists, transformPosition } from './transform.ts';

/** Edits this close together, and both typing, are undone together (as in Docs, §10). */
const UNDO_MERGE_MS = 2_000;
/** A format state is worked out from at most this many characters of a selection. */
const FORMAT_SCAN_LIMIT = 20_000;
/** How far Increase indent moves a paragraph, in points; how deep lists go. */
const INDENT_STEP_PT = 36;
const MAX_LIST_LEVEL = 8;
/** Format > Line & paragraph spacing > Add space before/after, in points. */
const PARAGRAPH_SPACE_PT = 10;

export const ZOOMS = [0.5, 0.75, 0.9, 1, 1.25, 1.5, 2];

/** A selection: from `anchor` (where it started) to `focus` (where the caret is). */
export interface Selection {
  anchor: number;
  focus: number;
  /** The caret is at the end of the line before (a wrapped line's end is the next line's start). */
  atLineEnd: boolean;
}

/** Someone else's selection, as drawn. */
export interface CollaboratorSelection {
  sessionId: string;
  name: string;
  color: string;
  anchor: number;
  focus: number;
}

export type TextToggle = 'bold' | 'italic' | 'underline' | 'strikethrough';

/** The formatting where the selection is, for the toolbar and menus (null where it's mixed). */
export interface FormatState {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strikethrough: boolean;
  verticalAlign: 'superscript' | 'subscript' | null;
  fontSize: number | null;
  fontFamily: string | null;
  color: string;
  background: string | null;
  namedStyle: NamedStyle | null;
  align: Alignment;
  list: ListType | null;
  lineSpacing: number;
  spaceBefore: number;
  spaceAfter: number;
  /** The first paragraph's indents (the ruler's markers), in points from the margins. */
  indentStart: number;
  indentFirstLine: number;
  indentEnd: number;
}

export interface EditorState {
  format: FormatState;
  canUndo: boolean;
  canRedo: boolean;
  zoom: number;
  /** Paint format is waiting to be applied to the next selection. */
  paintFormat: boolean;
  /** The page's margins, in points (the ruler's grey ends). */
  margins: ResolvedDocumentStyle;
}

interface UndoEntry {
  /** What undoes (or redoes) it. */
  ops: Mutation[];
  /** The selection to go back to. */
  selection: Selection;
  typing: boolean;
  time: number;
}

/** The text and paragraph formatting copied by Paint format. */
interface CopiedFormat {
  text: StyleMap;
  paragraph: StyleMap;
}

const isWordChar = (char: string | undefined) => !!char && /[\p{L}\p{N}_']/u.test(char);
const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;

/**
 * An open document: its model, the selection, undo and redo, and every editing command (typing,
 * deleting, formatting, lists, …) as Docs' actions build them (docs/GOOGLE_DOCS_EDITOR_INTERNALS.md
 * §11.3): each reads the selection and makes mutations, which are applied here at once, kept for
 * undo and handed to `onOps` to save. Others' changes come in through `applyRemote`; the
 * selection, undo history and others' selections follow them.
 */
export class Editor {
  readonly model: DocModel;
  /** Each change made here, to be saved (see lib/sync.ts). */
  onOps: ((ops: Mutation[]) => void) | null = null;
  #selection: Selection = { anchor: 1, focus: 1, atLineEnd: false };
  /** Formatting picked with only a caret (Bold, then type): for what's typed next. */
  #pending: StyleMap | null = null;
  /** Where Up and Down aim, across lines of different lengths. */
  #goalX: number | null = null;
  #undo: UndoEntry[] = [];
  #redo: UndoEntry[] = [];
  #collaborators: CollaboratorSelection[] = [];
  #zoom = 1;
  #paintFormat: CopiedFormat | null = null;
  readonly #layouter = new Layouter();
  #layout: DocumentLayout | null = null;
  #layoutVersion = -1;
  #state: EditorState | null = null;
  readonly #listeners = new Set<() => void>();

  constructor(model: DocModel = new DocModel()) {
    this.model = model;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  getState = (): EditorState => {
    this.#state ??= {
      format: this.#format(),
      canUndo: this.#undo.length > 0,
      canRedo: this.#redo.length > 0,
      zoom: this.#zoom,
      margins: resolveDocument(this.model.documentStyle),
      paintFormat: this.#paintFormat !== null,
    };
    return this.#state;
  };

  get layout(): DocumentLayout {
    if (!this.#layout || this.#layoutVersion !== this.model.version) {
      this.#layout = this.#layouter.layout(this.model);
      this.#layoutVersion = this.model.version;
    }
    return this.#layout;
  }

  /** Lays the document out again from scratch (a font finished loading). */
  relayout() {
    this.#layouter.clear();
    this.#layout = null;
    this.#changed();
  }

  get selection(): Selection {
    return this.#selection;
  }

  /** The selection's start and end (`from` < `to` unless it's a caret). */
  get range(): { from: number; to: number } {
    const { anchor, focus } = this.#selection;
    return { from: Math.min(anchor, focus), to: Math.max(anchor, focus) };
  }

  get place(): Place {
    return { position: this.#selection.focus, atLineEnd: this.#selection.atLineEnd };
  }

  get collaborators(): readonly CollaboratorSelection[] {
    return this.#collaborators;
  }

  get zoom(): number {
    return this.#zoom;
  }

  setZoom(zoom: number) {
    this.#zoom = Math.min(2, Math.max(0.5, zoom));
    this.#changed();
  }

  setSelection(
    selection: Partial<Selection> & { focus: number },
    options: { keepGoal?: boolean } = {},
  ) {
    const last = this.model.length - 1;
    const clamp = (position: number) => Math.max(1, Math.min(last, position));
    const focus = clamp(selection.focus);
    const next: Selection = {
      anchor: clamp(selection.anchor ?? focus),
      focus,
      atLineEnd: selection.atLineEnd ?? false,
    };
    if (!options.keepGoal) this.#goalX = null;
    const { anchor, focus: before } = this.#selection;
    if (next.anchor !== anchor || next.focus !== before) this.#pending = null;
    this.#selection = next;
    this.#changed();
  }

  selectAll() {
    this.setSelection({ anchor: 1, focus: this.model.length - 1 });
  }

  /** Double-click: the word (or run of spaces) at a position. */
  selectWord(position: number) {
    const text = this.model.text;
    const word = isWordChar(text[position]) || isWordChar(text[position - 1]);
    const inRun = (char: string | undefined) =>
      word ? isWordChar(char) : char === ' ' || char === '\t';
    let from = position;
    let to = position;
    while (from > 1 && inRun(text[from - 1])) from--;
    while (to < text.length - 1 && inRun(text[to])) to++;
    this.setSelection({ anchor: from, focus: to });
  }

  /** Triple-click: the paragraph at a position, with its mark (unless it's the last). */
  selectParagraph(position: number) {
    const start = this.model.paragraphStart(position);
    const end = this.model.paragraphEnd(position);
    this.setSelection({ anchor: start, focus: Math.min(end + 1, this.model.length - 1) });
  }

  // -----------------------------------------------------------------------------------------------
  // Moving the caret

  /** Left and Right: by character or word, or to the selection's edge if there is one. */
  moveHorizontal(direction: -1 | 1, unit: 'char' | 'word', extend: boolean) {
    const { from, to } = this.range;
    if (!extend && from !== to) {
      this.setSelection({ focus: direction < 0 ? from : to });
      return;
    }
    const focus =
      unit === 'word'
        ? this.#wordBoundary(this.#selection.focus, direction)
        : this.#charStep(this.#selection.focus, direction);
    this.setSelection({ anchor: extend ? this.#selection.anchor : focus, focus });
  }

  /** Up and Down: to the line above or below, keeping the caret's x across lines. */
  moveVertical(lines: number, extend: boolean) {
    const layout = this.layout;
    const goal = this.#goalX ?? layout.caret(this.place).x;
    const target = layout.lineAway(this.place, lines, goal) ?? {
      position: lines < 0 ? 1 : this.model.length - 1,
      atLineEnd: false,
    };
    this.setSelection(
      {
        anchor: extend ? this.#selection.anchor : target.position,
        focus: target.position,
        atLineEnd: target.atLineEnd,
      },
      { keepGoal: true },
    );
    this.#goalX = goal;
  }

  /** Home and End. */
  moveToLineBoundary(edge: 'start' | 'end', extend: boolean) {
    const target = this.layout.lineBoundary(this.place, edge);
    this.setSelection({
      anchor: extend ? this.#selection.anchor : target.position,
      focus: target.position,
      atLineEnd: target.atLineEnd,
    });
  }

  /** Ctrl+Home and Ctrl+End. */
  moveToDocumentBoundary(edge: 'start' | 'end', extend: boolean) {
    const focus = edge === 'start' ? 1 : this.model.length - 1;
    this.setSelection({ anchor: extend ? this.#selection.anchor : focus, focus });
  }

  /** Moves the caret to a place (a click), or extends the selection to it (Shift+click, dragging). */
  moveTo(place: Place, extend: boolean) {
    this.setSelection({
      anchor: extend ? this.#selection.anchor : place.position,
      focus: place.position,
      atLineEnd: place.atLineEnd,
    });
  }

  #charStep(position: number, direction: -1 | 1): number {
    const text = this.model.text;
    let next = position + direction;
    // Don't stop between a surrogate pair's halves.
    if (isLowSurrogate(text.charCodeAt(next))) next += direction;
    return next;
  }

  #wordBoundary(position: number, direction: -1 | 1): number {
    const text = this.model.text;
    const last = text.length - 1;
    let i = position;
    if (direction > 0) {
      while (i < last && !isWordChar(text[i])) i++;
      while (i < last && isWordChar(text[i])) i++;
    } else {
      while (i > 1 && !isWordChar(text[i - 1])) i--;
      while (i > 1 && isWordChar(text[i - 1])) i--;
    }
    return i;
  }

  // -----------------------------------------------------------------------------------------------
  // Typing and deleting

  /** Types text at the selection (replacing it), formatted as the text before the caret. */
  insertText(text: string) {
    if (!text) return;
    const ops = this.#deleteSelection();
    const at = this.#selection.focus - this.#deletedBefore(ops);
    const style = this.#typingStyle(at, ops);
    ops.push({ ty: 'is', ibi: at, s: text });
    if (Object.keys(style).length > 0) {
      ops.push({ ty: 'as', st: 'text', si: at, ei: at + text.length - 1, sm: style });
    }
    this.#commit(ops, { focus: at + text.length }, { typing: ops.length <= 2 });
  }

  /** Enter: splits the paragraph (or, in an empty list item, ends the list). */
  insertParagraph() {
    const ops = this.#deleteSelection();
    const at = this.#selection.focus - this.#deletedBefore(ops);
    const model = this.#preview(ops);
    const start = model.paragraphStart(at);
    const end = model.paragraphEnd(at);
    const paragraph = model.paragraphStyleAt(end);
    if (start === end && paragraph.list && ops.length === 0) {
      this.#commit([this.#paragraphOp(end, LIST_OFF)], { focus: at });
      return;
    }
    const textStyle = this.#typingStyle(at, ops);
    ops.push({ ty: 'is', ibi: at, s: PARAGRAPH_END });
    // The new mark ends the first half: it takes the paragraph's style. The old mark, now ending
    // the second half, keeps it, except that after a heading comes normal text, as in Docs, and a
    // new checklist item isn't ticked.
    const style = toStyleMap(paragraph);
    if (Object.keys(style).length > 0) ops.push(this.#paragraphOp(at, style));
    if (Object.keys(textStyle).length > 0) {
      ops.push({ ty: 'as', st: 'text', si: at, ei: at, sm: textStyle });
    }
    if (at === end) {
      const next: StyleMap = {};
      if (paragraph.namedStyle && paragraph.namedStyle !== 'normal') next.namedStyle = null;
      if (paragraph.checked) next.checked = null;
      if (Object.keys(next).length > 0) ops.push(this.#paragraphOp(end + 1, next));
    }
    this.#commit(ops, { focus: at + 1 });
  }

  /** Shift+Enter: a line break in the paragraph. */
  insertLineBreak() {
    this.insertText(LINE_BREAK);
  }

  /** Insert > Break > Page break (Ctrl+Enter). */
  insertPageBreak() {
    this.insertText(PAGE_BREAK);
  }

  /** Backspace: the selection, or what's before the caret. */
  deleteBackward(unit: 'char' | 'word' | 'line') {
    const { from, to } = this.range;
    if (from !== to) {
      this.#commit(this.#deleteSelection(), { focus: from });
      return;
    }
    const model = this.model;
    const at = this.#selection.focus;
    const start = model.paragraphStart(at);
    if (at === start) {
      const end = model.paragraphEnd(at);
      const style = resolveParagraph(model.paragraphStyleAt(end));
      // At a paragraph's start, Backspace first takes off its bullet, then its indent, as in Docs.
      if (style.list) {
        this.#commit([this.#paragraphOp(end, LIST_OFF)], { focus: at });
      } else if (style.indentStart > 0 || style.indentFirstLine > 0) {
        this.#commit([this.#paragraphOp(end, { indentStart: null, indentFirstLine: null })], {
          focus: at,
        });
      } else if (at > 1) {
        this.#commit(this.#joinParagraphs(at - 1), { focus: at - 1 });
      }
      return;
    }
    const target =
      unit === 'word'
        ? this.#wordBoundary(at, -1)
        : unit === 'line'
          ? this.layout.lineBoundary(this.place, 'start').position
          : this.#charStep(at, -1);
    const si = Math.max(start, Math.min(target, at - 1));
    this.#commit([{ ty: 'ds', si, ei: at - 1 }], { focus: si });
  }

  /** Delete: the selection, or what's after the caret. */
  deleteForward(unit: 'char' | 'word') {
    const { from, to } = this.range;
    if (from !== to) {
      this.#commit(this.#deleteSelection(), { focus: from });
      return;
    }
    const at = this.#selection.focus;
    const end = this.model.paragraphEnd(at);
    if (at === end) {
      if (end < this.model.length - 1) this.#commit(this.#joinParagraphs(end), { focus: at });
      return;
    }
    const target = unit === 'word' ? this.#wordBoundary(at, 1) : this.#charStep(at, 1);
    const ei = Math.min(end, Math.max(target, at + 1)) - 1;
    this.#commit([{ ty: 'ds', si: at, ei }], { focus: at });
  }

  /**
   * Joins the paragraph ending at `mark` with the next one. The joined paragraph keeps the first's
   * style, as in Docs, unless the first was empty (then it's just removed).
   */
  #joinParagraphs(mark: number): Mutation[] {
    const model = this.model;
    const ops: Mutation[] = [{ ty: 'ds', si: mark, ei: mark }];
    if (model.paragraphStart(mark) === mark) return ops;
    const first = model.paragraphStyleAt(mark);
    const second = model.paragraphStyleAt(mark + 1);
    const style = pick(first, new Set([...Object.keys(first), ...Object.keys(second)]));
    if (Object.keys(style).length > 0) {
      ops.push(this.#paragraphOp(model.paragraphEnd(mark + 1) - 1, style));
    }
    return ops;
  }

  /**
   * The mutations that delete the selection (none for a caret). Text deleted across paragraphs
   * leaves one paragraph with the first's style. The last paragraph mark is never deleted.
   */
  #deleteSelection(): Mutation[] {
    const { from } = this.range;
    const to = Math.min(this.range.to, this.model.length - 1);
    if (from >= to) return [];
    const ops: Mutation[] = [{ ty: 'ds', si: from, ei: to - 1 }];
    const firstEnd = this.model.paragraphEnd(from);
    if (firstEnd < to) {
      const first = this.model.paragraphStyleAt(from);
      const last = this.model.paragraphStyleAt(to);
      const style = pick(first, new Set([...Object.keys(first), ...Object.keys(last)]));
      const mark = this.model.paragraphEnd(to) - (to - from);
      if (Object.keys(style).length > 0) ops.push(this.#paragraphOp(mark, style));
    }
    return ops;
  }

  /** How far `ops` (a selection's deletion) moved the caret. */
  #deletedBefore(ops: Mutation[]): number {
    const deletion = ops[0];
    if (deletion?.ty !== 'ds') return 0;
    return this.#selection.focus > deletion.si ? this.#selection.focus - deletion.si : 0;
  }

  /** The document after `ops` (without changing it), to plan what comes after them. */
  #preview(ops: Mutation[]): DocModel {
    if (ops.length === 0) return this.model;
    const copy = DocModel.fromSnapshot(this.model.toSnapshot());
    copy.applyAll(ops);
    return copy;
  }

  /** The formatting typing at `at` gets (after `ops`): the text before the caret's, and any picked. */
  #typingStyle(at: number, ops: Mutation[]): StyleMap {
    const model = this.#preview(ops);
    const neighbour = at > model.paragraphStart(at) ? at - 1 : at;
    const style = applyStyleMap(model.textStyleAt(neighbour), this.#pending ?? {});
    return toStyleMap(style);
  }

  // -----------------------------------------------------------------------------------------------
  // Formatting

  /** Bold, Italic, Underline, Strikethrough: on for the selection unless it's all on already. */
  toggleTextStyle(key: TextToggle) {
    this.setTextStyle({ [key]: !this.getState().format[key] });
  }

  /** Superscript or subscript, or back to normal if it's that already. */
  toggleVerticalAlign(value: 'superscript' | 'subscript') {
    const on = this.getState().format.verticalAlign === value;
    this.setTextStyle({ verticalAlign: on ? null : value });
  }

  /**
   * Sets text formatting on the selection; with only a caret, on what's typed next. A value the
   * paragraph's style gives anyway is stored as inherited (null), as Docs' `_i` flags do (§7.3).
   */
  setTextStyle(values: Partial<Record<keyof TextStyle, StyleValue | null>>) {
    const { from, to } = this.range;
    const explicit = (end: number): StyleMap => {
      const named = resolveParagraph(this.model.paragraphStyleAt(end)).namedStyle;
      const inherited = resolveText(EMPTY_TEXT, named) as unknown as Record<string, unknown>;
      const sm: StyleMap = {};
      for (const [key, value] of Object.entries(values)) {
        sm[key] = value === undefined || value === inherited[key] ? null : value;
      }
      return sm;
    };
    if (from === to) {
      this.#pending = { ...this.#pending, ...explicit(this.model.paragraphEnd(from)) };
      this.#changed();
      return;
    }
    const ops: Mutation[] = [];
    for (const end of this.model.paragraphEnds(from, to - 1)) {
      const si = Math.max(from, this.model.paragraphStart(end));
      const ei = Math.min(to - 1, end);
      if (si <= ei) ops.push({ ty: 'as', st: 'text', si, ei, sm: explicit(end) });
    }
    this.#commit(ops, this.#selection);
  }

  /** The toolbar's font size buttons: one point bigger or smaller. */
  stepFontSize(delta: 1 | -1) {
    const size = this.getState().format.fontSize ?? 11;
    this.setTextStyle({ fontSize: Math.min(400, Math.max(1, size + delta)) });
  }

  /** Sets paragraph formatting on every paragraph the selection touches. */
  setParagraphStyle(values: StyleMap) {
    const ops = this.#selectedParagraphs().map((end) => this.#paragraphOp(end, values));
    this.#commit(ops, this.#selection);
  }

  /**
   * Format > Paragraph styles (and the Styles menu): makes the paragraphs Normal text, a title or a
   * heading, taking off the text formatting that style sets, as Docs' "Apply" does.
   */
  setNamedStyle(name: NamedStyle) {
    const keys = Object.keys(NAMED_STYLES[name].text);
    const clear = Object.fromEntries(['fontSize', ...keys].map((key) => [key, null]));
    const ops: Mutation[] = [];
    for (const end of this.#selectedParagraphs()) {
      ops.push(
        this.#paragraphOp(end, {
          namedStyle: name === 'normal' ? null : name,
          spaceBefore: null,
          spaceAfter: null,
        }),
      );
      ops.push({ ty: 'as', st: 'text', si: this.model.paragraphStart(end), ei: end, sm: clear });
    }
    this.#commit(ops, this.#selection);
  }

  /** The bulleted, numbered and checklist buttons: makes the paragraphs that list, or not. */
  toggleList(type: ListType) {
    const ends = this.#selectedParagraphs();
    const all = ends.every((end) => this.model.paragraphStyleAt(end).list === type);
    if (all) {
      this.#commit(
        ends.map((end) => this.#paragraphOp(end, LIST_OFF)),
        this.#selection,
      );
      return;
    }
    // Continue the list just before, if it's the same kind; else start one.
    const first = this.model.paragraphStart(ends[0]);
    const before = first > 1 ? this.model.paragraphStyleAt(first - 1) : null;
    const listId =
      before?.list === type && before.listId
        ? before.listId
        : `kix.${crypto.randomUUID().slice(0, 12)}`;
    this.#commit(
      ends.map((end) => this.#paragraphOp(end, { list: type, listId, checked: null })),
      this.#selection,
    );
  }

  /** Increase and Decrease indent (and Tab, Shift+Tab in a list): a list level, or half an inch. */
  indent(direction: -1 | 1) {
    const ops = this.#selectedParagraphs().map((end) => {
      const style = resolveParagraph(this.model.paragraphStyleAt(end));
      if (style.list) {
        // The new level's indents, not any set on the item.
        const level = Math.max(0, Math.min(MAX_LIST_LEVEL, style.listLevel + direction));
        return this.#paragraphOp(end, {
          listLevel: level || null,
          indentStart: null,
          indentFirstLine: null,
        });
      }
      const start = Math.max(0, style.indentStart + direction * INDENT_STEP_PT);
      const first = Math.max(0, style.indentFirstLine + direction * INDENT_STEP_PT);
      return this.#paragraphOp(end, { indentStart: start || null, indentFirstLine: first || null });
    });
    this.#commit(ops, this.#selection);
  }

  /**
   * The ruler's indent markers: where the selected paragraphs' lines start, their first lines start
   * (a list item's bullet) and their lines end, in points from the margins.
   */
  setIndents(values: { indentStart?: number; indentFirstLine?: number; indentEnd?: number }) {
    const ops = this.#selectedParagraphs().map((end) => {
      const style = this.model.paragraphStyleAt(end);
      // A value the paragraph would have anyway (from its list level, say) is left unset.
      const unset = resolveParagraph({
        ...style,
        indentStart: undefined,
        indentFirstLine: undefined,
      });
      const start = values.indentStart ?? resolveParagraph(style).indentStart;
      const sm: StyleMap = {};
      if (values.indentStart !== undefined) {
        sm.indentStart = values.indentStart === unset.indentStart ? null : values.indentStart;
      }
      if (values.indentFirstLine !== undefined) {
        const usual = style.list ? start - LIST_HANG : start;
        sm.indentFirstLine = values.indentFirstLine === usual ? null : values.indentFirstLine;
      }
      if (values.indentEnd !== undefined) sm.indentEnd = values.indentEnd || null;
      return this.#paragraphOp(end, sm);
    });
    this.#commit(ops, this.#selection);
  }

  /** The ruler's margins: the page's margins, in points (null for the default), for the document. */
  setMargins(values: Partial<Record<keyof ResolvedDocumentStyle, number | null>>) {
    this.#commit([{ ty: 'as', st: 'document', si: 0, ei: 0, sm: values }], this.#selection);
  }

  /** Format > Line & paragraph spacing > Add/Remove space before or after paragraph. */
  toggleParagraphSpace(side: 'spaceBefore' | 'spaceAfter') {
    const on = this.getState().format[side] > 0;
    this.setParagraphStyle({ [side]: on ? 0 : PARAGRAPH_SPACE_PT });
  }

  /** Ticks or unticks a checklist item (clicking its box). */
  toggleChecked(position: number) {
    const end = this.model.paragraphEnd(position);
    const style = this.model.paragraphStyleAt(end);
    if (style.list !== 'check') return;
    this.#commit(
      [this.#paragraphOp(end, { checked: style.checked ? null : true })],
      this.#selection,
    );
  }

  /** Format > Clear formatting: the selection's text formatting, and its paragraphs' layout. */
  clearFormatting() {
    const { from, to } = this.range;
    const clearText = Object.fromEntries(TEXT_KEYS.map((key) => [key, null]));
    if (from === to) {
      this.#pending = clearText;
    }
    const ops: Mutation[] = [];
    if (from < to) ops.push({ ty: 'as', st: 'text', si: from, ei: to - 1, sm: clearText });
    const layoutKeys = [
      'align',
      'lineSpacing',
      'spaceBefore',
      'spaceAfter',
      'indentStart',
      'indentFirstLine',
      'indentEnd',
    ];
    const clearParagraph = Object.fromEntries(layoutKeys.map((key) => [key, null]));
    for (const end of this.#selectedParagraphs()) ops.push(this.#paragraphOp(end, clearParagraph));
    this.#commit(ops, this.#selection);
  }

  /** Paint format: copies the formatting at the caret, for the next selection (or cancels). */
  togglePaintFormat() {
    if (this.#paintFormat) {
      this.#paintFormat = null;
    } else {
      const at = this.#selection.focus;
      const text = this.model.textStyleAt(at > this.model.paragraphStart(at) ? at - 1 : at);
      this.#paintFormat = {
        text: pick(text, TEXT_KEYS),
        paragraph: pick(this.model.paragraphStyleAt(at), PARAGRAPH_KEYS),
      };
    }
    this.#changed();
  }

  /** Applies the format Paint format copied to the selection just made. */
  applyPaintFormat() {
    const format = this.#paintFormat;
    if (!format) return;
    this.#paintFormat = null;
    const { from, to } = this.range;
    const ops: Mutation[] = [];
    if (from < to) ops.push({ ty: 'as', st: 'text', si: from, ei: to - 1, sm: format.text });
    for (const end of this.#selectedParagraphs())
      ops.push(this.#paragraphOp(end, format.paragraph));
    this.#commit(ops, this.#selection);
  }

  #selectedParagraphs(): number[] {
    const { from, to } = this.range;
    // A selection ending at a paragraph's start doesn't take that paragraph in.
    const last = to > from && to === this.model.paragraphStart(to) ? to - 1 : to;
    return this.model.paragraphEnds(from, last);
  }

  #paragraphOp(mark: number, sm: StyleMap): Mutation {
    return { ty: 'as', st: 'paragraph', si: mark, ei: mark, sm };
  }

  // -----------------------------------------------------------------------------------------------
  // Clipboard

  /** The selection as mutations that insert it at index 0 (for the clipboard). */
  copySelection(): Mutation[] {
    const { from, to } = this.range;
    return from < to ? this.model.copy(from, to - 1, 0) : [];
  }

  /**
   * Pastes a slice (mutations inserting it at index 0, as copySelection gives) at the selection,
   * replacing it, as one change.
   */
  insertSlice(slice: readonly Mutation[]) {
    const insert = slice[0];
    if (insert?.ty !== 'is') return;
    const ops = this.#deleteSelection();
    const at = this.#selection.focus - this.#deletedBefore(ops);
    for (const op of slice) {
      if (op.ty === 'is') ops.push({ ...op, ibi: op.ibi + at });
      else if (op.ty === 'as') ops.push({ ...op, si: op.si + at, ei: op.ei + at });
    }
    this.#commit(ops, { focus: at + insert.s.length });
  }

  /**
   * Pastes plain text (Paste without formatting, or text from elsewhere): formatted as typing
   * would be, with each line a paragraph like the one it's pasted into.
   */
  insertPlainText(text: string) {
    const normalized = text
      .replace(/\r\n?/g, '\n')
      .replace(/[\v\f]/g, '')
      .replaceAll(SECTION_START, '');
    if (!normalized) return;
    const ops = this.#deleteSelection();
    const at = this.#selection.focus - this.#deletedBefore(ops);
    const model = this.#preview(ops);
    const style = this.#typingStyle(at, ops);
    const paragraph = toStyleMap(model.paragraphStyleAt(at));
    ops.push({ ty: 'is', ibi: at, s: normalized });
    if (Object.keys(style).length > 0) {
      ops.push({ ty: 'as', st: 'text', si: at, ei: at + normalized.length - 1, sm: style });
    }
    if (Object.keys(paragraph).length > 0) {
      for (let i = normalized.indexOf('\n'); i !== -1; i = normalized.indexOf('\n', i + 1)) {
        ops.push(this.#paragraphOp(at + i, paragraph));
      }
    }
    this.#commit(ops, { focus: at + normalized.length });
  }

  // -----------------------------------------------------------------------------------------------
  // Undo, changes, others

  undo() {
    this.#step(this.#undo, this.#redo);
  }

  redo() {
    this.#step(this.#redo, this.#undo);
  }

  #step(from: UndoEntry[], to: UndoEntry[]) {
    const entry = from.pop();
    if (!entry) return;
    const selection = this.#selection;
    const inverse = this.model.applyAll(entry.ops);
    to.push({ ops: inverse, selection, typing: false, time: 0 });
    this.#afterChange(entry.ops);
    this.setSelection(entry.selection);
  }

  /** Applies a change made here: kept for undo, handed on to save, and the selection set after it. */
  #commit(
    ops: Mutation[],
    selection: Partial<Selection> & { focus: number },
    options: { typing?: boolean } = {},
  ) {
    if (ops.length === 0) {
      this.setSelection(selection);
      return;
    }
    const before = this.#selection;
    const pending = this.#pending;
    const inverse = this.model.applyAll(ops);
    const now = Date.now();
    const top = this.#undo.at(-1);
    if (options.typing && top?.typing && now - top.time < UNDO_MERGE_MS) {
      top.ops = [...inverse, ...top.ops];
      top.time = now;
    } else {
      this.#undo.push({ ops: inverse, selection: before, typing: !!options.typing, time: now });
    }
    this.#redo = [];
    this.#afterChange(ops);
    this.setSelection(selection);
    // Formatting picked for typing lasts while typing goes on.
    if (options.typing) this.#pending = pending;
  }

  /** After a change here: others' selections move with it, and it goes to be saved. */
  #afterChange(ops: Mutation[]) {
    for (const op of ops) {
      this.#collaborators = this.#collaborators.map((c) => ({
        ...c,
        anchor: transformPosition(c.anchor, op),
        focus: transformPosition(c.focus, op),
      }));
    }
    this.onOps?.(ops);
  }

  /**
   * Applies someone else's change (already transformed past this session's unsaved ones). The
   * selection, the undo history (as Docs rebases it, §10) and others' selections follow it,
   * except the author's, who sent theirs after making it.
   */
  applyRemote(ops: readonly Mutation[], authorSessionId: string) {
    let { anchor, focus } = this.#selection;
    for (const op of ops) {
      this.model.apply(op);
      anchor = transformPosition(anchor, op);
      focus = transformPosition(focus, op);
      this.#collaborators = this.#collaborators.map((c) =>
        c.sessionId === authorSessionId
          ? c
          : {
              ...c,
              anchor: transformPosition(c.anchor, op),
              focus: transformPosition(c.focus, op),
            },
      );
    }
    this.#rebaseHistory(this.#undo, ops);
    this.#rebaseHistory(this.#redo, ops);
    const pending = this.#pending;
    this.setSelection({ anchor, focus, atLineEnd: this.#selection.atLineEnd }, { keepGoal: true });
    this.#pending = pending;
  }

  #rebaseHistory(stack: UndoEntry[], ops: readonly Mutation[]) {
    let remote = [...ops];
    for (let i = stack.length - 1; i >= 0 && remote.length > 0; i--) {
      const entry = stack[i];
      const [rebased, remoteBefore] = transformLists(entry.ops, remote, true);
      entry.ops = rebased;
      let { anchor, focus } = entry.selection;
      for (const op of remoteBefore) {
        anchor = transformPosition(anchor, op);
        focus = transformPosition(focus, op);
      }
      entry.selection = { ...entry.selection, anchor, focus };
      remote = remoteBefore;
    }
  }

  /** Where someone else has selected (null: they left). */
  setCollaborator(sessionId: string, selection: Omit<CollaboratorSelection, 'sessionId'> | null) {
    const others = this.#collaborators.filter((c) => c.sessionId !== sessionId);
    const last = this.model.length - 1;
    const clamp = (position: number) => Math.max(1, Math.min(last, position));
    this.#collaborators = selection
      ? [
          ...others,
          {
            sessionId,
            ...selection,
            anchor: clamp(selection.anchor),
            focus: clamp(selection.focus),
          },
        ]
      : others;
    this.#changed();
  }

  #changed() {
    this.#state = null;
    for (const listener of this.#listeners) listener();
  }

  // -----------------------------------------------------------------------------------------------

  /** The formatting at the selection: of its first character's paragraph, and all its text. */
  #format(): FormatState {
    const model = this.model;
    const { from, to } = this.range;
    const paragraph = resolveParagraph(model.paragraphStyleAt(from));
    const styles: ResolvedTextStyle[] = [];
    if (from === to) {
      const at = from > model.paragraphStart(from) ? from - 1 : from;
      const style = applyStyleMap(model.textStyleAt(at), this.#pending ?? {});
      styles.push(resolveText(style, paragraph.namedStyle));
    } else {
      const ends = model.paragraphEnds(from, to - 1);
      let scanned = 0;
      for (const end of ends) {
        const named = resolveParagraph(model.paragraphStyleAt(end)).namedStyle;
        const start = Math.max(from, model.paragraphStart(end));
        for (let i = start; i < Math.min(to, end) && scanned < FORMAT_SCAN_LIMIT; i++, scanned++) {
          styles.push(resolveText(model.textStyleAt(i), named));
        }
        // An empty paragraph's mark stands for its text.
        if (start === end && styles.length === 0) {
          styles.push(resolveText(model.textStyleAt(end), named));
        }
      }
      if (styles.length === 0)
        styles.push(resolveText(model.textStyleAt(from), paragraph.namedStyle));
    }
    const first = styles[0];
    const all = (key: TextToggle) => styles.every((style) => style[key]);
    const same = <K extends keyof ResolvedTextStyle>(key: K) =>
      styles.every((style) => style[key] === first[key]) ? first[key] : null;
    const named = new Set(
      this.#selectedParagraphs().map(
        (end) => resolveParagraph(model.paragraphStyleAt(end)).namedStyle,
      ),
    );
    return {
      bold: all('bold'),
      italic: all('italic'),
      underline: all('underline'),
      strikethrough: all('strikethrough'),
      verticalAlign: same('verticalAlign'),
      fontSize: same('fontSize'),
      fontFamily: same('fontFamily'),
      color: first.color,
      background: first.background,
      namedStyle: named.size === 1 ? [...named][0] : null,
      align: paragraph.align,
      list: paragraph.list,
      lineSpacing: paragraph.lineSpacing,
      spaceBefore: paragraph.spaceBefore,
      spaceAfter: paragraph.spaceAfter,
      indentStart: paragraph.indentStart,
      indentFirstLine: paragraph.indentFirstLine,
      indentEnd: paragraph.indentEnd,
    };
  }
}

/** Takes a paragraph out of its list. */
const LIST_OFF: StyleMap = { list: null, listLevel: null, listId: null, checked: null };
