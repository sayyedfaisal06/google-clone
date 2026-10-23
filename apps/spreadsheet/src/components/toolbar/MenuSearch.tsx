import type { KeyboardEvent, ReactNode } from 'react';
import { Fragment, useEffect, useId, useRef, useState } from 'react';
import { Icon } from '@spreedsheet-ai/ui/Icon';

import { useWorkbook } from '../grid/workbook-context.ts';
import { menuCommands, useMenus } from '../menus.ts';
import type { MenuCommand } from '../menus.ts';
import styles from '../Toolbar.module.css';

const IS_MAC = /Mac|iPhone|iPad/.test(navigator.userAgent);
const KEYS = `${IS_MAC ? 'Option' : 'Alt'}+/`;
/** Sheets lists up to this many commands, then "Find in document". */
const MAX_RESULTS = 8;

/** The label with the parts that match the typed words in bold, as Sheets shows matches. */
function highlight(label: string, words: string[]): ReactNode[] {
  const lower = label.toLowerCase();
  const bold = new Array<boolean>(label.length).fill(false);
  for (const word of words) {
    const at = lower.indexOf(word);
    if (at !== -1) bold.fill(true, at, at + word.length);
  }
  const parts: ReactNode[] = [];
  let start = 0;
  for (let i = 1; i <= label.length; i++) {
    if (i < label.length && bold[i] === bold[start]) continue;
    const text = label.slice(start, i);
    parts.push(bold[start] ? <b key={start}>{text}</b> : text);
    start = i;
  }
  return parts;
}

/**
 * How well a command matches: its label starting with the query first, then a word of it, then
 * the label or its menu containing every word; `null` if it doesn't match.
 */
function rank(command: MenuCommand, path: string, query: string, words: string[]): number | null {
  const label = command.label.toLowerCase();
  const text = `${label} ${path.toLowerCase()}`;
  if (!words.every((word) => text.includes(word))) return null;
  if (label.startsWith(query)) return 0;
  if (label.split(/\s+/).some((word) => word.startsWith(words[0]))) return 1;
  return 2;
}

/**
 * "Search the menus" (Option+/ or Alt+/), at the start of Sheets' toolbar. A magnifier that, when
 * focused, opens into a white box over the toolbar; typing lists the menu commands that match
 * (with their shortcuts, the matching text in bold), then "Find in document" to look for the text
 * in the sheet. Enter runs the highlighted one; Escape goes back to the grid.
 */
export function MenuSearch({ control }: { control: { tabIndex: number; onFocus: () => void } }) {
  const { controller } = useWorkbook();
  const menus = useMenus();
  const [query, setQuery] = useState('');
  const [focused, setFocused] = useState(false);
  const [highlighted, setHighlighted] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const trimmed = query.trim().toLowerCase();
  const words = trimmed.split(/\s+/).filter(Boolean);

  const commands =
    words.length === 0
      ? []
      : menuCommands(menus)
          .filter(({ command }) => !command.disabled)
          .map((entry) => ({ ...entry, rank: rank(entry.command, entry.path, trimmed, words) }))
          .filter((entry) => entry.rank !== null)
          .sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0))
          .slice(0, MAX_RESULTS);
  const results: {
    key: string;
    label: ReactNode;
    icon?: MenuCommand['icon'];
    shortcut?: string;
    run: () => void;
  }[] =
    words.length === 0
      ? []
      : [
          ...commands.map(({ command, path }) => ({
            key: `${path} › ${command.label}`,
            label: highlight(command.label, words),
            icon: command.icon,
            shortcut: command.shortcut,
            run: command.action,
          })),
          {
            key: 'find',
            label: 'Find in document',
            icon: 'find_replace' as const,
            shortcut: IS_MAC ? '⌘⇧H' : 'Ctrl+H',
            run: () => controller.openFinder('replace', query.trim()),
          },
        ];
  const current = Math.min(highlighted, results.length - 1);
  const open = focused && results.length > 0;

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.altKey && event.code === 'Slash') {
        event.preventDefault();
        event.stopPropagation();
        inputRef.current?.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, []);

  function run(index: number) {
    const result = results[index];
    if (!result) return;
    setQuery('');
    inputRef.current?.blur();
    result.run();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && results.length > 0) {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setHighlighted((current + step + results.length) % results.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      run(current);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      setQuery('');
      controller.focusGrid();
    }
  }

  return (
    <div className={styles.menuSearch} data-focused={focused} data-open={open}>
      <span className={styles.menuSearchIcon}>
        <Icon name="search" />
      </span>
      <input
        ref={inputRef}
        className={styles.menuSearchInput}
        role="combobox"
        aria-label={`Search the menus (${KEYS})`}
        title={focused ? undefined : `Search the menus (${KEYS})`}
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open ? `${listId}-${current}` : undefined}
        placeholder={focused ? `Menus (${KEYS})` : 'Menus'}
        value={query}
        spellCheck={false}
        autoComplete="off"
        onChange={(event) => {
          setQuery(event.target.value);
          setHighlighted(0);
        }}
        tabIndex={control.tabIndex}
        onFocus={() => {
          control.onFocus();
          setFocused(true);
        }}
        onBlur={() => {
          setFocused(false);
          setQuery('');
        }}
        onKeyDown={handleKeyDown}
      />
      {open && (
        <div
          id={listId}
          role="listbox"
          aria-label="Menu commands"
          className={styles.menuSearchList}
        >
          {results.map((result, i) => (
            <Fragment key={result.key}>
              {result.key === 'find' && i > 0 && (
                <div className={styles.menuSearchDivider} role="separator" />
              )}
              <div
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === current}
                className={styles.menuSearchOption}
                // Keep focus in the box (blurring it would close the list first).
                onPointerDown={(event) => event.preventDefault()}
                onPointerEnter={() => setHighlighted(i)}
                onClick={() => run(i)}
              >
                <span className={styles.menuSearchOptionIcon}>
                  {result.icon && <Icon name={result.icon} />}
                </span>
                <span className={styles.menuSearchOptionLabel}>{result.label}</span>
                {result.shortcut && (
                  <span className={styles.menuSearchShortcut}>{result.shortcut}</span>
                )}
              </div>
            </Fragment>
          ))}
        </div>
      )}
    </div>
  );
}
