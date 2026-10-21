import type { KeyboardEvent } from 'react';
import { useEffect, useRef } from 'react';

import styles from './SheetTabs.module.css';

export interface Sheet {
  id: number;
  name: string;
}

interface SheetTabsProps {
  sheets: readonly Sheet[];
  activeSheetId: number;
  /** Id of the element that shows the active sheet. */
  panelId: string;
  onSelect: (id: number) => void;
  onAdd: () => void;
}

export function SheetTabs({ sheets, activeSheetId, panelId, onSelect, onAdd }: SheetTabsProps) {
  const tabListRef = useRef<HTMLDivElement>(null);

  // Keep the active tab in view, e.g. after adding a sheet when the strip overflows.
  useEffect(() => {
    tabListRef.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeSheetId]);

  // Arrow keys, Home and End move between tabs and select them (WAI-ARIA tabs pattern).
  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const index = sheets.findIndex((sheet) => sheet.id === activeSheetId);
    const targets: Record<string, number> = {
      ArrowLeft: index - 1,
      ArrowRight: index + 1,
      Home: 0,
      End: sheets.length - 1,
    };
    const target = targets[event.key];
    if (target === undefined) return;

    event.preventDefault();
    const sheet = sheets[(target + sheets.length) % sheets.length];
    onSelect(sheet.id);
    tabListRef.current?.querySelector<HTMLElement>(`[data-sheet-id="${sheet.id}"]`)?.focus();
  }

  return (
    <div className={styles.bar}>
      <button type="button" className={styles.addButton} aria-label="Add sheet" onClick={onAdd}>
        <PlusIcon />
      </button>
      <div
        ref={tabListRef}
        className={styles.tabs}
        role="tablist"
        aria-label="Sheets"
        onKeyDown={handleKeyDown}
      >
        {sheets.map((sheet) => {
          const selected = sheet.id === activeSheetId;
          return (
            <button
              key={sheet.id}
              type="button"
              role="tab"
              className={styles.tab}
              aria-selected={selected}
              aria-controls={panelId}
              tabIndex={selected ? 0 : -1}
              data-sheet-id={sheet.id}
              onClick={() => onSelect(sheet.id)}
            >
              {sheet.name}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function PlusIcon() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}
