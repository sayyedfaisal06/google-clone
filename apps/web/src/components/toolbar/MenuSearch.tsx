import type { KeyboardEvent } from 'react';
import { useEffect, useId, useRef, useState } from 'react';

import { useWorkbook } from '../grid/workbook-context.ts';
import { Icon } from '../Icon.tsx';
import { menuCommands, useMenus } from '../menus.ts';
import styles from '../Toolbar.module.css';

const IS_MAC = /Mac|iPhone|iPad/.test(navigator.userAgent);

/**
 * "Search the menus" (⌥/ or Alt+/), at the start of Sheets' toolbar: a box that finds menu
 * commands by name and runs the chosen one. It's a magnifier until focused.
 */
export function MenuSearch({ control }: { control: { tabIndex: number; onFocus: () => void } }) {
  const { controller } = useWorkbook();
  const menus = useMenus();
  const [query, setQuery] = useState('');
  const [highlighted, setHighlighted] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const results =
    words.length === 0
      ? []
      : menuCommands(menus)
          .filter(({ command, path }) => {
            const text = `${command.label} ${path}`.toLowerCase();
            return !command.disabled && words.every((word) => text.includes(word));
          })
          .slice(0, 12);
  const current = Math.min(highlighted, results.length - 1);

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
    const found = results[index];
    if (!found) return;
    setQuery('');
    inputRef.current?.blur();
    found.command.action();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setHighlighted((current + step + results.length) % Math.max(1, results.length));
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
    <div className={styles.menuSearch}>
      <span className={styles.menuSearchIcon}>
        <Icon name="search" />
      </span>
      <input
        ref={inputRef}
        className={styles.menuSearchInput}
        role="combobox"
        aria-label={`Search the menus (${IS_MAC ? 'Option' : 'Alt'}+/)`}
        title={`Search the menus (${IS_MAC ? 'Option' : 'Alt'}+/)`}
        aria-expanded={results.length > 0}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={results.length > 0 ? `${listId}-${current}` : undefined}
        placeholder="Menus"
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          setHighlighted(0);
        }}
        onBlur={() => setQuery('')}
        onKeyDown={handleKeyDown}
        {...control}
      />
      {results.length > 0 && (
        <div
          id={listId}
          role="listbox"
          aria-label="Menu commands"
          className={styles.menuSearchList}
        >
          {results.map(({ command, path }, i) => (
            <div
              key={`${path} › ${command.label}`}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === current}
              className={styles.menuSearchOption}
              // Keep focus in the box (blurring it would clear the results first).
              onPointerDown={(event) => event.preventDefault()}
              onPointerEnter={() => setHighlighted(i)}
              onClick={() => run(i)}
            >
              <span className={styles.menuSearchOptionIcon}>
                {command.icon && <Icon name={command.icon} />}
              </span>
              <span className={styles.menuSearchOptionText}>
                <span>{command.label}</span>
                <span className={styles.menuSearchPath}>{path}</span>
              </span>
              {command.shortcut && (
                <span className={styles.menuSearchShortcut}>{command.shortcut}</span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
