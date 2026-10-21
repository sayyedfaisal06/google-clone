import type { SheetModel } from './model.ts';
import type { CellRange } from './selection.ts';

export type ChartType = 'column' | 'bar' | 'line' | 'area' | 'pie' | 'scatter';

/** A chart over the grid (Insert > Chart), drawn from a range of the sheet. */
export interface SheetChart {
  id: number;
  type: ChartType;
  /** The data: series in columns; the first column labels them (or is x for scatter charts). */
  range: CellRange;
  /** The first row names the series. */
  headers: boolean;
  title: string;
  /** Where its top-left corner is: a cell and a distance into it, so it moves with the cell. */
  anchor: { row: number; col: number; dx: number; dy: number };
  width: number;
  height: number;
}

export interface ChartSeries {
  name: string;
  values: (number | null)[];
}

/** A chart's labels and series, read from its range (text and blanks count as missing values). */
export function chartData(
  model: SheetModel,
  chart: SheetChart,
): {
  labels: string[];
  series: ChartSeries[];
} {
  const { range, headers } = chart;
  const firstRow = headers ? range.top + 1 : range.top;
  const hasLabels = range.right > range.left;
  const firstSeries = hasLabels ? range.left + 1 : range.left;
  const labels: string[] = [];
  for (let row = firstRow; row <= range.bottom; row++) {
    if (model.isRowHidden(row)) continue;
    labels.push(hasLabels ? (model.getDisplay(row, range.left)?.text ?? '') : String(row + 1));
  }
  const series: ChartSeries[] = [];
  for (let col = firstSeries; col <= range.right; col++) {
    const values: (number | null)[] = [];
    for (let row = firstRow; row <= range.bottom; row++) {
      if (model.isRowHidden(row)) continue;
      const value = model.getValue(row, col);
      values.push(typeof value === 'number' ? value : null);
    }
    series.push({
      name: headers
        ? (model.getDisplay(range.top, col)?.text ?? '')
        : `Series ${series.length + 1}`,
      values,
    });
  }
  return { labels, series };
}

/** Sheets' chart colours, in order. */
export const CHART_COLORS = [
  '#4285f4',
  '#ea4335',
  '#fbbc04',
  '#34a853',
  '#ff6d01',
  '#46bdc6',
  '#7baaf7',
  '#f07b72',
  '#fcd04f',
  '#71c287',
];
