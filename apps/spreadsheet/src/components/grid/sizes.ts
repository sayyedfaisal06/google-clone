/**
 * Row heights or column widths along one axis.
 *
 * Every item has `defaultSize` unless overridden; a size of 0 hides it. Offsets are the default pitch plus a prefix sum
 * over the sorted overrides, so lookups are O(log n) without per-item arrays, even for huge sheets.
 */
export class AxisSizes {
  readonly count: number;
  readonly total: number;
  readonly #defaultSize: number;
  readonly #overrides: ReadonlyMap<number, number>;
  readonly #overrideIndices: number[];
  /** `#deltaPrefix[k]` is the sum of `size - defaultSize` over the first `k` overrides. */
  readonly #deltaPrefix: number[];

  constructor(count: number, defaultSize: number, overrides?: ReadonlyMap<number, number>) {
    const valid = [...(overrides ?? [])]
      .filter(
        ([index, size]) => Number.isInteger(index) && index >= 0 && index < count && size >= 0,
      )
      .sort(([a], [b]) => a - b);

    this.count = count;
    this.#defaultSize = defaultSize;
    this.#overrides = new Map(valid);
    this.#overrideIndices = valid.map(([index]) => index);
    this.#deltaPrefix = [0];
    let sum = 0;
    for (const [, size] of valid) {
      sum += size - defaultSize;
      this.#deltaPrefix.push(sum);
    }
    this.total = this.offset(count);
  }

  size(index: number): number {
    return this.#overrides.get(index) ?? this.#defaultSize;
  }

  /** Start of item `index`. `offset(count)` is the total size. */
  offset(index: number): number {
    return index * this.#defaultSize + this.#deltaPrefix[lowerBound(this.#overrideIndices, index)];
  }

  /** Index of the item containing `offset`, clamped to `[0, count - 1]`. */
  indexAt(offset: number): number {
    let low = 0;
    let high = this.count - 1;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (this.offset(mid) <= offset) {
        low = mid;
      } else {
        high = mid - 1;
      }
    }
    return Math.max(0, low);
  }
}

/** First position in `sorted` whose value is >= `value`. */
function lowerBound(sorted: readonly number[], value: number): number {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (sorted[mid] < value) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }
  return low;
}
