import { useId, useRef, useState } from 'react';
import { Icon } from '@spreedsheet-ai/ui/Icon';

import styles from './Dropdown.module.css';

export interface DropdownOption<T extends string> {
  value: T;
  label: string;
  /** Set apart from the options before it by a line (such as "Remove access"). */
  divider?: boolean;
}

interface DropdownProps<T extends string> {
  /** What it chooses (the button shows the choice). */
  label: string;
  value: T;
  options: readonly DropdownOption<T>[];
  onChange: (value: T) => void;
  disabled?: boolean;
  /** The choice in medium weight, as Sheets' "General access" shows it. */
  emphasis?: boolean;
  /** Which edge of the button the list lines up with. */
  align?: 'start' | 'end';
}

/**
 * A dropdown as Sheets draws them (in its Share dialog): the choice and ▾ on a borderless button,
 * shaded on hover, opening a list with a tick by the choice. The list is a popover (so it shows
 * above a dialog): ↑/↓/Home/End move, Enter or Space picks, Escape, Tab or clicking away closes;
 * ↑/↓ on the button open it.
 */
export function Dropdown<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled = false,
  emphasis = false,
  align = 'start',
}: DropdownProps<T>) {
  const id = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const current = options.find((option) => option.value === value);

  const optionsIn = () => [
    ...(listRef.current?.querySelectorAll<HTMLElement>('[role=option]') ?? []),
  ];

  function pick(next: T) {
    listRef.current?.hidePopover();
    buttonRef.current?.focus();
    if (next !== value) onChange(next);
  }

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={styles.button}
        data-emphasis={emphasis ? '' : undefined}
        aria-label={`${label}: ${current?.label ?? ''}`}
        aria-haspopup="listbox"
        aria-expanded={expanded}
        aria-controls={id}
        disabled={disabled}
        popoverTarget={id}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
          event.preventDefault();
          listRef.current?.showPopover();
        }}
      >
        <span className={styles.value}>{current?.label}</span>
        <Icon name="arrow_drop_down" />
      </button>
      <div
        ref={listRef}
        id={id}
        popover="auto"
        role="listbox"
        aria-label={label}
        className={styles.list}
        onToggle={(event) => {
          const open = event.newState === 'open';
          setExpanded(open);
          const list = listRef.current;
          const anchor = buttonRef.current?.getBoundingClientRect();
          if (!open || !list || !anchor) return;
          // Under the button (over it without room), kept in the window.
          const left = align === 'end' ? anchor.right - list.offsetWidth : anchor.left;
          const below = anchor.bottom + 4;
          const top =
            below + list.offsetHeight <= window.innerHeight - 8
              ? below
              : anchor.top - list.offsetHeight - 4;
          list.style.left = `${Math.max(8, Math.min(left, window.innerWidth - list.offsetWidth - 8))}px`;
          list.style.top = `${Math.max(8, top)}px`;
          (optionsIn().find((option) => option.ariaSelected === 'true') ?? optionsIn()[0])?.focus();
        }}
        onKeyDown={(event) => {
          if (event.key === 'Tab') {
            listRef.current?.hidePopover();
            return;
          }
          const all = optionsIn();
          const index = all.indexOf(document.activeElement as HTMLElement);
          const next: Record<string, number> = {
            ArrowDown: Math.min(all.length - 1, index + 1),
            ArrowUp: Math.max(0, index - 1),
            Home: 0,
            End: all.length - 1,
          };
          if (next[event.key] === undefined) return;
          event.preventDefault();
          all[next[event.key]]?.focus();
        }}
      >
        {options.map((option) => {
          const selected = option.value === value;
          return (
            <button
              key={option.value}
              type="button"
              role="option"
              aria-selected={selected}
              tabIndex={-1}
              className={styles.option}
              data-divider={option.divider ? '' : undefined}
              onClick={() => pick(option.value)}
            >
              <span className={styles.check}>{selected && <Icon name="check" />}</span>
              {option.label}
            </button>
          );
        })}
      </div>
    </>
  );
}
