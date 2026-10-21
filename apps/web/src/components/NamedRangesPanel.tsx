import type { KeyboardEvent } from 'react';
import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';

import styles from './ConditionalFormatPanel.module.css';
import { addressRange, formatAddress, parseAddress } from './grid/address.ts';
import { quoteSheetName } from './grid/formula/references.ts';
import { useWorkbook } from './grid/workbook-context.ts';
import type { NamedRange } from './grid/workbook.ts';

/** A named range being added (`original` null) or edited. */
interface Draft {
  original: NamedRange | null;
  name: string;
  rangeText: string;
}

/**
 * Sheets' "Named ranges" side panel: every name with its range, to go to, edit or delete, and a
 * form to add one (for the selection, by default). Changes can be undone.
 */
export function NamedRangesPanel() {
  const { workbook, controller } = useWorkbook();
  const named = useSyncExternalStore(workbook.subscribe, () => workbook.namedRanges);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => headingRef.current?.focus(), []);

  const describe = (n: NamedRange) =>
    `${quoteSheetName(n.sheet.name)}!${formatAddress(n.range, n.sheet.rowCount, n.sheet.columnCount)}`;

  function add() {
    const sheet = workbook.activeSheet;
    const range = controller.selectionRange();
    let number = named.length + 1;
    while (workbook.namedRange(`NamedRange${number}`)) number++;
    setError(null);
    setDraft({
      original: null,
      name: `NamedRange${number}`,
      rangeText: range
        ? `${quoteSheetName(sheet.name)}!${formatAddress(range, sheet.rowCount, sheet.columnCount)}`
        : '',
    });
  }

  function save() {
    if (!draft) return;
    const name = draft.name.trim();
    const nameError = workbook.rangeNameError(name, draft.original ?? undefined);
    if (nameError) return setError(nameError);
    const address = parseAddress(draft.rangeText);
    const sheet = address?.sheet ? workbook.sheetByName(address.sheet) : workbook.activeSheet;
    if (!address || !sheet) return setError('Enter a range like Sheet1!A1:B10');
    const next = { name, sheet, range: addressRange(address, sheet.rowCount, sheet.columnCount) };
    workbook.setNamedRanges(
      draft.original ? named.map((n) => (n === draft.original ? next : n)) : [...named, next],
    );
    setDraft(null);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    if (draft) setDraft(null);
    else controller.closePanel();
  }

  return (
    <aside className={styles.panel} aria-labelledby={headingId} onKeyDown={handleKeyDown}>
      <div className={styles.header}>
        <h2 id={headingId} ref={headingRef} tabIndex={-1} className={styles.title}>
          Named ranges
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
      {!draft && (
        <div className={styles.body}>
          {named.length === 0 && <p className={styles.empty}>No named ranges yet.</p>}
          <ul className={styles.rules}>
            {named.map((n) => (
              <li key={n.name} className={styles.rule}>
                <button
                  type="button"
                  className={styles.ruleButton}
                  onClick={() => controller.goTo(n.name)}
                >
                  <span className={styles.ruleText}>
                    <span>{n.name}</span>
                    <span className={styles.ruleRange}>{describe(n)}</span>
                  </span>
                </button>
                <button
                  type="button"
                  className={styles.iconButton}
                  aria-label={`Edit ${n.name}`}
                  title="Edit"
                  onClick={() => {
                    setError(null);
                    setDraft({ original: n, name: n.name, rangeText: describe(n) });
                  }}
                >
                  ✎
                </button>
                <button
                  type="button"
                  className={styles.iconButton}
                  aria-label={`Delete ${n.name}`}
                  title="Delete"
                  onClick={() => workbook.setNamedRanges(named.filter((other) => other !== n))}
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
          <button type="button" className={styles.primary} onClick={add}>
            Add a range
          </button>
        </div>
      )}
      {draft && (
        <form
          className={styles.body}
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          <label className={styles.field}>
            Name
            <input
              className={styles.input}
              value={draft.name}
              autoFocus
              aria-invalid={error !== null}
              onChange={(event) => {
                setError(null);
                setDraft({ ...draft, name: event.target.value });
              }}
            />
          </label>
          <label className={styles.field}>
            Range
            <input
              className={styles.input}
              value={draft.rangeText}
              onChange={(event) => {
                setError(null);
                setDraft({ ...draft, rangeText: event.target.value });
              }}
            />
          </label>
          {error && <span className={styles.error}>{error}</span>}
          <div className={styles.actions}>
            <span className={styles.spacer} />
            <button type="button" className={styles.secondary} onClick={() => setDraft(null)}>
              Cancel
            </button>
            <button type="submit" className={styles.primary}>
              Done
            </button>
          </div>
        </form>
      )}
    </aside>
  );
}
