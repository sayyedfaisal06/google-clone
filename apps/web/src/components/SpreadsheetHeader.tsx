import type { KeyboardEvent } from 'react';
import { useId, useRef, useState, useSyncExternalStore } from 'react';

import { currentUser, initials, setUserName, subscribeUser } from '../lib/user.ts';
import type { SaveStatus } from '../lib/sync.ts';
import { useWorkbook } from './grid/workbook-context.ts';
import styles from './SpreadsheetHeader.module.css';

const STATUS_TEXT: Record<SaveStatus, string> = {
  saving: 'Saving…',
  saved: 'All changes saved',
  offline: 'Trying to connect…',
};

/** The spreadsheet's title (click to rename, for everyone) and whether changes are saved. */
export function SpreadsheetTitle() {
  const { sync, controller } = useWorkbook();
  const { title, status } = useSyncExternalStore(sync.subscribe, sync.getState);
  const [draft, setDraft] = useState<string | null>(null);

  function commit() {
    if (draft === null) return;
    setDraft(null);
    sync.rename(draft).catch(() => controller.showMessage("The spreadsheet couldn't be renamed."));
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Enter') {
      event.preventDefault();
      commit();
      controller.focusGrid();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      setDraft(null);
      controller.focusGrid();
    }
  }

  const value = draft ?? title;
  return (
    <div className={styles.titleRow}>
      {/* The input sizes to its text through the hidden copy behind it. */}
      <span className={styles.titleSizer} data-value={value}>
        <input
          className={styles.title}
          aria-label="Rename"
          title="Rename"
          value={value}
          size={1}
          maxLength={200}
          spellCheck={false}
          onFocus={(event) => {
            setDraft(title);
            event.currentTarget.select();
          }}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={handleKeyDown}
        />
      </span>
      <span className={styles.status} role="status" data-status={status}>
        {STATUS_TEXT[status]}
      </span>
    </div>
  );
}

/**
 * The header's right side: who else has the spreadsheet open, version history, all comments, and
 * this browser's guest (click to change the name others see).
 */
export function SpreadsheetActions() {
  const { sync, controller } = useWorkbook();
  const { collaborators } = useSyncExternalStore(sync.subscribe, sync.getState);
  const panel = useSyncExternalStore(controller.subscribe, () => controller.getState().panel);
  const toggle = (name: 'version-history' | 'comments') =>
    panel === name ? controller.closePanel() : controller.openPanel(name);
  // One avatar per person, however many tabs they have open.
  const people = [...new Map(collaborators.map((c) => [c.user.id, c])).values()];
  const shown = people.slice(0, 4);

  return (
    <div className={styles.actions}>
      {people.length > 0 && (
        <ul className={styles.people} aria-label="Also here">
          {shown.map((c) => (
            <li
              key={c.user.id}
              className={styles.avatar}
              style={{ background: c.color }}
              title={c.user.name}
            >
              <span aria-hidden="true">{initials(c.user.name)}</span>
              <span className={styles.srOnly}>{c.user.name}</span>
            </li>
          ))}
          {people.length > shown.length && (
            <li
              className={styles.more}
              title={people
                .slice(4)
                .map((c) => c.user.name)
                .join(', ')}
            >
              +{people.length - shown.length}
            </li>
          )}
        </ul>
      )}
      <button
        type="button"
        className={styles.iconButton}
        aria-label="Version history"
        title="Version history"
        aria-pressed={panel === 'version-history'}
        onClick={() => toggle('version-history')}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l3 3" />
        </svg>
      </button>
      <button
        type="button"
        className={styles.iconButton}
        aria-label="All comments"
        title="All comments"
        aria-pressed={panel === 'comments'}
        onClick={() => toggle('comments')}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M4 4h16v12H8l-4 4V4zM8 9h8M8 12h5" />
        </svg>
      </button>
      <UserButton />
    </div>
  );
}

/** This browser's guest: an avatar that opens a box to change the name. */
function UserButton() {
  const user = useSyncExternalStore(subscribeUser, currentUser);
  const id = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLFormElement>(null);
  const [name, setName] = useState(user.name);

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={`${styles.avatar} ${styles.me}`}
        aria-label={`You: ${user.name}`}
        title={`${user.name} (you)`}
        aria-haspopup="dialog"
        popoverTarget={id}
      >
        {initials(user.name)}
      </button>
      <form
        ref={popoverRef}
        id={id}
        popover="auto"
        className={styles.userPopover}
        aria-label="Your name"
        onToggle={(event) => {
          const anchor = buttonRef.current?.getBoundingClientRect();
          const popover = popoverRef.current;
          if (event.newState !== 'open' || !anchor || !popover) return;
          setName(currentUser().name);
          popover.style.top = `${anchor.bottom + 6}px`;
          popover.style.left = `${Math.max(8, anchor.right - popover.offsetWidth)}px`;
          popover.querySelector('input')?.select();
        }}
        onSubmit={(event) => {
          event.preventDefault();
          setUserName(name);
          popoverRef.current?.hidePopover();
        }}
      >
        <label className={styles.field}>
          Your name, as others see it
          <input
            className={styles.input}
            value={name}
            maxLength={100}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <button type="submit" className={styles.primary} disabled={!name.trim()}>
          Save
        </button>
      </form>
    </>
  );
}
