import type { KeyboardEvent, PointerEvent, ReactNode } from 'react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import { Icon } from '@spreedsheet-ai/ui/Icon';
import styles from './SheetTabs.module.css';
import { ColorPalette } from './toolbar/ColorPalette.tsx';

export interface Sheet {
  id: number;
  name: string;
  /** The tab's colour (Change colour), if any; hidden sheets have no tab. */
  tab: { color: string | null; hidden: boolean };
}

interface SheetTabsProps {
  /** Without edit access: tabs only switch sheets (no adding, renaming, moving or menus). */
  readOnly?: boolean;
  /** Every sheet, hidden ones too. */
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
  /** Moves a sheet's tab to `index` among the tabs shown. */
  onMove: (id: number, index: number) => void;
  onColor: (id: number, color: string | null) => void;
  onHide: (id: number) => void;
  onUnhide: (id: number) => void;
  /** Copy to › New spreadsheet, or Existing spreadsheet (which asks which). */
  onCopy: (id: number, to: 'new' | 'existing') => void;
  onViewComments: () => void;
  /** At the bar's right end (the selection's quick sum). */
  children?: ReactNode;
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

type Submenu = 'copy' | 'color';

/**
 * How long the pointer rests on a menu item before its submenu opens (or the open one closes), as
 * in Sheets' menus, so passing over items on the way somewhere doesn't.
 */
const SUBMENU_DELAY_MS = 200;

/**
 * The bar under the grid, laid out as Sheets' (GM3): Add sheet and All sheets buttons, the tabs
 * (the shown one tinted, with its name in bold blue; each with its colour as a strip, and a menu
 * button), arrows to scroll them when they don't fit, and the quick sum at the right. A tab's
 * menu has Sheets' items: delete, duplicate, copy to, rename, change colour, hide, view comments
 * and move. Double-click renames; dragging a tab moves it; ←/→ go between tabs.
 */
export function SheetTabs({
  readOnly = false,
  sheets,
  activeSheetId,
  panelId,
  onSelect,
  onAdd,
  onRename,
  onDuplicate,
  onDelete,
  onMove,
  onColor,
  onHide,
  onUnhide,
  onCopy,
  onViewComments,
  children,
}: SheetTabsProps) {
  const tabListRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const allRef = useRef<HTMLDivElement>(null);
  const allButtonRef = useRef<HTMLButtonElement>(null);
  const [renaming, setRenaming] = useState<{ id: number; error: string | null } | null>(null);
  const [menuFor, setMenuFor] = useState<number | null>(null);
  const [submenu, setSubmenu] = useState<{ kind: Submenu; left: number; top: number } | null>(null);
  const [overflow, setOverflow] = useState({ left: false, right: false });
  // The drag is tracked in a ref (pointer events can outrun renders); state only draws it.
  const dragRef = useRef<TabDrag | null>(null);
  const [drag, setDragState] = useState<TabDrag | null>(null);
  const setDrag = (next: TabDrag | null) => {
    dragRef.current = next;
    setDragState(next);
  };
  const hoverTimer = useRef(0);
  const hovered = useRef<HTMLElement | null>(null);
  useEffect(() => () => clearTimeout(hoverTimer.current), []);
  /** Enter or Escape already ended renaming; the input's blur shouldn't commit again. */
  const renameEnded = useRef(false);
  const tabs = sheets.filter((sheet) => !sheet.tab.hidden);
  const index = tabs.findIndex((sheet) => sheet.id === activeSheetId);

  // Keep the active tab in view, e.g. after adding a sheet when the strip overflows (and again
  // once the scroll arrows show, as they take some of its width).
  const scrolls = overflow.left || overflow.right;
  useEffect(() => {
    tabListRef.current
      ?.querySelector('[data-selected]')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeSheetId, scrolls]);

  // The scroll arrows show when the tabs don't all fit.
  useLayoutEffect(() => {
    const list = tabListRef.current;
    if (!list) return;
    // Widths are fractional, so a pixel over doesn't count.
    const update = () => {
      const overflows = list.scrollWidth - list.clientWidth > 1;
      setOverflow({
        left: overflows && list.scrollLeft > 1,
        right: overflows && list.scrollLeft + list.clientWidth < list.scrollWidth - 1,
      });
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(list);
    list.addEventListener('scroll', update);
    return () => {
      observer.disconnect();
      list.removeEventListener('scroll', update);
    };
  }, [tabs.length]);

  const focusTab = (id: number) =>
    tabListRef.current?.querySelector<HTMLElement>(`[data-sheet-id="${id}"]`)?.focus();

  // Arrow keys, Home and End move between tabs and select them (WAI-ARIA tabs pattern).
  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.target instanceof HTMLInputElement) return;
    const targets: Record<string, number> = {
      ArrowLeft: index - 1,
      ArrowRight: index + 1,
      Home: 0,
      End: tabs.length - 1,
    };
    const target = targets[event.key];
    if (target === undefined) return;

    event.preventDefault();
    const sheet = tabs[(target + tabs.length) % tabs.length];
    onSelect(sheet.id);
    focusTab(sheet.id);
  }

  /** Opens a popover above `anchor` (the bar is at the bottom of the page). */
  function place(popover: HTMLElement, anchor: { left: number; top: number }) {
    popover.style.left = `${Math.max(8, Math.min(anchor.left, window.innerWidth - popover.offsetWidth - 8))}px`;
    popover.style.top = `${Math.max(8, anchor.top - popover.offsetHeight - 4)}px`;
  }

  function openMenu(id: number, anchor: { left: number; top: number }) {
    const menu = menuRef.current;
    if (!menu) return;
    setMenuFor(id);
    setSubmenu(null);
    menu.showPopover();
    place(menu, anchor);
    menu.querySelector<HTMLElement>('[role=menuitem]:not(:disabled)')?.focus();
  }

  function menuAction(action: () => void) {
    menuRef.current?.hidePopover();
    action();
  }

  function openSubmenu(kind: Submenu, item: HTMLElement) {
    clearTimeout(hoverTimer.current);
    const rect = item.getBoundingClientRect();
    setSubmenu({ kind, left: rect.right, top: rect.top - 6 });
  }

  /** The pointer moved onto a menu item: once it rests there, that item's submenu (or none). */
  function hoverItem(item: HTMLElement | null) {
    if (item === hovered.current) return;
    hovered.current = item;
    clearTimeout(hoverTimer.current);
    if (!item) return;
    const kind = item.dataset.submenu as Submenu | undefined;
    hoverTimer.current = window.setTimeout(() => {
      if (kind) openSubmenu(kind, item);
      else setSubmenu(null);
    }, SUBMENU_DELAY_MS);
  }

  function handleMenuKeyDown(event: KeyboardEvent<HTMLElement>) {
    const panel = (event.target as HTMLElement).closest<HTMLElement>('[data-panel]');
    if (!panel) return;
    const items = [
      ...panel.querySelectorAll<HTMLElement>(':scope > [role^=menuitem]:not(:disabled)'),
    ];
    const current = items.indexOf(document.activeElement as HTMLElement);
    const moves: Record<string, number> = {
      ArrowDown: current + 1,
      ArrowUp: current - 1,
      Home: 0,
      End: items.length - 1,
    };
    if (event.key in moves) {
      event.preventDefault();
      items[(moves[event.key] + items.length) % items.length]?.focus();
    } else if (event.key === 'ArrowRight' && document.activeElement?.hasAttribute('data-submenu')) {
      event.preventDefault();
      const item = document.activeElement as HTMLElement;
      openSubmenu(item.dataset.submenu as Submenu, item);
      requestAnimationFrame(() =>
        menuRef.current?.querySelector<HTMLElement>('[data-panel=sub] button')?.focus(),
      );
    } else if (event.key === 'ArrowLeft' && panel.dataset.panel === 'sub') {
      event.preventDefault();
      menuRef.current?.querySelector<HTMLElement>('[aria-expanded=true]')?.focus();
      setSubmenu(null);
    }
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
    if (event.button !== 0 || tabs.length < 2) return;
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
    const others = [...list.querySelectorAll<HTMLElement>('[data-tab-id]')].filter(
      (tab) => tab.dataset.tabId !== String(drag.id),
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
  const menuTab = tabs.findIndex((sheet) => sheet.id === menuId);
  const menuSheet = sheets.find((sheet) => sheet.id === menuId);

  return (
    <div className={styles.bar}>
      {!readOnly && (
        <button
          type="button"
          className={styles.roundButton}
          aria-label="Add Sheet"
          title="Add Sheet"
          onClick={onAdd}
        >
          <Icon name="add" />
        </button>
      )}
      <button
        ref={allButtonRef}
        type="button"
        className={styles.roundButton}
        aria-label="All Sheets"
        title="All Sheets"
        aria-haspopup="menu"
        onClick={() => {
          const list = allRef.current;
          const anchor = allButtonRef.current?.getBoundingClientRect();
          if (!list || !anchor) return;
          list.showPopover();
          place(list, { left: anchor.left, top: anchor.top });
          list.querySelector<HTMLElement>('[aria-checked=true], [role^=menuitem]')?.focus();
        }}
      >
        <Icon name="menu" />
      </button>
      <div
        ref={tabListRef}
        className={styles.tabs}
        role="tablist"
        aria-label="Sheets"
        onKeyDown={handleKeyDown}
      >
        {tabs.map((sheet) => {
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
            <div
              key={sheet.id}
              className={styles.tabWrap}
              role="presentation"
              data-tab-id={sheet.id}
              data-selected={selected ? '' : undefined}
              data-dragging={drag?.dragging && drag.id === sheet.id ? '' : undefined}
            >
              <button
                type="button"
                role="tab"
                className={styles.tab}
                aria-selected={selected}
                aria-controls={panelId}
                aria-haspopup={readOnly ? undefined : 'menu'}
                tabIndex={selected ? 0 : -1}
                data-sheet-id={sheet.id}
                onClick={() => onSelect(sheet.id)}
                onDoubleClick={() => !readOnly && setRenaming({ id: sheet.id, error: null })}
                onContextMenu={(event) => {
                  event.preventDefault();
                  onSelect(sheet.id);
                  if (!readOnly) openMenu(sheet.id, { left: event.clientX, top: event.clientY });
                }}
                onKeyDown={(event) => {
                  if (readOnly) return;
                  if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
                    event.preventDefault();
                    const rect = event.currentTarget.getBoundingClientRect();
                    openMenu(sheet.id, { left: rect.left, top: rect.top });
                  }
                }}
                onPointerDown={(event) => !readOnly && handleTabPointerDown(event, sheet.id)}
                onPointerMove={handleTabPointerMove}
                onPointerUp={handleTabPointerUp}
                onPointerCancel={() => setDrag(null)}
              >
                {sheet.name}
              </button>
              {!readOnly && (
                <button
                  type="button"
                  className={styles.options}
                  aria-label={`Options for ${sheet.name}`}
                  title="Sheet options"
                  aria-haspopup="menu"
                  tabIndex={-1}
                  onClick={(event) => {
                    onSelect(sheet.id);
                    const rect = event.currentTarget.getBoundingClientRect();
                    openMenu(sheet.id, { left: rect.left - 80, top: rect.top });
                  }}
                >
                  <Icon name="arrow_drop_down" />
                </button>
              )}
              {sheet.tab.color && (
                <span
                  className={styles.colorStrip}
                  style={{ background: sheet.tab.color }}
                  aria-hidden="true"
                />
              )}
            </div>
          );
        })}
        {drag?.dragging && (
          <div className={styles.dropMarker} style={{ left: drag.marker }} aria-hidden="true" />
        )}
      </div>
      {scrolls && (
        <div className={styles.scrollButtons}>
          <button
            type="button"
            className={styles.scrollButton}
            aria-label="Scroll sheets left"
            title="Scroll left"
            disabled={!overflow.left}
            onClick={() => tabListRef.current?.scrollBy({ left: -200, behavior: 'smooth' })}
          >
            <Icon name="chevron_left" size={18} />
          </button>
          <button
            type="button"
            className={styles.scrollButton}
            aria-label="Scroll sheets right"
            title="Scroll right"
            disabled={!overflow.right}
            onClick={() => tabListRef.current?.scrollBy({ left: 200, behavior: 'smooth' })}
          >
            <Icon name="chevron_right" size={18} />
          </button>
        </div>
      )}
      <div className={styles.status}>{children}</div>

      <div
        ref={allRef}
        popover="auto"
        role="menu"
        aria-label="All Sheets"
        className={styles.menu}
        data-panel="all"
        onKeyDown={handleMenuKeyDown}
      >
        {sheets.map((sheet) => (
          <button
            key={sheet.id}
            type="button"
            role="menuitemradio"
            aria-checked={sheet.id === activeSheetId}
            className={styles.menuItem}
            data-hidden={sheet.tab.hidden ? '' : undefined}
            onClick={() => {
              allRef.current?.hidePopover();
              if (sheet.tab.hidden) onUnhide(sheet.id);
              else onSelect(sheet.id);
            }}
          >
            <span className={styles.menuIcon}>
              {sheet.id === activeSheetId && <Icon name="check" />}
            </span>
            <span className={styles.menuLabel}>{sheet.name}</span>
            {sheet.tab.hidden && <span className={styles.menuDetail}>Hidden</span>}
          </button>
        ))}
      </div>

      <div
        ref={menuRef}
        popover="auto"
        role="menu"
        aria-label="Sheet"
        className={styles.menu}
        data-panel="main"
        onKeyDown={handleMenuKeyDown}
        onPointerOver={(event) => {
          const target = event.target as HTMLElement;
          // On the way into the open submenu, other items passed over don't count.
          if (target.closest('[data-panel=sub]')) hoverItem(null);
          else hoverItem(target.closest<HTMLElement>('[role=menuitem]'));
        }}
        onToggle={(event) => {
          if (event.newState === 'closed') {
            hoverItem(null);
            setMenuFor(null);
            setSubmenu(null);
          }
        }}
      >
        <MenuItem
          label="Delete"
          disabled={tabs.length < 2}
          onClick={() => menuAction(() => onDelete(menuId))}
        />
        <MenuItem label="Duplicate" onClick={() => menuAction(() => onDuplicate(menuId))} />
        <MenuItem
          label="Copy to"
          submenu="copy"
          expanded={submenu?.kind === 'copy'}
          onOpenSubmenu={openSubmenu}
        />
        <MenuItem
          label="Rename"
          onClick={() => menuAction(() => setRenaming({ id: menuId, error: null }))}
        />
        <MenuItem
          label="Change colour"
          submenu="color"
          expanded={submenu?.kind === 'color'}
          onOpenSubmenu={openSubmenu}
        />
        <MenuItem
          label="Hide sheet"
          disabled={tabs.length < 2}
          onClick={() => menuAction(() => onHide(menuId))}
        />
        <MenuItem label="View comments" onClick={() => menuAction(onViewComments)} />
        <div className={styles.separator} role="separator" />
        <MenuItem
          label="Move right"
          disabled={menuTab === -1 || menuTab === tabs.length - 1}
          onClick={() => menuAction(() => onMove(menuId, menuTab + 1))}
        />
        <MenuItem
          label="Move left"
          disabled={menuTab <= 0}
          onClick={() => menuAction(() => onMove(menuId, menuTab - 1))}
        />
        {submenu && (
          <div
            className={styles.submenu}
            role="menu"
            aria-label={submenu.kind === 'copy' ? 'Copy to' : 'Change colour'}
            data-panel="sub"
            style={{
              left: Math.min(submenu.left, window.innerWidth - 260),
              top: Math.min(submenu.top, window.innerHeight - 260),
            }}
          >
            {submenu.kind === 'copy' ? (
              <>
                <MenuItem
                  label="New spreadsheet"
                  onClick={() => menuAction(() => onCopy(menuId, 'new'))}
                />
                <MenuItem
                  label="Existing spreadsheet"
                  onClick={() => menuAction(() => onCopy(menuId, 'existing'))}
                />
              </>
            ) : (
              <ColorPalette
                label="Tab colour"
                value={menuSheet?.tab.color ?? undefined}
                resetLabel="Reset"
                onPick={(color) => menuAction(() => onColor(menuId, color ?? null))}
              />
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/** The statistic the quick sum shows, kept for next time as Sheets does. */
const QUICK_SUM_KEY = 'quickSum';

function savedStat(): string | null {
  try {
    return localStorage.getItem(QUICK_SUM_KEY);
  } catch {
    return null;
  }
}

/**
 * Sheets' quick sum, for the selection: one statistic (Sum when there are numbers, else Count,
 * until another is picked), and a menu of all of them to pick from.
 */
export function QuickSum({ stats }: { stats: readonly { label: string; value: string }[] }) {
  const menuRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [chosen, setChosen] = useState(savedStat);
  if (stats.length === 0) return null;
  const shown = stats.find((stat) => stat.label === chosen) ?? stats[0];

  function pick(label: string) {
    menuRef.current?.hidePopover();
    setChosen(label);
    try {
      localStorage.setItem(QUICK_SUM_KEY, label);
    } catch {
      // Not kept; it's still shown now.
    }
  }

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={styles.quickSum}
        aria-haspopup="menu"
        title="Explore"
        onClick={() => {
          const menu = menuRef.current;
          const anchor = buttonRef.current?.getBoundingClientRect();
          if (!menu || !anchor) return;
          menu.showPopover();
          menu.style.left = `${Math.max(8, anchor.right - menu.offsetWidth)}px`;
          menu.style.top = `${Math.max(8, anchor.top - menu.offsetHeight - 4)}px`;
          menu.querySelector<HTMLElement>('[aria-checked=true]')?.focus();
        }}
      >
        {shown.label}: {shown.value}
        <Icon name="arrow_drop_down" />
      </button>
      <div ref={menuRef} popover="auto" role="menu" aria-label="Quick sum" className={styles.menu}>
        {stats.map((stat) => (
          <button
            key={stat.label}
            type="button"
            role="menuitemradio"
            aria-checked={stat.label === shown.label}
            className={styles.menuItem}
            onClick={() => pick(stat.label)}
          >
            <span className={styles.menuIcon}>
              {stat.label === shown.label && <Icon name="check" />}
            </span>
            <span className={styles.menuLabel}>
              {stat.label}: {stat.value}
            </span>
          </button>
        ))}
      </div>
    </>
  );
}

function MenuItem({
  label,
  disabled,
  submenu,
  expanded,
  onClick,
  onOpenSubmenu,
}: {
  label: string;
  disabled?: boolean;
  submenu?: Submenu;
  expanded?: boolean;
  onClick?: () => void;
  onOpenSubmenu?: (kind: Submenu, item: HTMLElement) => void;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      className={styles.menuItem}
      disabled={disabled}
      aria-haspopup={submenu ? 'menu' : undefined}
      aria-expanded={submenu ? expanded : undefined}
      data-submenu={submenu}
      onClick={(event) => {
        if (submenu) onOpenSubmenu?.(submenu, event.currentTarget);
        else onClick?.();
      }}
    >
      <span className={styles.menuLabel}>{label}</span>
      {submenu && (
        <span className={styles.menuMore}>
          <Icon name="chevron_right" />
        </span>
      )}
    </button>
  );
}
