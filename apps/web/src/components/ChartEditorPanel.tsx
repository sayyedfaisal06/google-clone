import type { KeyboardEvent } from 'react';
import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';

import styles from './ConditionalFormatPanel.module.css';
import { addressRange, formatAddress, parseAddress } from './grid/address.ts';
import type { ChartType } from './grid/chart-data.ts';
import type { SheetModel } from './grid/model.ts';
import { useWorkbook } from './grid/workbook-context.ts';

const TYPES: { value: ChartType; label: string }[] = [
  { value: 'column', label: 'Column chart' },
  { value: 'bar', label: 'Bar chart' },
  { value: 'line', label: 'Line chart' },
  { value: 'area', label: 'Area chart' },
  { value: 'pie', label: 'Pie chart' },
  { value: 'scatter', label: 'Scatter chart' },
];

/** Sheets' chart editor side panel: the chart's type, data range, headers and title. */
export function ChartEditorPanel({ sheet }: { sheet: SheetModel }) {
  const { controller } = useWorkbook();
  const subscribe = useCallback((listener: () => void) => sheet.subscribe(listener), [sheet]);
  const charts = useSyncExternalStore(subscribe, () => sheet.charts);
  const chart = charts.find((c) => c.id === controller.chartId);
  const [rangeText, setRangeText] = useState<string | null>(null);
  const [rangeError, setRangeError] = useState(false);
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => headingRef.current?.focus(), []);

  function handleKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    controller.closePanel();
  }

  const shownRange = chart ? formatAddress(chart.range, sheet.rowCount, sheet.columnCount) : '';

  function applyRange(text: string) {
    if (!chart) return;
    const address = parseAddress(text);
    if (!address || address.sheet) {
      setRangeError(true);
      return;
    }
    setRangeText(null);
    controller.setChart({
      ...chart,
      range: addressRange(address, sheet.rowCount, sheet.columnCount),
    });
  }

  return (
    <aside className={styles.panel} aria-labelledby={headingId} onKeyDown={handleKeyDown}>
      <div className={styles.header}>
        <h2 id={headingId} ref={headingRef} tabIndex={-1} className={styles.title}>
          Chart editor
        </h2>
        <button
          type="button"
          className={styles.iconButton}
          aria-label="Close"
          onClick={() => controller.closePanel()}
        >
          ×
        </button>
      </div>
      {!chart ? (
        <div className={styles.body}>
          <p className={styles.empty}>The chart was deleted.</p>
        </div>
      ) : (
        <div className={styles.body}>
          <label className={styles.field}>
            Chart type
            <select
              className={styles.input}
              value={chart.type}
              onChange={(event) =>
                controller.setChart({ ...chart, type: event.target.value as ChartType })
              }
            >
              {TYPES.map((type) => (
                <option key={type.value} value={type.value}>
                  {type.label}
                </option>
              ))}
            </select>
          </label>
          <label className={styles.field}>
            Data range
            <input
              className={styles.input}
              value={rangeText ?? shownRange}
              aria-invalid={rangeError}
              onChange={(event) => {
                setRangeError(false);
                setRangeText(event.target.value);
              }}
              onBlur={(event) => applyRange(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') applyRange(event.currentTarget.value);
              }}
            />
            {rangeError && <span className={styles.error}>Enter a range like A1:C10</span>}
          </label>
          <label className={styles.check}>
            <input
              type="checkbox"
              checked={chart.headers}
              onChange={(event) => controller.setChart({ ...chart, headers: event.target.checked })}
            />
            Use row {chart.range.top + 1} as headers
          </label>
          <label className={styles.field}>
            Title
            <input
              className={styles.input}
              defaultValue={chart.title}
              onBlur={(event) => {
                if (event.target.value !== chart.title) {
                  controller.setChart({ ...chart, title: event.target.value });
                }
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.currentTarget.blur();
              }}
            />
          </label>
          <div className={styles.actions}>
            <button
              type="button"
              className={styles.secondary}
              onClick={() => controller.removeChart(chart.id)}
            >
              Delete chart
            </button>
          </div>
        </div>
      )}
    </aside>
  );
}
