import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import type { FormEvent, ReactNode } from 'react';
import { useId, useRef, useState } from 'react';
import { AccountButton } from '@spreedsheet-ai/ui/AccountButton';
import { Icon } from '@spreedsheet-ai/ui/Icon';

import { forgetOpened, openedTimes } from '../lib/recent.ts';
import {
  createSpreadsheet,
  deleteSpreadsheet,
  renameSpreadsheet,
  thumbnailUrl,
} from '../lib/spreadsheets.ts';
import type { SpreadsheetSummary } from '../lib/spreadsheets.ts';
import styles from './Dashboard.module.css';
import { Logo } from './Logo.tsx';
import { spreadsheetsQuery } from './spreadsheets-query.ts';

type Sort = 'opened' | 'modified' | 'title';
type View = 'grid' | 'list';

const SORTS: { value: Sort; label: string }[] = [
  { value: 'opened', label: 'Last opened by me' },
  { value: 'modified', label: 'Last modified' },
  { value: 'title', label: 'Title' },
];
const VIEW_KEY = 'spreedsheet-ai:home-view';
const SORT_KEY = 'spreedsheet-ai:home-sort';

function stored<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  try {
    const value = localStorage.getItem(key) as T | null;
    return value && allowed.includes(value) ? value : fallback;
  } catch {
    return fallback;
  }
}

function store(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // The choice lasts until the page closes.
  }
}

/** "7:45 PM" today, else "Oct 20" (with the year if it isn't this one), as Sheets' home shows. */
function shortTime(time: number): string {
  const date = new Date(time);
  const now = new Date();
  if (date.toDateString() === now.toDateString()) {
    return date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  }
  return date.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  });
}

/** Sheets' home groups recent files by how long ago. */
function period(time: number): string {
  const startOfToday = new Date().setHours(0, 0, 0, 0);
  const day = 86_400_000;
  if (time >= startOfToday) return 'Today';
  if (time >= startOfToday - 7 * day) return 'Previous 7 days';
  if (time >= startOfToday - 30 * day) return 'Previous 30 days';
  return 'Earlier';
}

interface Entry {
  spreadsheet: SpreadsheetSummary;
  /** When it was last opened in this browser, or changed (by anyone). */
  time: number;
  label: string;
}

/**
 * The home page (Sheets' docs.google.com/spreadsheets): start a new spreadsheet, or open a recent
 * one from its card (a picture of its first sheet, its title and when it was last opened here or
 * changed). Cards can be searched, sorted, shown as a list, renamed and removed.
 */
export function Dashboard() {
  const { data: spreadsheets } = useSuspenseQuery(spreadsheetsQuery);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [search, setSearch] = useState('');
  const [view, setView] = useState<View>(() => stored(VIEW_KEY, ['grid', 'list'], 'grid'));
  const [sort, setSort] = useState<Sort>(() =>
    stored(SORT_KEY, ['opened', 'modified', 'title'], 'opened'),
  );
  const [renaming, setRenaming] = useState<SpreadsheetSummary | null>(null);
  const [removing, setRemoving] = useState<SpreadsheetSummary | null>(null);
  const sortMenuId = useId();
  const [opened] = useState(openedTimes);

  const create = useMutation({
    mutationFn: () => createSpreadsheet(),
    onSuccess: ({ id }) =>
      navigate({ to: '/spreadsheets/d/$spreadsheetId/edit', params: { spreadsheetId: id } }),
  });
  const invalidate = () => queryClient.invalidateQueries({ queryKey: spreadsheetsQuery.queryKey });
  const rename = useMutation({
    mutationFn: ({ id, title }: { id: string; title: string }) => renameSpreadsheet(id, title),
    onSettled: invalidate,
  });
  const remove = useMutation({
    mutationFn: (id: string) => deleteSpreadsheet(id),
    onSuccess: (_result, id) => forgetOpened(id),
    onSettled: invalidate,
  });

  const query = search.trim().toLowerCase();
  const entries: Entry[] = spreadsheets
    .filter((s) => s.title.toLowerCase().includes(query))
    .map((spreadsheet) => {
      const openedAt = sort === 'opened' ? opened[spreadsheet.id] : undefined;
      const time = openedAt ?? spreadsheet.updatedAt;
      return {
        spreadsheet,
        time,
        label: `${openedAt === undefined ? 'Modified' : 'Opened'} ${shortTime(time)}`,
      };
    })
    .sort((a, b) =>
      sort === 'title' ? a.spreadsheet.title.localeCompare(b.spreadsheet.title) : b.time - a.time,
    );
  // Grouped by when, unless sorted by title.
  const groups =
    sort === 'title'
      ? [{ name: null, entries }]
      : entries.reduce<{ name: string | null; entries: Entry[] }[]>((all, entry) => {
          const name = period(entry.time);
          const last = all.at(-1);
          if (last?.name === name) last.entries.push(entry);
          else all.push({ name, entries: [entry] });
          return all;
        }, []);

  return (
    <div className={styles.page}>
      <header className={styles.appBar}>
        <Link to="/" className={styles.brand} aria-label="Spreadsheets home">
          <Logo size={40} />
          <span className={styles.brandName}>Spreadsheets</span>
        </Link>
        <label className={styles.search}>
          <Icon name="search" size={24} />
          <input
            type="search"
            placeholder="Search"
            aria-label="Search spreadsheets"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          {search && (
            <button
              type="button"
              className={styles.iconButton}
              aria-label="Clear search"
              onClick={() => setSearch('')}
            >
              <Icon name="close" size={24} />
            </button>
          )}
        </label>
        <AccountButton className={styles.avatar} />
      </header>

      <section className={styles.templates} aria-labelledby="start-new">
        <div className={styles.content}>
          <h2 id="start-new" className={styles.templatesTitle}>
            Start a new spreadsheet
          </h2>
          <button
            type="button"
            className={styles.template}
            disabled={create.isPending}
            onClick={() => create.mutate()}
          >
            <span className={styles.templateImage}>
              <Icon name="add" size={64} />
            </span>
            <span className={styles.templateLabel}>Blank spreadsheet</span>
          </button>
          {create.isError && (
            <p className={styles.error} role="alert">
              The spreadsheet couldn&apos;t be made. Try again.
            </p>
          )}
        </div>
      </section>

      <main className={`${styles.content} ${styles.recent}`}>
        <div className={styles.recentHeader}>
          <h2 className={styles.recentTitle}>{query ? 'Search results' : 'Recent spreadsheets'}</h2>
          <button
            type="button"
            className={styles.iconButton}
            aria-label={view === 'grid' ? 'List view' : 'Grid view'}
            title={view === 'grid' ? 'List view' : 'Grid view'}
            onClick={() => {
              const next = view === 'grid' ? 'list' : 'grid';
              setView(next);
              store(VIEW_KEY, next);
            }}
          >
            <Icon name={view === 'grid' ? 'view_list' : 'grid_view'} size={24} />
          </button>
          <button
            type="button"
            className={styles.iconButton}
            aria-label="Sort options"
            title="Sort options"
            aria-haspopup="menu"
            popoverTarget={sortMenuId}
          >
            <Icon name="sort_by_alpha" size={24} />
          </button>
          <PopoverMenu id={sortMenuId} label="Sort by" align="end">
            {(close) =>
              SORTS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  role="menuitemradio"
                  aria-checked={sort === option.value}
                  className={styles.menuItem}
                  onClick={() => {
                    close();
                    setSort(option.value);
                    store(SORT_KEY, option.value);
                  }}
                >
                  <span className={styles.menuCheck}>
                    {sort === option.value && <Icon name="check" />}
                  </span>
                  {option.label}
                </button>
              ))
            }
          </PopoverMenu>
        </div>

        {entries.length === 0 && (
          <p className={styles.empty}>
            {query ? 'No spreadsheets match your search.' : 'No spreadsheets yet.'}
          </p>
        )}
        {view === 'list' && entries.length > 0 && (
          <div className={styles.listHeader} aria-hidden="true">
            <span>Name</span>
            <span>{sort === 'opened' ? 'Last opened by me' : 'Last modified'}</span>
          </div>
        )}
        {groups.map((group) => (
          <section key={group.name ?? 'all'} aria-label={group.name ?? 'Spreadsheets'}>
            {group.name && <h3 className={styles.period}>{group.name}</h3>}
            <ul className={view === 'grid' ? styles.grid : styles.list}>
              {group.entries.map((entry) => (
                <SpreadsheetItem
                  key={entry.spreadsheet.id}
                  entry={entry}
                  view={view}
                  onRename={() => setRenaming(entry.spreadsheet)}
                  onRemove={() => setRemoving(entry.spreadsheet)}
                />
              ))}
            </ul>
          </section>
        ))}
      </main>

      {renaming && (
        <RenameDialog
          spreadsheet={renaming}
          onClose={() => setRenaming(null)}
          onRename={(title) => rename.mutate({ id: renaming.id, title })}
        />
      )}
      {removing && (
        <ConfirmDialog
          title="Remove spreadsheet?"
          message={`"${removing.title}" will be deleted for everyone. This can't be undone.`}
          action="Remove"
          onClose={() => setRemoving(null)}
          onConfirm={() => remove.mutate(removing.id)}
        />
      )}
    </div>
  );
}

/**
 * A spreadsheet's card (or row, in the list): opens it, with a menu to rename it (with edit access)
 * or remove it (its owner). One shared with you says whose it is.
 */
function SpreadsheetItem({
  entry,
  view,
  onRename,
  onRemove,
}: {
  entry: Entry;
  view: View;
  onRename: () => void;
  onRemove: () => void;
}) {
  const { spreadsheet, label } = entry;
  const menuId = useId();
  const canRename = spreadsheet.access === 'owner' || spreadsheet.access === 'editor';
  const shared = spreadsheet.access !== 'owner' && (
    <span
      className={styles.shared}
      title={spreadsheet.ownerName ? `Owned by ${spreadsheet.ownerName}` : 'Shared with you'}
    >
      <Icon name="group" size={16} />
      <span className={styles.srOnly}>
        {spreadsheet.ownerName ? `Owned by ${spreadsheet.ownerName}` : 'Shared with you'}
      </span>
    </span>
  );
  const [failed, setFailed] = useState(false);
  const image = failed ? null : thumbnailUrl(spreadsheet);
  const link = (
    <Link
      to="/spreadsheets/d/$spreadsheetId/edit"
      params={{ spreadsheetId: spreadsheet.id }}
      preload={false}
      className={styles.itemLink}
      aria-label={`${spreadsheet.title}, ${label}`}
    />
  );
  const menu = (
    <>
      <button
        type="button"
        className={styles.moreButton}
        aria-label={`More actions for ${spreadsheet.title}`}
        title="More actions"
        aria-haspopup="menu"
        popoverTarget={menuId}
      >
        <Icon name="more_vert" />
      </button>
      <PopoverMenu id={menuId} label={`Actions for ${spreadsheet.title}`} align="end">
        {(close) => (
          <>
            {canRename && (
              <button
                type="button"
                role="menuitem"
                className={styles.menuItem}
                onClick={() => {
                  close();
                  onRename();
                }}
              >
                <Icon name="drive_file_rename_outline" />
                Rename
              </button>
            )}
            {spreadsheet.access === 'owner' && (
              <button
                type="button"
                role="menuitem"
                className={styles.menuItem}
                onClick={() => {
                  close();
                  onRemove();
                }}
              >
                <Icon name="delete" />
                Remove
              </button>
            )}
            <button
              type="button"
              role="menuitem"
              className={styles.menuItem}
              onClick={() => {
                close();
                window.open(`/spreadsheets/d/${encodeURIComponent(spreadsheet.id)}/edit`, '_blank');
              }}
            >
              <Icon name="open_in_new" />
              Open in new tab
            </button>
          </>
        )}
      </PopoverMenu>
    </>
  );

  if (view === 'list') {
    return (
      <li className={styles.row}>
        {link}
        <span className={styles.rowIcon}>
          <Logo size={24} />
        </span>
        <span className={styles.itemTitle}>
          {spreadsheet.title}
          {shared}
        </span>
        <span className={styles.itemMeta}>{shortTime(entry.time)}</span>
        {menu}
      </li>
    );
  }
  return (
    <li className={styles.card}>
      {link}
      <span className={styles.thumbnail}>
        {image && <img src={image} alt="" loading="lazy" onError={() => setFailed(true)} />}
      </span>
      <span className={styles.cardBody}>
        <span className={styles.itemTitle}>{spreadsheet.title}</span>
        <span className={styles.cardMeta}>
          <Logo size={16} />
          {shared}
          <span className={styles.itemMeta}>{label}</span>
          {menu}
        </span>
      </span>
    </li>
  );
}

/** A menu in a popover (the browser's Popover API), under its button; `close` hides it. */
function PopoverMenu({
  id,
  label,
  align,
  children,
}: {
  id: string;
  label: string;
  align: 'start' | 'end';
  children: (close: () => void) => ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const close = () => document.getElementById(id)?.hidePopover();
  return (
    <div
      ref={ref}
      id={id}
      popover="auto"
      role="menu"
      aria-label={label}
      className={styles.menu}
      onToggle={(event) => {
        const menu = ref.current;
        const button = document.querySelector(`[popovertarget="${CSS.escape(id)}"]`);
        if (event.newState !== 'open' || !menu || !button) return;
        const anchor = button.getBoundingClientRect();
        const left = align === 'end' ? anchor.right - menu.offsetWidth : anchor.left;
        menu.style.left = `${Math.max(8, Math.min(left, window.innerWidth - menu.offsetWidth - 8))}px`;
        menu.style.top = `${Math.min(anchor.bottom + 4, window.innerHeight - menu.offsetHeight - 8)}px`;
        menu.querySelector<HTMLElement>('[role^=menuitem]')?.focus();
      }}
      onKeyDown={(event) => {
        const items = [...(ref.current?.querySelectorAll<HTMLElement>('[role^=menuitem]') ?? [])];
        const index = items.indexOf(document.activeElement as HTMLElement);
        const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
        if (!step) return;
        event.preventDefault();
        items[(index + step + items.length) % items.length]?.focus();
      }}
    >
      {children(close)}
    </div>
  );
}

/** A modal dialog (the browser's <dialog>): Escape or Cancel closes it. */
function Dialog({
  title,
  onClose,
  onSubmit,
  children,
}: {
  title: string;
  onClose: () => void;
  onSubmit: () => void;
  children: ReactNode;
}) {
  const titleId = useId();
  const open = (dialog: HTMLDialogElement | null) => {
    if (dialog && !dialog.open) dialog.showModal();
  };
  return (
    <dialog
      ref={open}
      className={styles.dialog}
      aria-labelledby={titleId}
      onClose={onClose}
      onCancel={onClose}
    >
      <form
        method="dialog"
        onSubmit={(event: FormEvent<HTMLFormElement>) => {
          event.preventDefault();
          onSubmit();
          onClose();
        }}
      >
        <h2 id={titleId} className={styles.dialogTitle}>
          {title}
        </h2>
        {children}
      </form>
    </dialog>
  );
}

function RenameDialog({
  spreadsheet,
  onClose,
  onRename,
}: {
  spreadsheet: SpreadsheetSummary;
  onClose: () => void;
  onRename: (title: string) => void;
}) {
  const [title, setTitle] = useState(spreadsheet.title);
  const trimmed = title.trim();
  return (
    <Dialog
      title="Rename"
      onClose={onClose}
      onSubmit={() => {
        if (trimmed && trimmed !== spreadsheet.title) onRename(trimmed);
      }}
    >
      <p className={styles.dialogText}>Please enter a new name for the item:</p>
      <input
        className={styles.dialogInput}
        aria-label="New name"
        value={title}
        maxLength={200}
        autoFocus
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => setTitle(event.target.value)}
      />
      <div className={styles.dialogActions}>
        <button type="button" className={styles.textButton} onClick={onClose}>
          Cancel
        </button>
        <button type="submit" className={styles.filledButton} disabled={!trimmed}>
          OK
        </button>
      </div>
    </Dialog>
  );
}

function ConfirmDialog({
  title,
  message,
  action,
  onClose,
  onConfirm,
}: {
  title: string;
  message: string;
  action: string;
  onClose: () => void;
  onConfirm: () => void;
}) {
  return (
    <Dialog title={title} onClose={onClose} onSubmit={onConfirm}>
      <p className={styles.dialogText}>{message}</p>
      <div className={styles.dialogActions}>
        <button type="button" className={styles.textButton} onClick={onClose}>
          Cancel
        </button>
        <button type="submit" className={styles.filledButton} autoFocus>
          {action}
        </button>
      </div>
    </Dialog>
  );
}
