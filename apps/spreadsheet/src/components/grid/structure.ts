import type { Axis, Edit } from './model.ts';
import type { CellRange } from './selection.ts';

/** Rows or columns inserted, deleted or moved (as one undoable edit). */
export type StructureChange = (
  | { kind: 'insert'; index: number; count: number }
  | { kind: 'delete'; index: number; count: number }
  /** Lines `[from, from + count)` move so that they start at `to` in the new order. */
  | { kind: 'move'; from: number; count: number; to: number }
) & {
  axis: Axis;
  /**
   * What deleted lines held (cells, formats, sizes, hidden flags), in coordinates before the
   * change: cleared before the lines go, and restored after an undo brings them back.
   */
  cleared?: Edit;
};

/**
 * Where a line ends up (`null`: deleted). Increasing, except at `breaks`: the first and last lines
 * of each stretch that moves as one (for a move).
 */
export type LineMap = ((line: number) => number | null) & { breaks?: readonly number[] };

/** Where each line ends up after a change (`null`: deleted). */
export function lineMap(change: StructureChange): LineMap {
  switch (change.kind) {
    case 'insert': {
      const { index, count } = change;
      return (line) => (line >= index ? line + count : line);
    }
    case 'delete': {
      const { index, count } = change;
      return (line) => (line < index ? line : line < index + count ? null : line - count);
    }
    case 'move': {
      const { from, count, to } = change;
      const map: LineMap = (line) => {
        if (line >= from && line < from + count) return to + (line - from);
        if (to > from && line >= from + count && line < to + count) return line - count;
        if (to < from && line >= to && line < from) return line + count;
        return line;
      };
      // The moved lines, and the lines they jump over.
      const [skipStart, skipEnd] = to > from ? [from + count, to + count - 1] : [to, from - 1];
      map.breaks = [from, from + count - 1, skipStart, skipEnd];
      return map;
    }
  }
}

/** The change that undoes `change` (without its cleared contents). */
export function inverseChange(change: StructureChange): StructureChange {
  switch (change.kind) {
    case 'insert':
      return { kind: 'delete', axis: change.axis, index: change.index, count: change.count };
    case 'delete':
      return { kind: 'insert', axis: change.axis, index: change.index, count: change.count };
    case 'move':
      return {
        kind: 'move',
        axis: change.axis,
        from: change.to,
        count: change.count,
        to: change.from,
      };
  }
}

/**
 * Where the lines `[start, end]` end up: from the first to the last surviving line's new place, or
 * `null` if none survive. (A range keeps the part of it that isn't deleted, and grows when lines
 * are inserted inside it.)
 */
export function mapSpan(map: LineMap, start: number, end: number): [number, number] | null {
  let first: number | null = null;
  for (let line = start; line <= end && first === null; line++) first = map(line);
  let last: number | null = null;
  for (let line = end; line >= start && last === null; line--) last = map(line);
  if (first === null || last === null) return null;
  // Between breaks lines keep their order, so the extremes are at the ends or the breaks.
  const ends = [first, last];
  for (const line of map.breaks ?? []) {
    const to = line >= start && line <= end ? map(line) : null;
    if (to !== null) ends.push(to);
  }
  return [Math.min(...ends), Math.max(...ends)];
}

/** A range after a change along `axis`, or `null` if all of it was deleted. */
export function mapRange(range: CellRange, axis: Axis, map: LineMap): CellRange | null {
  const [start, end] = axis === 'rows' ? [range.top, range.bottom] : [range.left, range.right];
  const span = mapSpan(map, start, end);
  if (!span) return null;
  return axis === 'rows'
    ? { ...range, top: span[0], bottom: span[1] }
    : { ...range, left: span[0], right: span[1] };
}

/** Moves a row → value (or column → value) map's keys in place; deleted lines' entries go. */
export function remapKeys<T>(map: Map<number, T>, lines: LineMap) {
  const entries = [...map];
  map.clear();
  for (const [line, value] of entries) {
    const to = lines(line);
    if (to !== null) map.set(to, value);
  }
}

export function remapSet(set: Set<number>, lines: LineMap) {
  const values = [...set];
  set.clear();
  for (const line of values) {
    const to = lines(line);
    if (to !== null) set.add(to);
  }
}
