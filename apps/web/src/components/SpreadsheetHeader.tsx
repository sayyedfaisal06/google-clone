import type { KeyboardEvent } from 'react';
import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';

import type { SaveStatus } from '../lib/sync.ts';
import { currentUser, initials, setUserName, subscribeUser } from '../lib/user.ts';
import { useWorkbook } from './grid/workbook-context.ts';
import { Icon } from './Icon.tsx';
import type { IconName } from './Icon.tsx';
import styles from './SpreadsheetHeader.module.css';

const STATUS: Record<SaveStatus, { icon: IconName; label: string }> = {
  saving: { icon: 'cloud_sync', label: 'Saving…' },
  saved: { icon: 'cloud_done', label: 'All changes saved' },
  offline: { icon: 'cloud_off', label: 'Trying to connect…' },
};

/**
 * The spreadsheet's title (click to rename, for everyone) and whether changes are saved: a cloud
 * after the title, as in Sheets, with "Saving…" while saving, "All changes saved" for a moment
 * after, and "Trying to connect…" while offline.
 */
export function SpreadsheetTitle() {
  const { sync, controller } = useWorkbook();
  const { title, status, savedAt } = useSyncExternalStore(sync.subscribe, sync.getState);
  const [draft, setDraft] = useState<string | null>(null);
  const [justSaved, setJustSaved] = useState(false);

  useEffect(() => {
    if (savedAt === null) return;
    const show = setTimeout(() => setJustSaved(true));
    const hide = setTimeout(() => setJustSaved(false), 3000);
    return () => {
      clearTimeout(show);
      clearTimeout(hide);
    };
  }, [savedAt]);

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
  const shown = STATUS[status];
  const text = status === 'saved' ? (justSaved ? shown.label : null) : shown.label;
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
      <span className={styles.status} role="status" data-status={status} title={shown.label}>
        <Icon name={shown.icon} />
        {text && <span className={styles.statusText}>{text}</span>}
        {!text && <span className={styles.srOnly}>{shown.label}</span>}
      </span>
    </div>
  );
}

/**
 * The header's right side, as in Sheets: who else has the spreadsheet open, version history, all
 * comments, and this browser's guest (click to change the name others see).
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
        <Icon name="history" size={24} />
      </button>
      <button
        type="button"
        className={styles.iconButton}
        aria-label="All comments"
        title="All comments"
        aria-pressed={panel === 'comments'}
        onClick={() => toggle('comments')}
      >
        <Icon name="comment" size={24} />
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
