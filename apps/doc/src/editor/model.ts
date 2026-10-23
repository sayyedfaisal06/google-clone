import { PARAGRAPH_END, SECTION_START } from './mutations.ts';
import type { DocumentSnapshot, Mutation } from './mutations.ts';
import {
  applyStyleMap,
  EMPTY_DOCUMENT,
  EMPTY_PARAGRAPH,
  EMPTY_TEXT,
  pick,
  sameMap,
  toStyleMap,
} from './styles.ts';
import type { DocumentStyle, ParagraphStyle, StyleMap, TextStyle } from './styles.ts';

/** Arrays this long or longer are joined with concat rather than spread into splice's arguments. */
const SPREAD_LIMIT = 10_000;

function insertInto<T>(array: T[], index: number, items: T[]): T[] {
  if (items.length < SPREAD_LIMIT) {
    array.splice(index, 0, ...items);
    return array;
  }
  return array.slice(0, index).concat(items, array.slice(index));
}

/**
 * A document, as Docs models one (docs/GOOGLE_DOCS_EDITOR_INTERNALS.md §7): one string, where
 * index 0 is the section start (`\u0003`), each paragraph ends with `\n` and the last character is
 * the last paragraph's `\n` (so an empty document is `"\u0003\n"` and text starts at index 1), with
 * a text style for every character, a paragraph style for every `\n`, and a document style (the
 * page's margins) on the section start.
 *
 * It changes only through mutations (mutations.ts). Applying one returns the mutations that take it
 * back, worked out before it's applied, as Docs' undo does (§10).
 */
export class DocModel {
  #text = `${SECTION_START}${PARAGRAPH_END}`;
  #textStyles: Readonly<TextStyle>[] = [EMPTY_TEXT, EMPTY_TEXT];
  /** Set at each `\n`, null elsewhere. */
  #paragraphStyles: (Readonly<ParagraphStyle> | null)[] = [null, EMPTY_PARAGRAPH];
  #documentStyle: Readonly<DocumentStyle> = EMPTY_DOCUMENT;
  /** Goes up with every change (for caches of what's laid out). */
  version = 0;

  static fromSnapshot(snapshot: DocumentSnapshot): DocModel {
    const model = new DocModel();
    for (const mutation of snapshot.chunk) model.apply(mutation);
    return model;
  }

  get text(): string {
    return this.#text;
  }

  get length(): number {
    return this.#text.length;
  }

  get documentStyle(): Readonly<DocumentStyle> {
    return this.#documentStyle;
  }

  textStyleAt(index: number): Readonly<TextStyle> {
    return this.#textStyles[index] ?? EMPTY_TEXT;
  }

  /** The style of the paragraph that `index` is in (that of its `\n`). */
  paragraphStyleAt(index: number): Readonly<ParagraphStyle> {
    return this.#paragraphStyles[this.paragraphEnd(index)] ?? EMPTY_PARAGRAPH;
  }

  /** Where the paragraph `index` is in starts (after the previous `\n`, or 1). */
  paragraphStart(index: number): number {
    return Math.max(1, this.#text.lastIndexOf(PARAGRAPH_END, index - 1) + 1);
  }

  /** The index of the `\n` that ends the paragraph `index` is in. */
  paragraphEnd(index: number): number {
    const end = this.#text.indexOf(PARAGRAPH_END, Math.max(1, index));
    return end === -1 ? this.#text.length - 1 : end;
  }

  /** The `\n` of every paragraph touching `from`…`to`. */
  paragraphEnds(from: number, to: number): number[] {
    const ends: number[] = [];
    for (let end = this.paragraphEnd(from); ; end = this.paragraphEnd(end + 1)) {
      ends.push(end);
      if (end >= to || end >= this.#text.length - 1) return ends;
    }
  }

  /** Whether a mutation fits this document (others' changes are checked before they're applied). */
  fits(mutation: Mutation): boolean {
    const last = this.#text.length - 1;
    switch (mutation.ty) {
      case 'is':
        return (
          mutation.ibi >= 1 &&
          mutation.ibi <= last &&
          mutation.s.length > 0 &&
          !mutation.s.includes(SECTION_START)
        );
      case 'ds':
        // The section start and the last paragraph's mark stay.
        return mutation.si >= 1 && mutation.si <= mutation.ei && mutation.ei < last;
      case 'as':
        // The document style is on the section start alone.
        if (mutation.st === 'document') return mutation.si === 0 && mutation.ei === 0;
        return mutation.si >= 0 && mutation.si <= mutation.ei && mutation.ei <= last;
    }
  }

  /** Applies a mutation; returns the mutations that undo it, to be applied in order. */
  apply(mutation: Mutation): Mutation[] {
    if (!this.fits(mutation)) {
      console.warn('Skipped a mutation that does not fit the document', mutation);
      return [];
    }
    this.version++;
    switch (mutation.ty) {
      case 'is':
        return this.#insert(mutation.ibi, mutation.s);
      case 'ds':
        return this.#delete(mutation.si, mutation.ei);
      case 'as':
        if (mutation.st === 'text') return this.#styleText(mutation.si, mutation.ei, mutation.sm);
        if (mutation.st === 'paragraph') {
          return this.#styleParagraphs(mutation.si, mutation.ei, mutation.sm);
        }
        return this.#styleDocument(mutation.sm);
    }
  }

  /** Applies mutations in order; returns what undoes them all, in order. */
  applyAll(mutations: readonly Mutation[]): Mutation[] {
    const inverse: Mutation[] = [];
    for (const mutation of mutations) inverse.unshift(...this.apply(mutation));
    return inverse;
  }

  /**
   * The mutations that insert a copy of `from`…`to` at `at`, formatting and all (for undoing a
   * delete, copying and the snapshot).
   */
  copy(from: number, to: number, at: number): Mutation[] {
    const text = this.#text.slice(from, to + 1);
    if (!text) return [];
    const mutations: Mutation[] = [{ ty: 'is', ibi: at, s: text }];
    let runStart = from;
    for (let i = from; i <= to + 1; i++) {
      if (i <= to && this.#textStyles[i] === this.#textStyles[runStart]) continue;
      const style = this.#textStyles[runStart];
      if (style !== EMPTY_TEXT) {
        mutations.push({
          ty: 'as',
          st: 'text',
          si: at + runStart - from,
          ei: at + i - 1 - from,
          sm: toStyleMap(style),
        });
      }
      runStart = i;
    }
    for (let i = from; i <= to; i++) {
      const style = this.#paragraphStyles[i];
      if (style && style !== EMPTY_PARAGRAPH) {
        const index = at + i - from;
        mutations.push({ ty: 'as', st: 'paragraph', si: index, ei: index, sm: toStyleMap(style) });
      }
    }
    return mutations;
  }

  /** The document as mutations that build it from empty. */
  toSnapshot(): DocumentSnapshot {
    const last = this.#text.length - 1;
    const chunk = last > 1 ? this.copy(1, last - 1, 1) : [];
    // The last paragraph's mark is there already, so only its styles go.
    const markText = this.#textStyles[last];
    if (markText !== EMPTY_TEXT) {
      chunk.push({ ty: 'as', st: 'text', si: last, ei: last, sm: toStyleMap(markText) });
    }
    const markParagraph = this.#paragraphStyles[last];
    if (markParagraph && markParagraph !== EMPTY_PARAGRAPH) {
      chunk.push({ ty: 'as', st: 'paragraph', si: last, ei: last, sm: toStyleMap(markParagraph) });
    }
    if (this.#documentStyle !== EMPTY_DOCUMENT) {
      chunk.push({ ty: 'as', st: 'document', si: 0, ei: 0, sm: toStyleMap(this.#documentStyle) });
    }
    return { chunk };
  }

  #insert(index: number, s: string): Mutation[] {
    this.#text = this.#text.slice(0, index) + s + this.#text.slice(index);
    this.#textStyles = insertInto(
      this.#textStyles,
      index,
      Array.from({ length: s.length }, () => EMPTY_TEXT),
    );
    this.#paragraphStyles = insertInto(
      this.#paragraphStyles,
      index,
      Array.from(s, (char) => (char === PARAGRAPH_END ? EMPTY_PARAGRAPH : null)),
    );
    return [{ ty: 'ds', si: index, ei: index + s.length - 1 }];
  }

  #delete(si: number, ei: number): Mutation[] {
    const inverse = this.copy(si, ei, si);
    this.#text = this.#text.slice(0, si) + this.#text.slice(ei + 1);
    this.#textStyles.splice(si, ei - si + 1);
    this.#paragraphStyles.splice(si, ei - si + 1);
    return inverse;
  }

  #styleText(si: number, ei: number, sm: StyleMap): Mutation[] {
    const keys = Object.keys(sm);
    const inverse: Mutation[] = [];
    let runStart = si;
    let runValues: StyleMap | null = null;
    for (let i = si; i <= ei + 1; i++) {
      const values = i <= ei ? pick(this.#textStyles[i], keys) : null;
      if (runValues && (!values || !sameMap(values, runValues))) {
        inverse.push({ ty: 'as', st: 'text', si: runStart, ei: i - 1, sm: runValues });
      }
      if (!runValues || !values || !sameMap(values, runValues)) {
        runStart = i;
        runValues = values;
      }
      if (i <= ei) this.#textStyles[i] = applyStyleMap(this.#textStyles[i], sm);
    }
    return inverse;
  }

  #styleDocument(sm: StyleMap): Mutation[] {
    const inverse = pick(this.#documentStyle, Object.keys(sm));
    this.#documentStyle = applyStyleMap(this.#documentStyle, sm);
    return [{ ty: 'as', st: 'document', si: 0, ei: 0, sm: inverse }];
  }

  #styleParagraphs(si: number, ei: number, sm: StyleMap): Mutation[] {
    const keys = Object.keys(sm);
    const inverse: Mutation[] = [];
    for (let i = this.#text.indexOf(PARAGRAPH_END, si); i !== -1 && i <= ei;) {
      const style = this.#paragraphStyles[i] ?? EMPTY_PARAGRAPH;
      inverse.push({ ty: 'as', st: 'paragraph', si: i, ei: i, sm: pick(style, keys) });
      this.#paragraphStyles[i] = applyStyleMap(style, sm);
      i = this.#text.indexOf(PARAGRAPH_END, i + 1);
    }
    return inverse;
  }
}
