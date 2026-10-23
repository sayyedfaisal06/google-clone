import { useNavigate } from '@tanstack/react-router';
import { useSyncExternalStore } from 'react';
import type { IconName } from '@spreedsheet-ai/ui/Icon';

import { createSpreadsheet } from '../lib/spreadsheets.ts';
import { download, toCsv } from './grid/file-io.ts';
import type { FormatType, TextRotation } from './grid/format.ts';
import { columnLabel } from './grid/labels.ts';
import { useWorkbook } from './grid/workbook-context.ts';
import { writeXlsx } from './grid/xlsx.ts';

/** A menu command; `checked` makes it a radio item (e.g. the zoom levels). */
export interface MenuCommand {
  label: string;
  shortcut?: string;
  icon?: IconName;
  checked?: boolean;
  disabled?: boolean;
  /** It changes nothing, so it's there without edit access too (otherwise it's greyed out). */
  viewer?: boolean;
  action: () => void;
}

/** A menu inside a menu (Format > Number, …). */
export interface Submenu {
  label: string;
  icon?: IconName;
  items: MenuEntry[];
}

export type MenuEntry = MenuCommand | Submenu | 'separator';

export interface Menu {
  label: string;
  items: MenuEntry[];
}

export function isSubmenu(entry: MenuEntry): entry is Submenu {
  return entry !== 'separator' && 'items' in entry;
}

/** The hidden file input File > Import opens (rendered by the menu bar). */
export const IMPORT_INPUT_ID = 'spreadsheet-import';

const IS_MAC = /Mac|iPhone|iPad/.test(navigator.userAgent);
const MOD = IS_MAC ? '⌘' : 'Ctrl+';
const ALT = IS_MAC ? '⌥' : 'Alt+';
const SHIFT = IS_MAC ? '⇧' : 'Shift+';
export const ZOOMS = [0.5, 0.75, 0.9, 1, 1.25, 1.5, 2];
/** Insert > Function and the toolbar's Σ: the functions Sheets lists first. */
export const COMMON_FUNCTIONS = ['SUM', 'AVERAGE', 'COUNT', 'MAX', 'MIN'];

/** Format > Rotation and the toolbar's rotation menu, as Sheets lists them. */
export const ROTATIONS: { value: TextRotation | undefined; label: string; icon: IconName }[] = [
  { value: undefined, label: 'None', icon: 'text_rotation_none' },
  { value: 45, label: 'Tilt up', icon: 'text_rotation_angleup' },
  { value: -45, label: 'Tilt down', icon: 'text_rotation_angledown' },
  { value: 'vertical', label: 'Stack vertically', icon: 'text_rotate_vertical' },
  { value: 90, label: 'Rotate up', icon: 'text_rotate_up' },
  { value: -90, label: 'Rotate down', icon: 'text_rotation_down' },
];

export const NUMBER_FORMATS: ({ type: FormatType; label: string; example?: string } | null)[] = [
  { type: 'general', label: 'Automatic' },
  { type: 'text', label: 'Plain text' },
  null,
  { type: 'number', label: 'Number', example: '1,000.12' },
  { type: 'percent', label: 'Percent', example: '10.12%' },
  { type: 'scientific', label: 'Scientific', example: '1.01E+03' },
  null,
  { type: 'currency', label: 'Currency', example: '$1,000.12' },
  null,
  { type: 'date', label: 'Date', example: '9/26/2008' },
  { type: 'time', label: 'Time', example: '3:59:00 PM' },
  { type: 'datetime', label: 'Date time', example: '9/26/2008 15:59:00' },
];

/**
 * The menus, as Sheets organizes them (File, Edit, View, Insert, Format, Data), with the commands
 * this app has. They act on the shown sheet's grid through the controller.
 */
export function useMenus(): Menu[] {
  const { workbook, controller, sync } = useWorkbook();
  const state = useSyncExternalStore(controller.subscribe, controller.getState);
  const { title } = useSyncExternalStore(sync.subscribe, sync.getState);
  const navigate = useNavigate();
  const disabled = !state.active;
  const format = state.format ?? {};
  // Without edit access (viewers, commenters), commands that change the spreadsheet are greyed out.
  const command = (
    label: string,
    action: () => void,
    options: Omit<MenuCommand, 'label' | 'action'> = {},
  ): MenuCommand => ({
    label,
    action,
    disabled: disabled || (!workbook.canEdit && !options.viewer),
    ...options,
  });
  const active = controller.selection()?.active;
  const range = controller.selectionRange() ?? { top: 0, bottom: 0, left: 0, right: 0 };
  const rows = range.bottom - range.top + 1;
  const columns = range.right - range.left + 1;
  const sheet = workbook.activeSheet;

  return [
    {
      label: 'File',
      items: [
        command(
          'New spreadsheet',
          () => {
            void createSpreadsheet().then(({ id }) =>
              navigate({
                to: '/spreadsheets/d/$spreadsheetId/edit',
                params: { spreadsheetId: id },
              }),
            );
          },
          { icon: 'add', viewer: true },
        ),
        command('Open', () => void navigate({ to: '/' }), { icon: 'table_view', viewer: true }),
        command('Import', () => document.getElementById(IMPORT_INPUT_ID)?.click()),
        'separator',
        command(
          'Rename',
          () => document.querySelector<HTMLInputElement>('input[aria-label="Rename"]')?.focus(),
          { icon: 'drive_file_rename_outline' },
        ),
        'separator',
        {
          label: 'Download',
          items: [
            command(
              'Microsoft Excel (.xlsx)',
              () => {
                writeXlsx(workbook)
                  .then((blob) => download(blob, `${title}.xlsx`))
                  .catch(() => controller.showMessage("The file couldn't be made."));
              },
              { viewer: true },
            ),
            command(
              'Comma-separated values (.csv, current sheet)',
              () => {
                download(
                  new Blob([toCsv(sheet)], { type: 'text/csv' }),
                  `${title} - ${sheet.name}.csv`,
                );
              },
              { viewer: true },
            ),
          ],
        },
        'separator',
        {
          label: 'Version history',
          icon: 'history',
          items: [
            command('Name current version', () => controller.openPanel('version-history')),
            command('See version history', () => controller.openPanel('version-history')),
          ],
        },
        'separator',
        command('Print', () => controller.print(), {
          icon: 'print',
          shortcut: `${MOD}P`,
          viewer: true,
        }),
      ],
    },
    {
      label: 'Edit',
      items: [
        command('Undo', () => controller.undo(), { icon: 'undo', shortcut: `${MOD}Z` }),
        command('Redo', () => controller.redo(), {
          icon: 'redo',
          shortcut: IS_MAC ? '⌘⇧Z' : 'Ctrl+Y',
        }),
        'separator',
        {
          label: 'Delete',
          icon: 'delete',
          items: [
            command(rows === 1 ? 'Row' : `Rows ${range.top + 1} – ${range.bottom + 1}`, () =>
              controller.deleteLines('rows'),
            ),
            command(
              columns === 1
                ? 'Column'
                : `Columns ${columnLabel(range.left)} – ${columnLabel(range.right)}`,
              () => controller.deleteLines('columns'),
            ),
          ],
        },
        'separator',
        command(
          workbook.canEdit ? 'Find and replace' : 'Find',
          () => controller.openFinder(workbook.canEdit ? 'replace' : 'find'),
          {
            viewer: true,
            icon: 'search',
            shortcut: IS_MAC ? '⌘⇧H' : 'Ctrl+H',
          },
        ),
      ],
    },
    {
      label: 'View',
      items: [
        {
          label: 'Freeze',
          items: [
            command('No rows', () => controller.freeze('rows', 0)),
            command('1 row', () => controller.freeze('rows', 1)),
            command('2 rows', () => controller.freeze('rows', 2)),
            command(`Up to row ${(active?.bottom ?? 0) + 1}`, () =>
              controller.freeze('rows', 'selection'),
            ),
            'separator',
            command('No columns', () => controller.freeze('columns', 0)),
            command('1 column', () => controller.freeze('columns', 1)),
            command('2 columns', () => controller.freeze('columns', 2)),
            command(`Up to column ${columnLabel(active?.right ?? 0)}`, () =>
              controller.freeze('columns', 'selection'),
            ),
          ],
        },
        'separator',
        {
          label: 'Zoom',
          items: ZOOMS.map((zoom) =>
            command(`${Math.round(zoom * 100)}%`, () => controller.setZoom(zoom), {
              checked: state.zoom === zoom,
              viewer: true,
            }),
          ),
        },
        'separator',
        command(
          state.menusHidden ? 'Show the menus' : 'Hide the menus',
          () => controller.toggleMenus(),
          { shortcut: IS_MAC ? '⌃⇧F' : 'Ctrl+Shift+F', disabled: false },
        ),
      ],
    },
    {
      label: 'Insert',
      items: [
        {
          label: 'Rows',
          items: [
            command(`Insert ${rows} row${rows === 1 ? '' : 's'} above`, () =>
              controller.insertLines('rows', false),
            ),
            command(`Insert ${rows} row${rows === 1 ? '' : 's'} below`, () =>
              controller.insertLines('rows', true),
            ),
          ],
        },
        {
          label: 'Columns',
          items: [
            command(`Insert ${columns} column${columns === 1 ? '' : 's'} left`, () =>
              controller.insertLines('columns', false),
            ),
            command(`Insert ${columns} column${columns === 1 ? '' : 's'} right`, () =>
              controller.insertLines('columns', true),
            ),
          ],
        },
        command('Sheet', () => workbook.addSheet()),
        'separator',
        command('Chart', () => controller.insertChart(), { icon: 'insert_chart' }),
        'separator',
        {
          label: 'Function',
          icon: 'functions',
          items: COMMON_FUNCTIONS.map((name) =>
            command(name, () => controller.insertFunction(name)),
          ),
        },
        command('Link', () => controller.insertLink(), { icon: 'link', shortcut: `${MOD}K` }),
        'separator',
        {
          label: 'Smart chips',
          icon: 'alternate_email',
          items: [
            command('People', () => controller.startSmartChip('People'), { icon: 'person' }),
            command('File', () => controller.startSmartChip('Files'), { icon: 'table_view' }),
            command('Date', () => controller.startSmartChip('Dates'), { icon: 'event' }),
            command('Rating', () => controller.startSmartChip('Ratings'), { icon: 'star' }),
          ],
        },
        command('Checkbox', () => controller.insertCheckbox(), { icon: 'check_box' }),
        command('Dropdown', () => controller.insertDropdown(), { icon: 'arrow_drop_down' }),
        'separator',
        command('Comment', () => controller.insertComment(), {
          icon: 'add_comment',
          shortcut: `${MOD}${ALT}M`,
          viewer: workbook.canComment,
        }),
        command('Note', () => controller.editNote(), { shortcut: `${SHIFT}F2` }),
      ],
    },
    {
      label: 'Format',
      items: [
        {
          label: 'Number',
          icon: 'attach_money',
          items: NUMBER_FORMATS.map((option) =>
            option === null
              ? 'separator'
              : command(option.label, () => controller.setFormat(option.type), {
                  checked: (format.type ?? 'general') === option.type,
                  shortcut: option.example,
                }),
          ),
        },
        {
          label: 'Text',
          icon: 'format_bold',
          items: [
            command('Bold', () => controller.setStyle({ bold: format.bold ? undefined : true }), {
              icon: 'format_bold',
              shortcut: `${MOD}B`,
            }),
            command(
              'Italic',
              () => controller.setStyle({ italic: format.italic ? undefined : true }),
              { icon: 'format_italic', shortcut: `${MOD}I` },
            ),
            command(
              'Underline',
              () => controller.setStyle({ underline: format.underline ? undefined : true }),
              { icon: 'format_underlined', shortcut: `${MOD}U` },
            ),
            command(
              'Strikethrough',
              () => controller.setStyle({ strikethrough: format.strikethrough ? undefined : true }),
              { icon: 'strikethrough_s', shortcut: IS_MAC ? '⌘⇧X' : 'Alt+Shift+5' },
            ),
          ],
        },
        {
          label: 'Alignment',
          icon: 'format_align_left',
          items: [
            command('Left', () => controller.setStyle({ align: 'left' }), {
              icon: 'format_align_left',
              shortcut: `${MOD}${SHIFT}L`,
            }),
            command('Center', () => controller.setStyle({ align: 'center' }), {
              icon: 'format_align_center',
              shortcut: `${MOD}${SHIFT}E`,
            }),
            command('Right', () => controller.setStyle({ align: 'right' }), {
              icon: 'format_align_right',
              shortcut: `${MOD}${SHIFT}R`,
            }),
            'separator',
            command('Top', () => controller.setStyle({ verticalAlign: 'top' }), {
              icon: 'vertical_align_top',
            }),
            command('Middle', () => controller.setStyle({ verticalAlign: 'middle' }), {
              icon: 'vertical_align_center',
            }),
            command('Bottom', () => controller.setStyle({ verticalAlign: undefined }), {
              icon: 'vertical_align_bottom',
            }),
          ],
        },
        {
          label: 'Wrapping',
          icon: 'wrap_text',
          items: [
            command('Overflow', () => controller.setStyle({ wrap: undefined }), {
              icon: 'format_text_overflow',
            }),
            command('Wrap', () => controller.setStyle({ wrap: 'wrap' }), { icon: 'wrap_text' }),
            command('Clip', () => controller.setStyle({ wrap: 'clip' }), {
              icon: 'format_text_clip',
            }),
          ],
        },
        {
          label: 'Rotation',
          icon: 'text_rotation_angleup',
          items: ROTATIONS.map((rotation) =>
            command(rotation.label, () => controller.setStyle({ rotation: rotation.value }), {
              icon: rotation.icon,
              checked: format.rotation === rotation.value,
            }),
          ),
        },
        {
          label: 'Merge cells',
          icon: 'cell_merge',
          items: [
            command('Merge all', () => controller.toggleMerge(), {
              disabled: disabled || state.merged || !state.canMerge,
            }),
            command('Unmerge', () => controller.toggleMerge(), {
              disabled: disabled || !state.merged,
            }),
          ],
        },
        'separator',
        command('Conditional formatting', () => controller.openPanel('conditional-formatting')),
        'separator',
        command('Clear formatting', () => controller.clearFormatting(), {
          icon: 'format_clear',
          shortcut: `${MOD}\\`,
        }),
      ],
    },
    {
      label: 'Data',
      items: [
        {
          label: 'Sort sheet',
          items: [
            command('Sort sheet by column, A → Z', () => controller.sortBy(true, true)),
            command('Sort sheet by column, Z → A', () => controller.sortBy(false, true)),
          ],
        },
        {
          label: 'Sort range',
          items: [
            command('Sort range by column, A → Z', () => controller.sortBy(true, false)),
            command('Sort range by column, Z → A', () => controller.sortBy(false, false)),
          ],
        },
        'separator',
        command(
          state.filtered ? 'Remove filter' : 'Create a filter',
          () => controller.toggleFilter(),
          {
            icon: 'filter_alt',
          },
        ),
        'separator',
        command('Data validation', () => controller.openPanel('data-validation')),
        command('Named ranges', () => controller.openPanel('named-ranges')),
      ],
    },
  ];
}

/** Every command in the menus, with where it is ("Format › Number"), for searching them. */
export function menuCommands(menus: Menu[]): { command: MenuCommand; path: string }[] {
  const found: { command: MenuCommand; path: string }[] = [];
  const walk = (entries: MenuEntry[], path: string) => {
    for (const entry of entries) {
      if (entry === 'separator') continue;
      if (isSubmenu(entry)) walk(entry.items, `${path} › ${entry.label}`);
      else found.push({ command: entry, path });
    }
  };
  for (const menu of menus) walk(menu.items, menu.label);
  return found;
}
