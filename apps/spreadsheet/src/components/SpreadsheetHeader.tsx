import type { KeyboardEvent } from 'react';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { initials } from '@spreedsheet-ai/ui/user';
import { AccountButton } from '@spreedsheet-ai/ui/AccountButton';
import { Icon } from '@spreedsheet-ai/ui/Icon';
import type { IconName } from '@spreedsheet-ai/ui/Icon';

import type { SaveStatus } from '../lib/sync.ts';
import { ShareDialog } from './ShareDialog.tsx';
import { useWorkbook } from './grid/workbook-context.ts';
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
  const { sync, controller, workbook } = useWorkbook();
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
          readOnly={!workbook.canEdit}
          onFocus={(event) => {
            if (!workbook.canEdit) return;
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
 * The header's right side, as in Sheets: who else has the spreadsheet open, version history (for
 * editors), all comments, Share, and the account signed in.
 */
export function SpreadsheetActions() {
  const { sync, controller, workbook } = useWorkbook();
  const { collaborators, title } = useSyncExternalStore(sync.subscribe, sync.getState);
  const [sharing, setSharing] = useState(false);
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
      {workbook.canEdit && (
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
      )}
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
      <button
        type="button"
        className={styles.share}
        aria-haspopup="dialog"
        onClick={() => setSharing(true)}
      >
        <Icon name="lock" />
        Share
      </button>
      {sharing && (
        <ShareDialog
          spreadsheetId={sync.spreadsheetId}
          title={title}
          access={sync.access}
          onClose={() => setSharing(false)}
        />
      )}
      <AccountButton className={`${styles.avatar} ${styles.me}`} />
    </div>
  );
}
