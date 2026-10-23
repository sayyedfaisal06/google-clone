import { describe, expect, it } from 'vitest';

import { parseTsv, toHtml, toTsv } from './clipboard.ts';
import {
  adjustDecimals,
  clearEdit,
  fillDownTarget,
  fillEdit,
  formatEdit,
  hideRowsEdit,
  mergeEdit,
  pasteEdit,
  unmergeEdit,
} from './commands.ts';
import type { Formula } from './formula/formula.ts';
import type { SheetModel } from './model.ts';
import { dataEdge, dataRegion, moveCell } from './navigation.ts';
import { addRange, expandToMerges, subtractCell } from './selection.ts';
import { cell, range, shown, type, valueAt } from './testing.ts';
import { Workbook } from './workbook.ts';

function sheet() {
  return new Workbook().sheets[0];
}

function apply(s: SheetModel, edit: ReturnType<typeof clearEdit>) {
  if (edit) s.apply(edit);
}

describe('fill', () => {
  it('fills series, shifts formulas and copies formats; undo reverts it in one step', () => {
    const s = sheet();
    type(s, 'A1', '1');
    type(s, 'A2', '2');
    type(s, 'B1', '=A1*10');
    type(s, 'C1', '$3');
    apply(s, fillEdit(s, range('A1:A2'), range('A1:A5'), false));
    expect([3, 4, 5].map((n) => valueAt(s, `A${n}`))).toEqual([3, 4, 5]);
    apply(s, fillEdit(s, range('B1:C1'), range('B1:C3'), false));
    expect(valueAt(s, 'B3')).toBe(30);
    expect((s.getInput(2, 1) as Formula).text).toBe('=A3*10');
    expect(shown(s, 'C3')).toBe('$3.00');
    s.undo();
    expect(s.isEmpty(2, 1)).toBe(true);
    expect(valueAt(s, 'A5')).toBe(5);
  });

  it('fills left and up, and skips hidden rows', () => {
    const s = sheet();
    type(s, 'C1', 'Q5');
    apply(s, fillEdit(s, range('C1'), range('A1:C1'), false));
    expect([shown(s, 'B1'), shown(s, 'A1')]).toEqual(['Q4', 'Q3']);
    type(s, 'A10', '1');
    apply(s, hideRowsEdit(s, [10], true));
    apply(s, fillEdit(s, range('A10'), range('A10:A13'), true));
    expect(s.isEmpty(10, 0)).toBe(true);
    expect([valueAt(s, 'A12'), valueAt(s, 'A13')]).toEqual([2, 3]);
  });

  it('double-click fills down to the end of the neighbouring data', () => {
    const s = sheet();
    for (let row = 1; row <= 6; row++) type(s, `A${row}`, String(row));
    type(s, 'B1', 'x');
    expect(fillDownTarget(s, range('B1'))).toEqual(range('B1:B6'));
    type(s, 'B4', 'stop');
    expect(fillDownTarget(s, range('B1'))).toEqual(range('B1:B3'));
  });
});

describe('paste', () => {
  it('tiles, shifts formulas from our own copy, and completes a cut', () => {
    const s = sheet();
    type(s, 'A1', '=B1+1');
    const copy = {
      rows: 1,
      cols: 1,
      input: () => s.getInput(0, 0),
      format: () => undefined,
      origin: cell('A1'),
    };
    const { edit, target } = pasteEdit(s, range('C3:C4'), copy);
    apply(s, edit);
    expect(target).toEqual(range('C3:C4'));
    expect((s.getInput(3, 2) as Formula).text).toBe('=D4+1');

    const cut = { ...copy, cutRange: range('A1') };
    apply(s, pasteEdit(s, range('E1'), cut).edit);
    expect((s.getInput(0, 4) as Formula).text).toBe('=B1+1');
    expect(s.isEmpty(0, 0)).toBe(true);
  });
});

describe('merge, hide and format', () => {
  it('merges keeping the top-left value, and unmerges', () => {
    const s = sheet();
    type(s, 'B2', 'keep');
    type(s, 'C3', 'lost');
    apply(s, mergeEdit(s, range('B2:C3')));
    expect(s.merges).toEqual([range('B2:C3')]);
    expect(s.isEmpty(2, 2)).toBe(true);
    expect(s.mergeAt(2, 2)).toEqual(range('B2:C3'));
    apply(s, unmergeEdit(s, [range('C3')]));
    expect(s.merges).toEqual([]);
    s.undo();
    s.undo();
    expect(shown(s, 'C3')).toBe('lost');
  });

  it('hides rows (height 0) and restores them', () => {
    const s = sheet();
    apply(s, hideRowsEdit(s, [2, 3], true));
    expect(s.rows.size(2)).toBe(0);
    expect(s.rows.offset(4)).toBe(2 * 21);
    apply(s, hideRowsEdit(s, [2, 3], false));
    expect(s.rows.size(2)).toBe(21);
  });

  it('formats cells and changes decimals', () => {
    const s = sheet();
    type(s, 'A1', '1234.5');
    apply(
      s,
      formatEdit(s, [range('A1')], () => ({ type: 'currency' })),
    );
    expect(shown(s, 'A1')).toBe('$1,234.50');
    apply(
      s,
      formatEdit(s, [range('A1')], (f, row, col) => adjustDecimals(f, s.getValue(row, col), 1)),
    );
    expect(shown(s, 'A1')).toBe('$1,234.500');
    type(s, 'A2', '0.25');
    apply(
      s,
      formatEdit(s, [range('A2')], (f, row, col) => adjustDecimals(f, s.getValue(row, col), 1)),
    );
    expect(shown(s, 'A2')).toBe('0.250');
  });

  it('clears a range', () => {
    const s = sheet();
    type(s, 'A1', '1');
    type(s, 'B2', '2');
    apply(s, clearEdit(s, [range('A1:B2')], range('A1:B2')));
    expect([s.isEmpty(0, 0), s.isEmpty(1, 1)]).toEqual([true, true]);
  });
});

describe('navigation and selection', () => {
  it('skips hidden rows and steps over merged cells', () => {
    const s = sheet();
    apply(s, hideRowsEdit(s, [3, 4], true));
    apply(s, mergeEdit(s, range('B7:D8')));
    const ctx = {
      rowCount: s.rowCount,
      columnCount: s.columnCount,
      isEmpty: (r: number, c: number) => s.isEmpty(r, c),
      isHidden: (r: number) => s.isRowHidden(r),
      mergeAt: (r: number, c: number) => s.mergeAt(r, c),
    };
    expect(moveCell(cell('A3'), 1, 0, ctx)).toEqual(cell('A6'));
    expect(moveCell(cell('A7'), 0, 1, ctx)).toEqual(cell('B7'));
    expect(moveCell(cell('B7'), 0, 1, ctx)).toEqual(cell('E7'));
    expect(moveCell(cell('B7'), 1, 0, ctx)).toEqual(cell('B9'));
    type(s, 'F1', 'a');
    type(s, 'F2', 'b');
    type(s, 'F9', 'c');
    expect(dataEdge(cell('F1'), 1, 0, ctx)).toEqual(cell('F2'));
    expect(dataEdge(cell('F2'), 1, 0, ctx)).toEqual(cell('F9'));
    expect(dataRegion(cell('F1'), ctx)).toEqual(range('F1:F2'));
  });

  it('expands to merges, splits ranges and re-joins cells', () => {
    expect(expandToMerges(range('A7:B7'), [range('B7:D8')])).toEqual(range('A7:D8'));
    const pieces = subtractCell(range('B7:D9'), cell('C8'));
    expect(pieces).toEqual([range('B7:D7'), range('B8'), range('D8'), range('B9:D9')]);
    expect(addRange(pieces, range('C8'))).toEqual([range('B7:D7'), range('B9:D9'), range('B8:D8')]);
  });
});

describe('clipboard text', () => {
  it('writes and reads TSV with quoting', () => {
    const rows = [
      ['a', 'b\tc'],
      ['say "hi"', 'line\nbreak'],
    ];
    const text = toTsv(rows);
    expect(text).toBe('a\t"b\tc"\n"say ""hi"""\t"line\nbreak"');
    expect(parseTsv(text)).toEqual(rows);
    expect(parseTsv('1\t2\r\n3\r\n')).toEqual([['1', '2'], ['3']]);
    expect(toHtml([['<b>']])).toBe('<table><tbody><tr><td>&lt;b&gt;</td></tr></tbody></table>');
  });
});
