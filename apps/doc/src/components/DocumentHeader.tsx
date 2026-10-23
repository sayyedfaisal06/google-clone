import type { KeyboardEvent } from 'react';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { AccountButton } from '@spreedsheet-ai/ui/AccountButton';
import { Icon } from '@spreedsheet-ai/ui/Icon';
import type { IconName } from '@spreedsheet-ai/ui/Icon';
import { initials } from '@spreedsheet-ai/ui/user';

import type { SaveStatus } from '../lib/sync.ts';
import { useDocument } from './document-context.ts';
import styles from './DocumentHeader.module.css';
import { TITLE_INPUT_ID } from './menus.ts';

const STATUS: Record<SaveStatus, { icon: IconName; label: string }> = {
  saving: { icon: 'cloud_sync', label: 'Saving…' },
  saved: { icon: 'cloud_done', label: 'All changes saved' },
  offline: { icon: 'cloud_off', label: 'Trying to connect…' },
};

/**
 * The document's title (click to rename, for everyone) and whether changes are saved: a cloud
 * after the title, as in Docs (§4.5 of docs/GOOGLE_DOCS_DATA_SYNC.md), with "Saving…" while saving,
 * "All changes saved" for a moment after, and "Trying to connect…" while offline.
 */
export function DocumentTitle() {
  const { sync, run } = useDocument();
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
    sync.rename(draft).catch(() => window.alert("The document couldn't be renamed."));
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Enter') {
      event.preventDefault();
      commit();
      run(() => {});
    } else if (event.key === 'Escape') {
      event.preventDefault();
      setDraft(null);
      run(() => {});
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
          id={TITLE_INPUT_ID}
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
      <span
        className={styles.status}
        role="status"
        aria-label={`Document status: ${shown.label}`}
        data-status={status}
        title={shown.label}
      >
        <Icon name={shown.icon} />
        {text && <span className={styles.statusText}>{text}</span>}
      </span>
    </div>
  );
}

/** The header's right side, as in Docs: who else has the document open, and the account. */
export function DocumentActions() {
  const { sync } = useDocument();
  const { collaborators } = useSyncExternalStore(sync.subscribe, sync.getState);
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
      <AccountButton className={`${styles.avatar} ${styles.me}`} />
    </div>
  );
}
