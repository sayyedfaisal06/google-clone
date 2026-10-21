import type { KeyboardEvent, PointerEvent } from 'react';
import { useEffect, useRef, useState } from 'react';

import styles from './SheetTabs.module.css';

export interface Sheet {
  id: number;
  name: string;
}

interface SheetTabsProps {
  sheets: readonly Sheet[];
  activeSheetId: number;
  /** Id of the element that shows the active sheet. */
  panelId: string;
  onSelect: (id: number) => void;
  onAdd: () => void;
  /** Renames a sheet; returns why the name can't be used, or `null` once renamed. */
  onRename: (id: number, name: string) => string | null;
  onDuplicate: (id: number) => void;
  onDelete: (id: number) => void;
  /** Moves a sheet's tab to `index`. */
  onMove: (id: number, index: number) => void;
}

/** A tab being dragged to a new place; `index` is where it would go. */
interface TabDrag {
  id: number;
  pointerId: number;
  startX: number;
  dragging: boolean;
  index: number;
  /** Where the drop marker is, in px from the tab strip's left edge. */
  marker: number;
}

export function SheetTabs({
  sheets,
  activeSheetId,
  panelId,
  onSelect,
  onAdd,
  onRename,
  onDuplicate,
  onDelete,
  onMove,
}: SheetTabsProps) {
  const tabListRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [renaming, setRenaming] = useState<{ id: number; error: string | null } | null>(null);
  const [menuFor, setMenuFor] = useState<number | null>(null);
  // The drag is tracked in a ref (pointer events can outrun renders); state only draws it.
  const dragRef = useRef<TabDrag | null>(null);
  const [drag, setDragState] = useState<TabDrag | null>(null);
  const setDrag = (next: TabDrag | null) => {
    dragRef.current = next;
    setDragState(next);
  };
  /** Enter or Escape already ended renaming; the input's blur shouldn't commit again. */
  const renameEnded = useRef(false);
  const index = sheets.findIndex((sheet) => sheet.id === activeSheetId);

  // Keep the active tab in view, e.g. after adding a sheet when the strip overflows.
  useEffect(() => {
    tabListRef.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeSheetId]);

  const focusTab = (id: number) =>
    tabListRef.current?.querySelector<HTMLElement>(`[data-sheet-id="${id}"]`)?.focus();

  // Arrow keys, Home and End move between tabs and select them (WAI-ARIA tabs pattern).
  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.target instanceof HTMLInputElement) return;
    const targets: Record<string, number> = {
      ArrowLeft: index - 1,
      ArrowRight: index + 1,
      Home: 0,
      End: sheets.length - 1,
    };
    const target = targets[event.key];
    if (target === undefined) return;

    event.preventDefault();
    const sheet = sheets[(target + sheets.length) % sheets.length];
    onSelect(sheet.id);
    focusTab(sheet.id);
  }

  /** Opens the sheet menu above `anchor` (the tab strip is at the bottom of the page). */
  function openMenu(id: number, anchor: { left: number; top: number }) {
    const menu = menuRef.current;
    if (!menu) return;
    setMenuFor(id);
    menu.showPopover();
    menu.style.left = `${Math.max(8, Math.min(anchor.left, window.innerWidth - menu.offsetWidth - 8))}px`;
    menu.style.top = `${Math.max(8, anchor.top - menu.offsetHeight - 4)}px`;
    menu.querySelector<HTMLElement>('[role=menuitem]:not(:disabled)')?.focus();
  }

  function menuAction(action: () => void) {
    menuRef.current?.hidePopover();
    action();
  }

  function handleMenuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const items = [
      ...event.currentTarget.querySelectorAll<HTMLElement>('[role=menuitem]:not(:disabled)'),
    ];
    const current = items.indexOf(document.activeElement as HTMLElement);
    const move = { ArrowDown: current + 1, ArrowUp: current - 1, Home: 0, End: items.length - 1 }[
      event.key
    ];
    if (move === undefined) return;
    event.preventDefault();
    items[(move + items.length) % items.length]?.focus();
  }

  function finishRename(id: number, name: string, commit: boolean) {
    if (commit) {
      const error = onRename(id, name);
      if (error) {
        setRenaming({ id, error });
        return;
      }
    }
    renameEnded.current = true;
    setRenaming(null);
    // Wait for the tab to come back in place of the input.
    requestAnimationFrame(() => focusTab(id));
  }

  function handleTabPointerDown(event: PointerEvent<HTMLButtonElement>, id: number) {
    if (event.button !== 0 || sheets.length < 2) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    setDrag({
      id,
      pointerId: event.pointerId,
      startX: event.clientX,
      dragging: false,
      index: 0,
      marker: 0,
    });
  }

  /** Where a dragged tab would go: after every other tab whose middle is left of the pointer. */
  function handleTabPointerMove(event: PointerEvent<HTMLButtonElement>) {
    const list = tabListRef.current;
    const drag = dragRef.current;
    if (!drag || event.pointerId !== drag.pointerId || !list) return;
    if (!drag.dragging && Math.abs(event.clientX - drag.startX) < 5) return;
    const others = [...list.querySelectorAll<HTMLElement>('[role=tab]')].filter(
      (tab) => tab.dataset.sheetId !== String(drag.id),
    );
    const rects = others.map((tab) => tab.getBoundingClientRect());
    const target = rects.filter((rect) => rect.left + rect.width / 2 < event.clientX).length;
    const origin = list.getBoundingClientRect().left - list.scrollLeft;
    const marker = target === 0 ? rects[0].left - origin - 2 : rects[target - 1].right - origin + 2;
    setDrag({ ...drag, dragging: true, index: target, marker });
  }

  function handleTabPointerUp(event: PointerEvent<HTMLButtonElement>) {
    const drag = dragRef.current;
    if (!drag || event.pointerId !== drag.pointerId) return;
    setDrag(null);
    if (drag.dragging) onMove(drag.id, drag.index);
  }

  // The menu always has its items, so it has its full size when it's placed.
  const menuId = menuFor ?? activeSheetId;
  const menuSheet = sheets.findIndex((sheet) => sheet.id === menuId);

  return (
    <div className={styles.bar}>
      <button type="button" className={styles.addButton} aria-label="Add sheet" onClick={onAdd}>
        <PlusIcon />
      </button>
      <div
        ref={tabListRef}
        className={styles.tabs}
        role="tablist"
        aria-label="Sheets"
        onKeyDown={handleKeyDown}
      >
        {sheets.map((sheet) => {
          const selected = sheet.id === activeSheetId;
          if (renaming?.id === sheet.id) {
            return (
              <input
                key={sheet.id}
                className={styles.rename}
                aria-label="Sheet name"
                aria-invalid={renaming.error !== null}
                title={renaming.error ?? undefined}
                defaultValue={sheet.name}
                autoFocus
                onFocus={(event) => {
                  renameEnded.current = false;
                  event.currentTarget.select();
                }}
                onChange={() => renaming.error && setRenaming({ id: sheet.id, error: null })}
                onKeyDown={(event) => {
                  if (event.key === 'Enter')
                    finishRename(sheet.id, event.currentTarget.value, true);
                  if (event.key === 'Escape') finishRename(sheet.id, '', false);
                }}
                onBlur={(event) => {
                  // Clicking away commits a good name and gives up on a bad one.
                  if (renameEnded.current) return;
                  onRename(sheet.id, event.currentTarget.value);
                  setRenaming(null);
                }}
              />
            );
          }
          return (
            <div key={sheet.id} className={styles.tabWrap} role="presentation">
              <button
                type="button"
                role="tab"
                className={styles.tab}
                aria-selected={selected}
                aria-controls={panelId}
                aria-haspopup="menu"
                tabIndex={selected ? 0 : -1}
                data-sheet-id={sheet.id}
                data-dragging={drag?.dragging && drag.id === sheet.id ? '' : undefined}
                onClick={() => onSelect(sheet.id)}
                onDoubleClick={() => setRenaming({ id: sheet.id, error: null })}
                onContextMenu={(event) => {
                  event.preventDefault();
                  onSelect(sheet.id);
                  openMenu(sheet.id, { left: event.clientX, top: event.clientY });
                }}
                onKeyDown={(event) => {
                  if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
                    event.preventDefault();
                    const rect = event.currentTarget.getBoundingClientRect();
                    openMenu(sheet.id, { left: rect.left, top: rect.top });
                  }
                }}
                onPointerDown={(event) => handleTabPointerDown(event, sheet.id)}
                onPointerMove={handleTabPointerMove}
                onPointerUp={handleTabPointerUp}
                onPointerCancel={() => setDrag(null)}
              >
                {sheet.name}
              </button>
              {selected && (
                <button
                  type="button"
                  className={styles.options}
                  aria-label={`Options for ${sheet.name}`}
                  aria-haspopup="menu"
                  tabIndex={-1}
                  onClick={(event) => {
                    const rect = event.currentTarget.getBoundingClientRect();
                    openMenu(sheet.id, { left: rect.left, top: rect.top });
                  }}
                >
                  <ChevronIcon />
                </button>
              )}
            </div>
          );
        })}
        {drag?.dragging && (
          <div className={styles.dropMarker} style={{ left: drag.marker }} aria-hidden="true" />
        )}
      </div>
      <div
        ref={menuRef}
        popover="auto"
        role="menu"
        aria-label="Sheet"
        className={styles.menu}
        onKeyDown={handleMenuKeyDown}
        onToggle={(event) => {
          if (event.newState === 'closed') setMenuFor(null);
        }}
      >
        <MenuItem
          label="Rename"
          onClick={() => menuAction(() => setRenaming({ id: menuId, error: null }))}
        />
        <MenuItem label="Duplicate" onClick={() => menuAction(() => onDuplicate(menuId))} />
        <MenuItem
          label="Delete"
          disabled={sheets.length < 2}
          onClick={() => menuAction(() => onDelete(menuId))}
        />
        <MenuItem
          label="Move right"
          disabled={menuSheet === sheets.length - 1}
          onClick={() => menuAction(() => onMove(menuId, menuSheet + 1))}
        />
        <MenuItem
          label="Move left"
          disabled={menuSheet === 0}
          onClick={() => menuAction(() => onMove(menuId, menuSheet - 1))}
        />
      </div>
    </div>
  );
}

function MenuItem({
  label,
  disabled,
  onClick,
}: {
  label: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      className={styles.menuItem}
      disabled={disabled}
      onClick={onClick}
    >
      {label}
    </button>
  );
}

function PlusIcon() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

function ChevronIcon() {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 10 10"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      aria-hidden="true"
    >
      <path d="M2 4l3 3 3-3" />
    </svg>
  );
}
