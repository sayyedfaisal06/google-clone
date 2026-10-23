import {
  mapCharts,
  mapConditionalFormats,
  mapFilter,
  mapFrozen,
  mapMerges,
  mapValidations,
} from './commands.ts';
import { remapFormula, renameSheetReferences } from './formula/references.ts';
import type { InputJson } from './model.ts';
import { lineMap, mapRange, mapSpan } from './structure.ts';
import type { StructureChange } from './structure.ts';
import type { WireOp } from './wire.ts';

/**
 * This session's unsaved changes (bundles of ops, in order) rewritten to apply after `remote`, a
 * change someone else saved first, so they still do what was meant: positions follow rows and
 * columns that were inserted, deleted or moved, formulas follow them and renamed sheets, and
 * changes to deleted sheets go. Values aren't merged: where both set the same thing, ours (saved
 * later) wins. `names`: each sheet's name (by gid) before `remote`. Empty bundles are dropped.
 */
export function rebase(
  bundles: readonly WireOp[][],
  remote: WireOp,
  names: ReadonlyMap<number, string>,
): WireOp[][] {
  if (remote.t === 'restore') return [];
  const current = new Map(names);
  // Sheets the remote change deleted (existing ones it leaves out).
  const deleted = new Set(
    remote.t === 'sheets' ? [...names.keys()].filter((gid) => !remote.v.order.includes(gid)) : [],
  );
  if (remote.t === 'rename') current.set(remote.s, remote.v);
  // The remote change as it would apply after the ops rebased so far (for a structure change).
  let other: WireOp | null = remote;
  const result: WireOp[][] = [];
  for (const bundle of bundles) {
    const rebased: WireOp[] = [];
    for (const op of bundle) {
      if (other === null || op.t === 'restore') {
        // A restore replaces everything, so nothing before it matters to what follows.
        other = null;
        rebased.push(op);
        continue;
      }
      const next = rebaseOp(op, other, current, names, deleted);
      if (next) rebased.push(next);
      if (other.t === 'structure' && op.t === 'structure' && sameLines(op, other)) {
        const change = transformStructure(other.v, op.v, true);
        other = change && { ...other, v: change };
      }
      if (op.t === 'rename') current.set(op.s, op.v);
      if (op.t === 'sheets') for (const sheet of op.v.added) current.set(sheet.gid, sheet.name);
    }
    if (rebased.length > 0) result.push(rebased);
  }
  return result;
}

function sameLines(
  a: Extract<WireOp, { t: 'structure' }>,
  b: Extract<WireOp, { t: 'structure' }>,
): boolean {
  return a.s === b.s && a.v.axis === b.v.axis;
}

/** One op after `remote`; `null` when nothing is left of it. */
function rebaseOp(
  op: WireOp,
  remote: WireOp,
  names: ReadonlyMap<number, string>,
  before: ReadonlyMap<number, string>,
  deleted: ReadonlySet<number>,
): WireOp | null {
  if ('s' in op && deleted.has(op.s)) return null;
  switch (remote.t) {
    case 'structure':
      return restructureOp(op, remote.s, remote.v, names);
    case 'sheets':
      if (op.t === 'cells') {
        // References to deleted sheets break, as the remote change did to the formulas it knew.
        let v = op.v;
        for (const gid of deleted)
          v = mapFormulas(v, (text) => renameSheetReferences(text, before.get(gid) ?? '', null));
        return { ...op, v };
      }
      if (op.t === 'names') {
        return { ...op, v: op.v.filter((named) => !deleted.has(named.sheet)) };
      }
      if (op.t === 'sheets') {
        // Keep sheets the remote change added, after the sheet before them in its order.
        const order = op.v.order.filter((gid) => !deleted.has(gid));
        for (const { gid } of remote.v.added) {
          if (order.includes(gid)) continue;
          const at = remote.v.order.indexOf(gid);
          const previous = remote.v.order.slice(0, at).findLast((g) => order.includes(g));
          order.splice(previous === undefined ? 0 : order.indexOf(previous) + 1, 0, gid);
        }
        return { ...op, v: { ...op.v, order } };
      }
      return op;
    case 'rename': {
      const from = before.get(remote.s);
      if (op.t !== 'cells' || from === undefined) return op;
      return { ...op, v: mapFormulas(op.v, (text) => renameSheetReferences(text, from, remote.v)) };
    }
    default:
      return op;
  }
}

/** An op after rows or columns of sheet `gid` were inserted, deleted or moved. */
function restructureOp(
  op: WireOp,
  gid: number,
  change: StructureChange,
  names: ReadonlyMap<number, string>,
): WireOp | null {
  const { axis } = change;
  const map = lineMap(change);
  const target = names.get(gid) ?? '';
  // A cell's new place, or null if it was deleted.
  const cell = (row: number, col: number): [number, number] | null => {
    const moved = map(axis === 'rows' ? row : col);
    if (moved === null) return null;
    return axis === 'rows' ? [moved, col] : [row, moved];
  };
  const cells = <T>(entries: [number, number, T][]) =>
    entries.flatMap(([row, col, value]): [number, number, T][] => {
      const at = cell(row, col);
      return at ? [[at[0], at[1], value]] : [];
    });
  const orNull = <T extends WireOp>(next: T, count: number) => (count > 0 ? next : null);

  if (op.t === 'cells') {
    const own = names.get(op.s) ?? '';
    const remapped = mapFormulas(op.v, (text) => remapFormula(text, own, target, axis, map));
    const v = op.s === gid ? cells(remapped) : remapped;
    return orNull({ ...op, v }, v.length);
  }
  if (op.t === 'names') {
    return {
      ...op,
      v: op.v.flatMap((named) => {
        if (named.sheet !== gid) return [named];
        const range = mapRange(named.range, axis, map);
        return range ? [{ ...named, range }] : [];
      }),
    };
  }
  if (!('s' in op) || op.s !== gid) return op;
  switch (op.t) {
    case 'formats':
    case 'notes':
    case 'threads': {
      const v = cells<unknown>(op.v);
      return orNull({ ...op, v } as typeof op, v.length);
    }
    case 'sizes':
    case 'hidden': {
      if (op.axis !== axis) return op;
      const v = op.v.flatMap(([index, value]) => {
        const to = map(index);
        return to === null ? [] : [[to, value]];
      });
      return orNull({ ...op, v } as typeof op, v.length);
    }
    case 'merges':
      return { ...op, v: mapMerges(op.v, change) };
    case 'cf':
      return { ...op, v: mapConditionalFormats(op.v, change, target) };
    case 'validations':
      return { ...op, v: mapValidations(op.v, change) };
    case 'charts':
      return { ...op, v: mapCharts(op.v, change) };
    case 'filter':
      return { ...op, v: mapFilter(op.v, change) };
    case 'frozen':
      return { ...op, v: mapFrozen(op.v, change) };
    case 'structure': {
      if (op.v.axis !== axis) return op;
      const v = transformStructure(op.v, change, false);
      return v && { ...op, v };
    }
    case 'comment': {
      const at = cell(op.row, op.col);
      return at && { ...op, row: at[0], col: at[1] };
    }
    default:
      return op;
  }
}

/**
 * Change `a` rewritten to apply after `b` (both along the same axis), or `null` when nothing is
 * left of it. Lines inserted at the same place go in server order: `aFirst` says `a` came first.
 */
function transformStructure(
  a: StructureChange,
  b: StructureChange,
  aFirst: boolean,
): StructureChange | null {
  const map = lineMap(b);
  switch (a.kind) {
    case 'insert': {
      let index: number;
      if (b.kind === 'insert') {
        index = a.index > b.index || (a.index === b.index && !aFirst) ? a.index + b.count : a.index;
      } else if (b.kind === 'delete') {
        index =
          a.index <= b.index ? a.index : a.index >= b.index + b.count ? a.index - b.count : b.index;
      } else {
        index = map(a.index) ?? a.index;
      }
      return { ...a, index };
    }
    case 'delete': {
      const span = mapSpan(map, a.index, a.index + a.count - 1);
      return span && { ...a, index: span[0], count: span[1] - span[0] + 1 };
    }
    case 'move': {
      const span = mapSpan(map, a.from, a.from + a.count - 1);
      if (!span) return null;
      return {
        ...a,
        from: span[0],
        count: span[1] - span[0] + 1,
        to: Math.max(0, map(a.to) ?? a.to),
      };
    }
  }
}

/** Cell values with each formula's text rewritten. */
function mapFormulas(
  entries: [number, number, InputJson][],
  rewrite: (text: string) => string,
): [number, number, InputJson][] {
  return entries.map(([row, col, input]) =>
    input !== null && typeof input === 'object'
      ? [row, col, { f: rewrite(input.f) }]
      : [row, col, input],
  );
}
