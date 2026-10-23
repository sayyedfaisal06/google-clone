import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import type { FormEvent, ReactNode } from 'react';
import { useId, useRef, useState } from 'react';
import { AccountButton } from '@spreedsheet-ai/ui/AccountButton';
import { Icon } from '@spreedsheet-ai/ui/Icon';

import { createDocument, deleteDocument, renameDocument, thumbnailUrl } from '../lib/documents.ts';
import type { DocumentSummary } from '../lib/documents.ts';
import { forgetOpened, openedTimes } from '../lib/recent.ts';
import { documentsQuery } from './documents-query.ts';
import styles from './Home.module.css';
import { Logo } from './Logo.tsx';

type Sort = 'opened' | 'modified' | 'title';
type View = 'grid' | 'list';

const SORTS: { value: Sort; label: string }[] = [
  { value: 'opened', label: 'Last opened by me' },
  { value: 'modified', label: 'Last modified' },
  { value: 'title', label: 'Title' },
];
const VIEW_KEY = 'spreedsheet-ai:docs-home-view';
const SORT_KEY = 'spreedsheet-ai:docs-home-sort';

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

/** "7:45 PM" today, else "Oct 20" (with the year if it isn't this one), as Docs' home shows. */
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

/** Docs' home groups recent files by how long ago. */
function period(time: number): string {
  const startOfToday = new Date().setHours(0, 0, 0, 0);
  const day = 86_400_000;
  if (time >= startOfToday) return 'Today';
  if (time >= startOfToday - 7 * day) return 'Previous 7 days';
  if (time >= startOfToday - 30 * day) return 'Previous 30 days';
  return 'Earlier';
}

interface Entry {
  document: DocumentSummary;
  /** When it was last opened in this browser, or changed (by anyone). */
  time: number;
  label: string;
}

/**
 * The home page (Docs' docs.google.com/document), laid out as the spreadsheet app's: start a new
 * document, or open a recent one from its card (a picture of its first page, its title and when it
 * was last opened here or changed). Cards can be searched, sorted, shown as a list, renamed and
 * removed.
 */
export function Home() {
  const { data: documents } = useSuspenseQuery(documentsQuery);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [search, setSearch] = useState('');
  const [view, setView] = useState<View>(() => stored(VIEW_KEY, ['grid', 'list'], 'grid'));
  const [sort, setSort] = useState<Sort>(() =>
    stored(SORT_KEY, ['opened', 'modified', 'title'], 'opened'),
  );
  const [renaming, setRenaming] = useState<DocumentSummary | null>(null);
  const [removing, setRemoving] = useState<DocumentSummary | null>(null);
  const sortMenuId = useId();
  const [opened] = useState(openedTimes);

  const create = useMutation({
    mutationFn: () => createDocument(),
    onSuccess: ({ id }) =>
      navigate({ to: '/document/d/$documentId/edit', params: { documentId: id } }),
  });
  const invalidate = () => queryClient.invalidateQueries({ queryKey: documentsQuery.queryKey });
  const rename = useMutation({
    mutationFn: ({ id, title }: { id: string; title: string }) => renameDocument(id, title),
    onSettled: invalidate,
  });
  const remove = useMutation({
    mutationFn: (id: string) => deleteDocument(id),
    onSuccess: (_result, id) => forgetOpened(id),
    onSettled: invalidate,
  });

  const query = search.trim().toLowerCase();
  const entries: Entry[] = documents
    .filter((d) => d.title.toLowerCase().includes(query))
    .map((document) => {
      const openedAt = sort === 'opened' ? opened[document.id] : undefined;
      const time = openedAt ?? document.updatedAt;
      return {
        document,
        time,
        label: `${openedAt === undefined ? 'Modified' : 'Opened'} ${shortTime(time)}`,
      };
    })
    .sort((a, b) =>
      sort === 'title' ? a.document.title.localeCompare(b.document.title) : b.time - a.time,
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
        <Link to="/" className={styles.brand} aria-label="Docs home">
          <Logo size={40} />
          <span className={styles.brandName}>Docs</span>
        </Link>
        <label className={styles.search}>
          <Icon name="search" size={24} />
          <input
            type="search"
            placeholder="Search"
            aria-label="Search documents"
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
            Start a new document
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
            <span className={styles.templateLabel}>Blank document</span>
          </button>
          {create.isError && (
            <p className={styles.error} role="alert">
              The document couldn&apos;t be made. Try again.
            </p>
          )}
        </div>
      </section>

      <main className={`${styles.content} ${styles.recent}`}>
        <div className={styles.recentHeader}>
          <h2 className={styles.recentTitle}>{query ? 'Search results' : 'Recent documents'}</h2>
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
            {query ? 'No documents match your search.' : 'No documents yet.'}
          </p>
        )}
        {view === 'list' && entries.length > 0 && (
          <div className={styles.listHeader} aria-hidden="true">
            <span>Name</span>
            <span>{sort === 'opened' ? 'Last opened by me' : 'Last modified'}</span>
          </div>
        )}
        {groups.map((group) => (
          <section key={group.name ?? 'all'} aria-label={group.name ?? 'Documents'}>
            {group.name && <h3 className={styles.period}>{group.name}</h3>}
            <ul className={view === 'grid' ? styles.grid : styles.list}>
              {group.entries.map((entry) => (
                <DocumentItem
                  key={entry.document.id}
                  entry={entry}
                  view={view}
                  onRename={() => setRenaming(entry.document)}
                  onRemove={() => setRemoving(entry.document)}
                />
              ))}
            </ul>
          </section>
        ))}
      </main>

      {renaming && (
        <RenameDialog
          document={renaming}
          onClose={() => setRenaming(null)}
          onRename={(title) => rename.mutate({ id: renaming.id, title })}
        />
      )}
      {removing && (
        <ConfirmDialog
          title="Remove document?"
          message={`"${removing.title}" will be deleted for everyone. This can't be undone.`}
          action="Remove"
          onClose={() => setRemoving(null)}
          onConfirm={() => remove.mutate(removing.id)}
        />
      )}
    </div>
  );
}

/** A document's card (or row, in the list): opens it, with a menu to rename or remove it. */
function DocumentItem({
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
  const { document, label } = entry;
  const menuId = useId();
  const [failed, setFailed] = useState(false);
  const image = failed ? null : thumbnailUrl(document);
  const link = (
    <Link
      to="/document/d/$documentId/edit"
      params={{ documentId: document.id }}
      preload={false}
      className={styles.itemLink}
      aria-label={`${document.title}, ${label}`}
    />
  );
  const menu = (
    <>
      <button
        type="button"
        className={styles.moreButton}
        aria-label={`More actions for ${document.title}`}
        title="More actions"
        aria-haspopup="menu"
        popoverTarget={menuId}
      >
        <Icon name="more_vert" />
      </button>
      <PopoverMenu id={menuId} label={`Actions for ${document.title}`} align="end">
        {(close) => (
          <>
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
            <button
              type="button"
              role="menuitem"
              className={styles.menuItem}
              onClick={() => {
                close();
                window.open(`/document/d/${encodeURIComponent(document.id)}/edit`, '_blank');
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
        <span className={styles.itemTitle}>{document.title}</span>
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
        <span className={styles.itemTitle}>{document.title}</span>
        <span className={styles.cardMeta}>
          <Logo size={16} />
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
  document,
  onClose,
  onRename,
}: {
  document: DocumentSummary;
  onClose: () => void;
  onRename: (title: string) => void;
}) {
  const [title, setTitle] = useState(document.title);
  const trimmed = title.trim();
  return (
    <Dialog
      title="Rename"
      onClose={onClose}
      onSubmit={() => {
        if (trimmed && trimmed !== document.title) onRename(trimmed);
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
