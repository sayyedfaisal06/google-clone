import type { ReactNode, ToggleEvent } from 'react';
import { useId, useRef } from 'react';

import styles from '../Toolbar.module.css';

interface ToolbarPopoverProps {
  /** Names the button and the popover. */
  label: string;
  /** What the button shows. */
  trigger: ReactNode;
  disabled?: boolean;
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
        className={styles.button}
        aria-label={label}
        title={label}
        aria-haspopup="dialog"
        popoverTarget={id}
        disabled={disabled}
        {...control}
      >
        {trigger}
        <svg className={styles.chevron} viewBox="0 0 10 10" aria-hidden="true">
          <path d="M2 4l3 3 3-3" />
        </svg>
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
