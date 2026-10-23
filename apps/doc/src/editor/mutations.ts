import type { StyleMap, StyleType } from './styles.ts';

/**
 * A change to a document, in Docs' wire format (docs/GOOGLE_DOCS_EDITOR_INTERNALS.md §8): the same
 * small JSON objects are applied locally, saved, sent to everyone else, undone, and replayed to load
 * a document. Indexes are into the document's string; ranges include both ends.
 *
 * - `is`: insert `s` before index `ibi`. The new characters have no formatting and new paragraph
 *   marks no paragraph style: an `as` after it in the same bundle gives them theirs. (So what an
 *   insert does never depends on its neighbours, which other people may be changing.)
 * - `ds`: delete `si`…`ei`.
 * - `as`: apply style map `sm` of type `st` to `si`…`ei` (a paragraph style applies to the paragraph
 *   marks in the range, the document style to the section start, `0`…`0`).
 */
export type Mutation =
  | { ty: 'is'; ibi: number; s: string }
  | { ty: 'ds'; si: number; ei: number }
  | { ty: 'as'; st: StyleType; si: number; ei: number; sm: StyleMap };

export type InsertMutation = Extract<Mutation, { ty: 'is' }>;
export type DeleteMutation = Extract<Mutation, { ty: 'ds' }>;
export type StyleMutation = Extract<Mutation, { ty: 'as' }>;

/** The model's structure characters (Docs keeps structure in the text itself, §7.1). */
export const SECTION_START = '\u0003';
export const PARAGRAPH_END = '\n';
/** Shift+Enter. */
export const LINE_BREAK = '\v';
/** Insert > Break > Page break. */
export const PAGE_BREAK = '\f';

/** A document's contents as mutations that build it from empty (Docs' model chunks, §3.2). */
export interface DocumentSnapshot {
  chunk: Mutation[];
}
