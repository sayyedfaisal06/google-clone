import type { KeyboardEvent } from 'react';
import { useEffect, useId, useRef, useState } from 'react';

import styles from './FindReplace.module.css';
import { findPattern } from './grid/find.ts';
import type { FindMatch, FindOptions } from './grid/find.ts';
import { useWorkbook } from './grid/workbook-context.ts';

const DEFAULT_OPTIONS: FindOptions = {
  matchCase: false,
  wholeCell: false,
  regex: false,
  formulas: false,
  allSheets: false,
};

const OPTION_LABELS: { key: keyof Omit<FindOptions, 'allSheets'>; label: string }[] = [
  { key: 'matchCase', label: 'Match case' },
  { key: 'wholeCell', label: 'Match entire cell contents' },
  { key: 'regex', label: 'Search using regular expressions' },
  { key: 'formulas', label: 'Also search within formulas' },
];

/**
 * Sheets' find box (Ctrl+F: a query, "N of M" and next/previous) and, in `replace` mode, the find
 * and replace dialog (Ctrl+H: replacement, where to search, options, Replace and Replace all).
 */
export function FindReplace({
  mode,
  initialQuery = '',
}: {
  mode: 'find' | 'replace';
  /** Looked for as it opens. */
  initialQuery?: string;
}) {
  const { controller } = useWorkbook();
  const [query, setQuery] = useState(initialQuery);
  const [replacement, setReplacement] = useState('');
  const [options, setOptions] = useState(DEFAULT_OPTIONS);
  const [matches, setMatches] = useState<FindMatch[]>(() =>
    initialQuery ? controller.findMatches(initialQuery, DEFAULT_OPTIONS) : [],
  );
  const [index, setIndex] = useState(-1);
  const [message, setMessage] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const titleId = useId();

  useEffect(() => inputRef.current?.focus(), [mode]);

  const invalid = query !== '' && findPattern(query, options) === null;

  function search(nextQuery: string, nextOptions: FindOptions) {
    setQuery(nextQuery);
    setOptions(nextOptions);
    setMatches(controller.findMatches(nextQuery, nextOptions));
    setIndex(-1);
    setMessage('');
  }

  /** Goes to the next (or previous) match, wrapping around. */
  function go(step: 1 | -1) {
    const found = controller.findMatches(query, options);
    setMatches(found);
    if (found.length === 0) {
      setMessage(query ? 'No matches' : '');
      return;
    }
    const next = (Math.max(index, step === 1 ? -1 : 0) + step + found.length) % found.length;
    setIndex(next);
    setMessage('');
    controller.revealMatch(found[next]);
    // Keep typing in the box while the grid shows the match.
    inputRef.current?.focus();
  }

  function replaceOne() {
    const current = matches[index];
    if (!current) {
      go(1);
      return;
    }
    controller.replace([current], query, replacement, options);
    go(1);
  }

  function replaceAll() {
    const found = controller.findMatches(query, options);
    const count = controller.replace(found, query, replacement, options);
    setMatches(controller.findMatches(query, options));
    setIndex(-1);
    setMessage(count === 0 ? 'No matches' : `Replaced ${count} ${count === 1 ? 'cell' : 'cells'}`);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key === 'Escape') {
      event.preventDefault();
      controller.closeFinder();
    } else if (
      event.key === 'Enter' &&
      event.target instanceof HTMLInputElement &&
      event.target.type !== 'checkbox'
    ) {
      event.preventDefault();
      go(event.shiftKey ? -1 : 1);
    }
  }

  const count =
    matches.length === 0 ? (query ? '0 of 0' : '') : `${index + 1} of ${matches.length}`;

  return (
    <div
      className={mode === 'find' ? styles.findBox : styles.dialog}
      role="dialog"
      aria-labelledby={titleId}
      onKeyDown={handleKeyDown}
    >
      <h2 id={titleId} className={mode === 'find' ? styles.srOnly : styles.title}>
        {mode === 'find' ? 'Find' : 'Find and replace'}
      </h2>
      <div className={styles.row}>
        <input
          ref={inputRef}
          className={styles.input}
          aria-label="Find"
          placeholder="Find in sheet"
          aria-invalid={invalid}
          value={query}
          onChange={(event) => search(event.target.value, options)}
        />
        <span className={styles.count} aria-live="polite">
          {invalid ? 'Invalid expression' : count}
        </span>
        <button
          type="button"
          className={styles.icon}
          aria-label="Previous match"
          onClick={() => go(-1)}
        >
          ↑
        </button>
        <button type="button" className={styles.icon} aria-label="Next match" onClick={() => go(1)}>
          ↓
        </button>
        {mode === 'find' && (
          <button
            type="button"
            className={styles.icon}
            aria-label="More options"
            title="Find and replace"
            onClick={() => controller.openFinder('replace')}
          >
            ⋮
          </button>
        )}
        <button
          type="button"
          className={styles.icon}
          aria-label="Close"
          onClick={() => controller.closeFinder()}
        >
          ×
        </button>
      </div>
      {mode === 'replace' && (
        <>
          <label className={styles.field}>
            Replace with
            <input
              className={styles.input}
              value={replacement}
              onChange={(event) => setReplacement(event.target.value)}
            />
          </label>
          <label className={styles.field}>
            Search
            <select
              className={styles.input}
              value={options.allSheets ? 'all' : 'sheet'}
              onChange={(event) =>
                search(query, { ...options, allSheets: event.target.value === 'all' })
              }
            >
              <option value="sheet">This sheet</option>
              <option value="all">All sheets</option>
            </select>
          </label>
          {OPTION_LABELS.map(({ key, label }) => (
            <label key={key} className={styles.check}>
              <input
                type="checkbox"
                checked={options[key]}
                onChange={(event) => search(query, { ...options, [key]: event.target.checked })}
              />
              {label}
            </label>
          ))}
          <p className={styles.message} aria-live="polite">
            {message}
          </p>
          <div className={styles.actions}>
            <button type="button" className={styles.secondary} onClick={() => go(1)}>
              Find
            </button>
            <button type="button" className={styles.secondary} onClick={replaceOne}>
              Replace
            </button>
            <button type="button" className={styles.secondary} onClick={replaceAll}>
              Replace all
            </button>
            <button
              type="button"
              className={styles.primary}
              onClick={() => controller.closeFinder()}
            >
              Done
            </button>
          </div>
        </>
      )}
      {mode === 'find' && message && (
        <p className={styles.message} aria-live="polite">
          {message}
        </p>
      )}
    </div>
  );
}
