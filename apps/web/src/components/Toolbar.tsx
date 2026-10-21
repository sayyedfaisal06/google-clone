import type { KeyboardEvent } from 'react';
import { useState, useSyncExternalStore } from 'react';

import type { FormatType } from './grid/format.ts';
import { useWorkbook } from './grid/workbook-context.ts';
import styles from './Toolbar.module.css';

interface ToolbarProps {
  className?: string;
}

const FORMATS: { type: FormatType; label: string }[] = [
  { type: 'general', label: 'Automatic' },
  { type: 'text', label: 'Plain text' },
  { type: 'number', label: 'Number' },
  { type: 'percent', label: 'Percent' },
  { type: 'scientific', label: 'Scientific' },
  { type: 'currency', label: 'Currency' },
  { type: 'date', label: 'Date' },
  { type: 'time', label: 'Time' },
  { type: 'datetime', label: 'Date time' },
];

export function Toolbar({ className }: ToolbarProps) {
  const { controller } = useWorkbook();
  const state = useSyncExternalStore(controller.subscribe, controller.getState);
  const formatType = state.format?.type ?? 'general';
  // Roving tabindex: one control is in the Tab order; arrow keys move between them.
  const [focusIndex, setFocusIndex] = useState(0);
  const disabled = !state.active;

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const controls = [
      ...event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), select'),
    ];
    const index = controls.indexOf(document.activeElement as HTMLElement);
    const targets: Record<string, number> = {
      ArrowLeft: index - 1,
      ArrowRight: index + 1,
      Home: 0,
      End: controls.length - 1,
    };
    const target = targets[event.key];
    if (target === undefined || index === -1) return;
    event.preventDefault();
    controls[(target + controls.length) % controls.length].focus();
  }

  const control = (index: number) => ({
    tabIndex: index === focusIndex ? 0 : -1,
    onFocus: () => setFocusIndex(index),
  });

  return (
    <div
      className={className ? `${styles.toolbar} ${className}` : styles.toolbar}
      role="toolbar"
      aria-label="Formatting"
      onKeyDown={handleKeyDown}
    >
      <button
        type="button"
        className={styles.button}
        aria-label="Format as currency"
        aria-pressed={formatType === 'currency'}
        disabled={disabled}
        onClick={() => controller.setFormat('currency')}
        {...control(0)}
      >
        $
      </button>
      <button
        type="button"
        className={styles.button}
        aria-label="Format as percent"
        aria-pressed={formatType === 'percent'}
        disabled={disabled}
        onClick={() => controller.setFormat('percent')}
        {...control(1)}
      >
        %
      </button>
      <button
        type="button"
        className={styles.button}
        aria-label="Decrease decimal places"
        disabled={disabled}
        onClick={() => controller.changeDecimals(-1)}
        {...control(2)}
      >
        .0
        <span aria-hidden="true" className={styles.arrow}>
          ←
        </span>
      </button>
      <button
        type="button"
        className={styles.button}
        aria-label="Increase decimal places"
        disabled={disabled}
        onClick={() => controller.changeDecimals(1)}
        {...control(3)}
      >
        .00
        <span aria-hidden="true" className={styles.arrow}>
          →
        </span>
      </button>
      <select
        className={styles.select}
        aria-label="Number format"
        value={formatType}
        disabled={disabled}
        onChange={(event) => controller.setFormat(event.target.value as FormatType)}
        {...control(4)}
      >
        {FORMATS.map((format) => (
          <option key={format.type} value={format.type}>
            {format.label}
          </option>
        ))}
      </select>
      <div className={styles.divider} role="separator" aria-orientation="vertical" />
      <button
        type="button"
        className={styles.button}
        aria-label={state.merged ? 'Unmerge cells' : 'Merge cells'}
        aria-pressed={state.merged}
        disabled={disabled || (!state.merged && !state.canMerge)}
        onClick={() => controller.toggleMerge()}
        {...control(5)}
      >
        <MergeIcon />
      </button>
    </div>
  );
}

function MergeIcon() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3 5v14M21 5v14M7 12h10M10 9l-3 3 3 3M14 9l3 3-3 3" />
    </svg>
  );
}
