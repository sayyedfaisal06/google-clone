import type { ReactNode, ToggleEvent } from 'react';
import { useId, useRef } from 'react';

import { Icon } from '@spreedsheet-ai/ui/Icon';
import styles from '../Toolbar.module.css';

interface ToolbarPopoverProps {
  /** Names the button and the popover. */
  label: string;
  /** What the button shows. */
  trigger: ReactNode;
  disabled?: boolean;
  /** Show a drop-down arrow after the trigger (Sheets' menus do; its colour pickers don't). */
  arrow?: boolean;
  /** Pressed look (e.g. the filter button while the sheet has a filter). */
  pressed?: boolean;
  className?: string;
  /** Roving tabindex props from the toolbar. */
  control: { tabIndex: number; onFocus: () => void };
  /** The popover's content; `close` hides it. */
  children: (close: () => void) => ReactNode;
}

/**
 * A toolbar button that opens a popover under it (the browser's Popover API: top layer, closes on
 * Escape or a click outside, and focus returns to the button). Focus moves into the popover when
 * it opens.
 */
export function ToolbarPopover({
  label,
  trigger,
  disabled,
  arrow = true,
  pressed,
  className,
  control,
  children,
}: ToolbarPopoverProps) {
  const id = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const close = () => document.getElementById(id)?.hidePopover();

  function handleToggle(event: ToggleEvent<HTMLDivElement>) {
    const button = buttonRef.current;
    const popover = popoverRef.current;
    if (event.newState !== 'open' || !button || !popover) return;
    const anchor = button.getBoundingClientRect();
    const left = Math.min(anchor.left, window.innerWidth - popover.offsetWidth - 8);
    popover.style.left = `${Math.max(8, left)}px`;
    popover.style.top = `${anchor.bottom + 4}px`;
    popover
      .querySelector<HTMLElement>('[aria-pressed="true"], [tabindex="0"], button, input, select')
      ?.focus();
  }

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={className ? `${styles.button} ${className}` : styles.button}
        aria-pressed={pressed}
        aria-label={label}
        title={label}
        aria-haspopup="dialog"
        popoverTarget={id}
        disabled={disabled}
        {...control}
      >
        {trigger}
        {arrow && (
          <span className={styles.dropArrow}>
            <Icon name="arrow_drop_down" />
          </span>
        )}
      </button>
      <div
        ref={popoverRef}
        id={id}
        popover="auto"
        role="dialog"
        aria-label={label}
        className={styles.popover}
        onToggle={handleToggle}
      >
        {children(close)}
      </div>
    </>
  );
}
