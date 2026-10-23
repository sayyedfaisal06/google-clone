import { describe, expect, it } from 'vitest';

import { fillLine } from './fill.ts';
import type { FillItem } from './fill.ts';

const values = (items: FillItem[]) =>
  items.map((item) => ('value' in item ? item.value : `copy ${item.copyOf}`));

describe('fillLine', () => {
  it('copies a single number, or counts with the modifier', () => {
    expect(values(fillLine([5], false, 3, false, false))).toEqual(['copy 0', 'copy 0', 'copy 0']);
    expect(values(fillLine([5], false, 3, false, true))).toEqual([6, 7, 8]);
  });

  it('continues the trend of several numbers', () => {
    expect(values(fillLine([1, 2], false, 3, false, false))).toEqual([3, 4, 5]);
    expect(values(fillLine([0.1, 0.2], false, 2, false, false))).toEqual([0.3, 0.4]);
    expect(values(fillLine([1, 2], false, 2, true, false))).toEqual([0, -1]);
    expect(values(fillLine([1, 2], false, 3, false, true))).toEqual(['copy 0', 'copy 1', 'copy 0']);
  });

  it('steps a single date by a day', () => {
    expect(values(fillLine([46000], true, 2, false, false))).toEqual([46001, 46002]);
    expect(values(fillLine([46000], true, 2, false, true))).toEqual(['copy 0', 'copy 0']);
  });

  it('counts on text ending in a number, keeping zero padding', () => {
    expect(values(fillLine(['Q1'], false, 2, false, false))).toEqual(['Q2', 'Q3']);
    expect(values(fillLine(['Item 08', 'Item 10'], false, 2, false, false))).toEqual([
      'Item 12',
      'Item 14',
    ]);
    expect(values(fillLine(['Item 1'], false, 3, true, false))).toEqual([
      'Item 0',
      'Item 1',
      'Item 2',
    ]);
  });

  it('continues weekday and month names in the same case', () => {
    expect(values(fillLine(['Mon'], false, 3, false, false))).toEqual(['Tue', 'Wed', 'Thu']);
    expect(values(fillLine(['JANUARY'], false, 2, false, false))).toEqual(['FEBRUARY', 'MARCH']);
    expect(values(fillLine(['dec'], false, 1, false, false))).toEqual(['jan']);
  });

  it('repeats anything else, wrapping in the right order when filling up', () => {
    expect(values(fillLine(['a', 'b'], false, 3, false, false))).toEqual([
      'copy 0',
      'copy 1',
      'copy 0',
    ]);
    expect(values(fillLine(['a', 'b', 'c'], false, 2, true, false))).toEqual(['copy 2', 'copy 1']);
  });
});
