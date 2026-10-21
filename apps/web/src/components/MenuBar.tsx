import type { ChangeEvent, KeyboardEvent } from 'react';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { parseTsv } from './grid/clipboard.ts';
import { download, parseCsv, sheetFromRows, toCsv } from './grid/file-io.ts';
import { useWorkbook } from './grid/workbook-context.ts';
import { readXlsx, writeXlsx } from './grid/xlsx.ts';
import styles from './MenuBar.module.css';

/** A menu command; `checked` makes it a radio item (e.g. the zoom levels). */
export interface MenuCommand {
  label: string;
  shortcut?: string;
  checked?: boolean;
  disabled?: boolean;
  action: () => void;
}

export type MenuEntry = MenuCommand | 'separator';

export interface Menu {
  label: string;
  items: MenuEntry[];
}

const IS_MAC = /Mac|iPhone|iPad/.test(navigator.userAgent);
const MOD = IS_MAC ? '⌘' : 'Ctrl+';
const ZOOMS = [0.5, 0.75, 0.9, 1, 1.25, 1.5, 2];

/** The commands each menu shows (they act on the shown sheet's grid through the controller). */
function useMenus(importFile: () => void): Menu[] {
  const { workbook, controller, sync } = useWorkbook();
  const state = useSyncExternalStore(controller.subscribe, controller.getState);
  const { title } = useSyncExternalStore(sync.subscribe, sync.getState);
  const disabled = !state.active;
  const command = (label: string, action: () => void, shortcut?: string): MenuCommand => ({
    label,
    action,
    shortcut,
    disabled,
  });
  return [
    {
      label: 'File',
      items: [
        command('Import…', importFile),
        'separator',
        command('Version history', () => controller.openPanel('version-history')),
        'separator',
        command('Download as Excel (.xlsx)', () => {
          writeXlsx(workbook)
            .then((blob) => download(blob, `${title}.xlsx`))
            .catch(() => controller.showMessage("The file couldn't be made."));
        }),
        command('Download as CSV (this sheet)', () => {
          const sheet = workbook.activeSheet;
          download(new Blob([toCsv(sheet)], { type: 'text/csv' }), `${sheet.name}.csv`);
        }),
        'separator',
        command('Print', () => controller.print(), `${MOD}P`),
      ],
    },
    {
      label: 'Edit',
      items: [
        command('Undo', () => controller.undo(), `${MOD}Z`),
        command('Redo', () => controller.redo(), IS_MAC ? '⌘⇧Z' : 'Ctrl+Y'),
        'separator',
        command(
          'Find and replace',
          () => controller.openFinder('replace'),
          IS_MAC ? '⌘⇧H' : 'Ctrl+H',
        ),
      ],
    },
    {
      label: 'View',
      items: ZOOMS.map((zoom) => ({
        label: `Zoom ${Math.round(zoom * 100)}%`,
        checked: state.zoom === zoom,
        disabled,
        action: () => controller.setZoom(zoom),
      })),
    },
    {
      label: 'Insert',
      items: [
        command('Rows above', () => controller.insertLines('rows', false)),
        command('Rows below', () => controller.insertLines('rows', true)),
        command('Columns left', () => controller.insertLines('columns', false)),
        command('Columns right', () => controller.insertLines('columns', true)),
        'separator',
        command('Sheet', () => workbook.addSheet()),
        'separator',
        command('Chart', () => controller.insertChart()),
        'separator',
        command('Checkbox', () => controller.insertCheckbox()),
        command('Dropdown', () => controller.insertDropdown()),
        'separator',
        command('Comment', () => controller.insertComment(), IS_MAC ? '⌘⌥M' : 'Ctrl+Alt+M'),
        command('Note', () => controller.editNote(), IS_MAC ? '⇧F2' : 'Shift+F2'),
      ],
    },
    {
      label: 'Format',
      items: [
        command('Conditional formatting', () => controller.openPanel('conditional-formatting')),
        'separator',
        command('Clear formatting', () => controller.clearFormatting(), `${MOD}\\`),
      ],
    },
    {
      label: 'Data',
      items: [
        command('Sort sheet A → Z', () => controller.sortBy(true, true)),
        command('Sort sheet Z → A', () => controller.sortBy(false, true)),
        command('Sort range A → Z', () => controller.sortBy(true, false)),
        command('Sort range Z → A', () => controller.sortBy(false, false)),
        'separator',
        command(state.filtered ? 'Remove filter' : 'Create a filter', () =>
          controller.toggleFilter(),
        ),
        command('Named ranges', () => controller.openPanel('named-ranges')),
        command('Data validation', () => controller.openPanel('data-validation')),
      ],
    },
  ];
}

/**
 * The menu bar (File, Edit, View, …) as in Sheets, following the WAI-ARIA menubar pattern: ←/→
 * move between menus, ↓/Enter/Space open one, ↑/↓ move in it, Escape closes it, and while one is
 * open, hovering another opens that instead.
 */
export function MenuBar() {
  const { workbook, controller } = useWorkbook();
  const fileRef = useRef<HTMLInputElement>(null);
  const menus = useMenus(() => fileRef.current?.click());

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
  // The open menu, and where it shows (under its name).
  const [openMenuState, setOpenMenu] = useState<{
    index: number;
    left: number;
    top: number;
  } | null>(null);
  const open = openMenuState?.index ?? null;
  const [focus, setFocus] = useState(0);
  const barRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const topItems = () => [
    ...(barRef.current?.querySelectorAll<HTMLElement>(':scope > button') ?? []),
  ];
  const menuItems = () => [
    ...(menuRef.current?.querySelectorAll<HTMLElement>('[role^=menuitem]:not(:disabled)') ?? []),
  ];

  // Focus the first item of a menu when it opens, and close it on a click outside.
  useEffect(() => {
    if (open === null) return;
    menuItems()[0]?.focus();
    const close = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!menuRef.current?.contains(target) && !barRef.current?.contains(target)) {
        setOpenMenu(null);
      }
    };
    document.addEventListener('pointerdown', close, true);
    return () => document.removeEventListener('pointerdown', close, true);
  }, [open]);

  function openMenu(index: number) {
    const count = menus.length;
    const next = (index + count) % count;
    const anchor = topItems()[next]?.getBoundingClientRect();
    setFocus(next);
    if (anchor) setOpenMenu({ index: next, left: anchor.left, top: anchor.bottom + 2 });
  }

  function close(returnFocus = true) {
    if (returnFocus && open !== null) topItems()[open]?.focus();
    setOpenMenu(null);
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
      openMenu(focus);
    }
  }

  function handleMenuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const items = menuItems();
    const index = items.indexOf(document.activeElement as HTMLElement);
    const moves: Record<string, number> = {
      ArrowDown: index + 1,
      ArrowUp: index - 1,
      Home: 0,
      End: items.length - 1,
    };
    if (event.key in moves) {
      event.preventDefault();
      items[(moves[event.key] + items.length) % items.length]?.focus();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      close();
    } else if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && open !== null) {
      event.preventDefault();
      openMenu(open + (event.key === 'ArrowLeft' ? -1 : 1));
    } else if (event.key === 'Tab') {
      close(false);
    }
  }

  return (
    <>
      <input
        ref={fileRef}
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
            onClick={() => (open === i ? close() : openMenu(i))}
            onPointerEnter={() => {
              if (open !== null && open !== i) openMenu(i);
            }}
          >
            {menu.label}
          </button>
        ))}
      </div>
      {openMenuState && (
        <div
          ref={menuRef}
          className={styles.menu}
          role="menu"
          aria-label={menus[openMenuState.index].label}
          style={{ left: openMenuState.left, top: openMenuState.top }}
          onKeyDown={handleMenuKeyDown}
        >
          {menus[openMenuState.index].items.map((item, i) =>
            item === 'separator' ? (
              <div key={`separator-${i}`} className={styles.separator} role="separator" />
            ) : (
              <button
                key={item.label}
                type="button"
                role={item.checked === undefined ? 'menuitem' : 'menuitemradio'}
                aria-checked={item.checked}
                className={styles.item}
                disabled={item.disabled}
                tabIndex={-1}
                onClick={() => {
                  close(false);
                  item.action();
                }}
              >
                <span className={styles.check} aria-hidden="true">
                  {item.checked ? '✓' : ''}
                </span>
                <span className={styles.label}>{item.label}</span>
                {item.shortcut && <span className={styles.shortcut}>{item.shortcut}</span>}
              </button>
            ),
          )}
        </div>
      )}
    </>
  );
}
