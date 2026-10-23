import type { ChangeEvent, KeyboardEvent } from 'react';
import { useEffect, useRef, useState } from 'react';
import { Icon } from '@spreedsheet-ai/ui/Icon';

import { parseTsv } from './grid/clipboard.ts';
import { parseCsv, sheetFromRows } from './grid/file-io.ts';
import { useWorkbook } from './grid/workbook-context.ts';
import { readXlsx } from './grid/xlsx.ts';
import styles from './MenuBar.module.css';
import { IMPORT_INPUT_ID, isSubmenu, useMenus } from './menus.ts';
import type { MenuEntry } from './menus.ts';

interface Position {
  left: number;
  top: number;
}

/**
 * The menu bar (File, Edit, View, …) as in Sheets, following the WAI-ARIA menubar pattern: ←/→
 * move between menus, ↓/Enter/Space open one, ↑/↓ move in it, → opens a submenu and ← closes it,
 * Escape closes, and while one is open, hovering another opens that instead.
 */
export function MenuBar() {
  const { workbook, controller } = useWorkbook();
  const menus = useMenus();

  /** File > Import: an .xlsx file's sheets, or a CSV/TSV file as one sheet, become new sheets. */
  async function handleImport(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    const name = file.name.replace(/\.[^.]+$/, '');
    try {
      if (/\.xlsx$/i.test(file.name)) {
        workbook.addSheets(await readXlsx(await file.arrayBuffer()));
      } else {
        const text = await file.text();
        const rows = /\.tsv$/i.test(file.name) ? parseTsv(text) : parseCsv(text);
        workbook.addSheets([{ name, ...sheetFromRows(rows) }]);
      }
    } catch {
      controller.showMessage(`"${file.name}" couldn't be read.`);
    }
  }
  // The open menu and where it shows (under its name), and its open submenu (by its item).
  const [openMenu, setOpenMenu] = useState<({ index: number } & Position) | null>(null);
  const [submenu, setSubmenu] = useState<({ index: number } & Position) | null>(null);
  const open = openMenu?.index ?? null;
  const [focus, setFocus] = useState(0);
  const barRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const submenuRef = useRef<HTMLDivElement>(null);

  const topItems = () => [
    ...(barRef.current?.querySelectorAll<HTMLElement>(':scope > button') ?? []),
  ];
  const itemsOf = (panel: HTMLElement | null) => [
    ...(panel?.querySelectorAll<HTMLElement>(':scope > [role^=menuitem]:not(:disabled)') ?? []),
  ];

  // Focus the first item of a menu when it opens, and close it on a click outside.
  useEffect(() => {
    if (open === null) return;
    itemsOf(menuRef.current)[0]?.focus();
    const close = (event: PointerEvent) => {
      const target = event.target as Node;
      if (
        !menuRef.current?.contains(target) &&
        !submenuRef.current?.contains(target) &&
        !barRef.current?.contains(target)
      ) {
        setOpenMenu(null);
        setSubmenu(null);
      }
    };
    document.addEventListener('pointerdown', close, true);
    return () => document.removeEventListener('pointerdown', close, true);
  }, [open]);

  function showMenu(index: number) {
    const count = menus.length;
    const next = (index + count) % count;
    const anchor = topItems()[next]?.getBoundingClientRect();
    setFocus(next);
    setSubmenu(null);
    if (anchor) setOpenMenu({ index: next, left: anchor.left, top: anchor.bottom + 2 });
  }

  function close(returnFocus = true) {
    if (returnFocus && open !== null) topItems()[open]?.focus();
    setOpenMenu(null);
    setSubmenu(null);
  }

  /** Opens the submenu of item `index` of the open menu, beside it. */
  function showSubmenu(index: number, element: HTMLElement, focusFirst: boolean) {
    const rect = element.getBoundingClientRect();
    setSubmenu({ index, left: rect.right, top: rect.top - 6 });
    if (focusFirst) requestAnimationFrame(() => itemsOf(submenuRef.current)[0]?.focus());
  }

  function handleBarKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (open !== null) return;
    const moves: Record<string, number> = {
      ArrowLeft: focus - 1,
      ArrowRight: focus + 1,
      Home: 0,
      End: menus.length - 1,
    };
    if (event.key in moves) {
      event.preventDefault();
      const next = (moves[event.key] + menus.length) % menus.length;
      setFocus(next);
      topItems()[next]?.focus();
    } else if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      showMenu(focus);
    }
  }

  function handleMenuKeyDown(event: KeyboardEvent<HTMLDivElement>, inSubmenu: boolean) {
    const items = itemsOf(event.currentTarget);
    const index = items.indexOf(document.activeElement as HTMLElement);
    const moves: Record<string, number> = {
      ArrowDown: index + 1,
      ArrowUp: index - 1,
      Home: 0,
      End: items.length - 1,
    };
    event.stopPropagation();
    if (event.key in moves) {
      event.preventDefault();
      items[(moves[event.key] + items.length) % items.length]?.focus();
    } else if (event.key === 'Escape' || (inSubmenu && event.key === 'ArrowLeft')) {
      event.preventDefault();
      if (inSubmenu) {
        menuRef.current?.querySelector<HTMLElement>('[aria-expanded=true]')?.focus();
        setSubmenu(null);
      } else close();
    } else if (event.key === 'ArrowRight' && !inSubmenu && open !== null) {
      event.preventDefault();
      const element = document.activeElement as HTMLElement;
      if (element.getAttribute('aria-haspopup') === 'menu') {
        showSubmenu(Number(element.dataset.index), element, true);
      } else showMenu(open + 1);
    } else if (event.key === 'ArrowLeft' && open !== null) {
      event.preventDefault();
      showMenu(open - 1);
    } else if (event.key === 'Tab') {
      close(false);
    }
  }

  function renderItems(items: MenuEntry[], inSubmenu: boolean) {
    return items.map((item, i) => {
      if (item === 'separator') {
        return <div key={`separator-${i}`} className={styles.separator} role="separator" />;
      }
      if (isSubmenu(item)) {
        return (
          <button
            key={item.label}
            type="button"
            role="menuitem"
            className={styles.item}
            aria-haspopup="menu"
            aria-expanded={submenu?.index === i}
            data-index={i}
            tabIndex={-1}
            onPointerEnter={(event) => showSubmenu(i, event.currentTarget, false)}
            onClick={(event) => showSubmenu(i, event.currentTarget, true)}
          >
            <span className={styles.icon}>{item.icon && <Icon name={item.icon} />}</span>
            <span className={styles.label}>{item.label}</span>
            <span className={styles.more}>
              <Icon name="chevron_right" />
            </span>
          </button>
        );
      }
      return (
        <button
          key={item.label}
          type="button"
          role={item.checked === undefined ? 'menuitem' : 'menuitemradio'}
          aria-checked={item.checked}
          className={styles.item}
          disabled={item.disabled}
          tabIndex={-1}
          onPointerEnter={() => {
            if (!inSubmenu) setSubmenu(null);
          }}
          onClick={() => {
            close(false);
            item.action();
          }}
        >
          <span className={styles.icon}>
            {item.checked ? <Icon name="check" /> : item.icon && <Icon name={item.icon} />}
          </span>
          <span className={styles.label}>{item.label}</span>
          {item.shortcut && <span className={styles.shortcut}>{item.shortcut}</span>}
        </button>
      );
    });
  }

  const openItems = openMenu ? menus[openMenu.index].items : [];
  const openSubmenu = submenu ? openItems[submenu.index] : null;

  return (
    <>
      <input
        id={IMPORT_INPUT_ID}
        type="file"
        accept=".xlsx,.csv,.tsv,.txt,text/csv"
        hidden
        onChange={(event) => void handleImport(event)}
      />
      <div
        ref={barRef}
        className={styles.bar}
        role="menubar"
        aria-label="Menu"
        onKeyDown={handleBarKeyDown}
      >
        {menus.map((menu, i) => (
          <button
            key={menu.label}
            type="button"
            role="menuitem"
            className={styles.top}
            aria-haspopup="menu"
            aria-expanded={open === i}
            tabIndex={i === focus ? 0 : -1}
            onClick={() => (open === i ? close() : showMenu(i))}
            onPointerEnter={() => {
              if (open !== null && open !== i) showMenu(i);
            }}
          >
            {menu.label}
          </button>
        ))}
      </div>
      {openMenu && (
        <div
          ref={menuRef}
          className={styles.menu}
          role="menu"
          aria-label={menus[openMenu.index].label}
          style={{ left: openMenu.left, top: openMenu.top }}
          onKeyDown={(event) => handleMenuKeyDown(event, false)}
        >
          {renderItems(openItems, false)}
        </div>
      )}
      {submenu && openSubmenu && isSubmenu(openSubmenu) && (
        <div
          ref={submenuRef}
          className={styles.menu}
          role="menu"
          aria-label={openSubmenu.label}
          style={{
            left: Math.min(submenu.left, window.innerWidth - 300),
            top: Math.max(
              8,
              Math.min(submenu.top, window.innerHeight - 34 * openSubmenu.items.length),
            ),
          }}
          onKeyDown={(event) => handleMenuKeyDown(event, true)}
        >
          {renderItems(openSubmenu.items, true)}
        </div>
      )}
    </>
  );
}
