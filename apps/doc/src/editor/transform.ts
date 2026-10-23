import type { Mutation, StyleMutation } from './mutations.ts';

/**
 * Operational transformation on character indexes, as Docs does it
 * (docs/GOOGLE_DOCS_EDITOR_INTERNALS.md §9): two people change the same document at once, each
 * applies their own change first, and each rewrites the other's to apply after it, so both end up
 * with the same document.
 *
 * `transform(a, b, priority)` is `a` rewritten to apply after `b` (both were made on the same
 * document); it may become several mutations (a style split around inserted text) or none (an
 * insert inside text someone deleted). `priority` settles ties: with it, `a`'s insert stays to the
 * left of `b`'s at the same index, and `a`'s style wins where both set the same key. Each session
 * gives its own unsaved changes priority over the saved ones it receives, so a change saved later
 * lands to the left, as in Docs (§9.3).
 */
export function transform(a: Mutation, b: Mutation, priority: boolean): Mutation[] {
  switch (b.ty) {
    case 'is':
      return pastInsert(a, b.ibi, b.s.length, priority);
    case 'ds':
      return pastDelete(a, b.si, b.ei);
    case 'as':
      return a.ty === 'as' ? pastStyle(a, b, priority) : [a];
  }
}

/**
 * `as` rewritten to apply after `bs` and `bs` rewritten to apply after `as` (both lists were made on
 * the same document; each applies in order). `priority` is `as`'s.
 */
export function transformLists(
  as: readonly Mutation[],
  bs: readonly Mutation[],
  priority: boolean,
): [Mutation[], Mutation[]] {
  if (as.length === 0 || bs.length === 0) return [[...as], [...bs]];
  if (as.length > 1) {
    const [first, ...rest] = as;
    const [firstAfter, bsAfterFirst] = transformLists([first], bs, priority);
    const [restAfter, bsAfter] = transformLists(rest, bsAfterFirst, priority);
    return [[...firstAfter, ...restAfter], bsAfter];
  }
  if (bs.length > 1) {
    const [first, ...rest] = bs;
    const [asAfterFirst, firstAfter] = transformLists(as, [first], priority);
    const [asAfter, restAfter] = transformLists(asAfterFirst, rest, priority);
    return [asAfter, [...firstAfter, ...restAfter]];
  }
  return [transform(as[0], bs[0], priority), transform(bs[0], as[0], !priority)];
}

/** Where a caret at `position` (before that character) is after a mutation. */
export function transformPosition(position: number, mutation: Mutation): number {
  switch (mutation.ty) {
    case 'is':
      return mutation.ibi < position ? position + mutation.s.length : position;
    case 'ds':
      if (position <= mutation.si) return position;
      if (position > mutation.ei) return position - (mutation.ei - mutation.si + 1);
      return mutation.si;
    case 'as':
      return position;
  }
}

/** `a` after `length` characters were inserted before `index`. */
function pastInsert(a: Mutation, index: number, length: number, priority: boolean): Mutation[] {
  switch (a.ty) {
    case 'is':
      if (a.ibi < index || (a.ibi === index && priority)) return [a];
      return [{ ...a, ibi: a.ibi + length }];
    case 'ds':
      if (index <= a.si) return [{ ...a, si: a.si + length, ei: a.ei + length }];
      // Text typed inside a range someone deleted goes with it (the insert is dropped, below).
      if (index <= a.ei) return [{ ...a, ei: a.ei + length }];
      return [a];
    case 'as':
      if (index <= a.si) return [{ ...a, si: a.si + length, ei: a.ei + length }];
      // New text has no style of its own until its own `as`, so this style goes around it.
      if (index <= a.ei) {
        return [
          { ...a, ei: index - 1 },
          { ...a, si: index + length, ei: a.ei + length },
        ];
      }
      return [a];
  }
}

/** `a` after `si`…`ei` was deleted. */
function pastDelete(a: Mutation, si: number, ei: number): Mutation[] {
  const length = ei - si + 1;
  if (a.ty === 'is') {
    if (a.ibi <= si) return [a];
    if (a.ibi <= ei) return [];
    return [{ ...a, ibi: a.ibi - length }];
  }
  // What's left of the range: its characters that weren't deleted, which are next to each other
  // once the others are gone.
  const first = a.si < si ? a.si : Math.max(a.si, ei + 1);
  const last = a.ei > ei ? a.ei : Math.min(a.ei, si - 1);
  if (first > last) return [];
  const map = (index: number) => (index < si ? index : index - length);
  return [{ ...a, si: map(first), ei: map(last) }];
}

/** Style `a` after style `b`: where both set a key on the same characters, the one with priority wins. */
function pastStyle(a: StyleMutation, b: StyleMutation, priority: boolean): Mutation[] {
  if (priority || a.st !== b.st || a.ei < b.si || b.ei < a.si) return [a];
  const shared = Object.keys(a.sm).filter((key) => key in b.sm);
  if (shared.length === 0) return [a];
  const overlapStart = Math.max(a.si, b.si);
  const overlapEnd = Math.min(a.ei, b.ei);
  const rest = Object.fromEntries(Object.entries(a.sm).filter(([key]) => !shared.includes(key)));
  const parts: Mutation[] = [];
  if (a.si < overlapStart) parts.push({ ...a, ei: overlapStart - 1 });
  if (Object.keys(rest).length > 0) {
    parts.push({ ...a, si: overlapStart, ei: overlapEnd, sm: rest });
  }
  if (overlapEnd < a.ei) parts.push({ ...a, si: overlapEnd + 1 });
  return parts;
}
