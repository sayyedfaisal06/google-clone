import { useNavigate } from '@tanstack/react-router';
import { useSyncExternalStore } from 'react';
import type { IconName } from '@spreedsheet-ai/ui/Icon';

import { sliceFromHtml } from '../editor/clipboard.ts';
import { ZOOMS } from '../editor/editor.ts';
import { NAMED_STYLE_ORDER, NAMED_STYLES } from '../editor/styles.ts';
import { createDocument } from '../lib/documents.ts';
import { download, documentHtml, documentText, printDocument } from '../lib/export.ts';
import { useDocument } from './document-context.ts';

/** A menu command; `checked` makes it a radio item (e.g. the zoom levels). */
export interface MenuCommand {
  label: string;
  shortcut?: string;
  icon?: IconName;
  checked?: boolean;
  disabled?: boolean;
  action: () => void;
}

/** A menu inside a menu (Format > Text, …). */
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

/** The title's input (File > Rename focuses it). */
export const TITLE_INPUT_ID = 'document-title';

export const IS_MAC = /Mac|iPhone|iPad/.test(navigator.userAgent);
export const MOD = IS_MAC ? '⌘' : 'Ctrl+';
const ALT = IS_MAC ? '⌥' : 'Alt+';
const SHIFT = IS_MAC ? '⇧' : 'Shift+';

/** Format > Line & paragraph spacing, and the toolbar's spacing menu. */
export const LINE_SPACINGS = [
  { value: 1, label: 'Single' },
  { value: 1.15, label: '1.15' },
  { value: 1.5, label: '1.5' },
  { value: 2, label: 'Double' },
];

/** What the menus do outside the document (the page's own settings and dialogs). */
export interface MenuHandlers {
  onWordCount: () => void;
  onToggleMenus: () => void;
  showRuler: boolean;
  onToggleRuler: () => void;
}

/**
 * The menus, as Docs organizes them (docs/GOOGLE_DOCS_EDITOR_INTERNALS.md §11.1), with the
 * commands this app has. Each runs one of the editor's commands, as Docs' menus are lists of its
 * actions.
 */
export function useMenus(handlers: MenuHandlers): Menu[] {
  const { editor, sync, run } = useDocument();
  const navigate = useNavigate();
  const state = useSyncExternalStore(editor.subscribe, editor.getState);
  const { format } = state;
  const title = useSyncExternalStore(sync.subscribe, () => sync.getState().title);

  const fileName = title.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'Untitled document';

  return [
    {
      label: 'File',
      items: [
        {
          label: 'New document',
          icon: 'description',
          action: () => {
            void createDocument().then(({ id }) =>
              navigate({ to: '/document/d/$documentId/edit', params: { documentId: id } }),
            );
          },
        },
        'separator',
        {
          label: 'Rename',
          icon: 'drive_file_rename_outline',
          action: () => document.getElementById(TITLE_INPUT_ID)?.focus(),
        },
        {
          label: 'Download',
          items: [
            {
              label: 'Web page (.html)',
              action: () =>
                download(`${fileName}.html`, documentHtml(editor.model, title), 'text/html'),
            },
            {
              label: 'Plain text (.txt)',
              action: () => download(`${fileName}.txt`, documentText(editor.model), 'text/plain'),
            },
          ],
        },
        'separator',
        {
          label: 'Print',
          icon: 'print',
          shortcut: `${MOD}P`,
          action: () => void printDocument(editor.layout),
        },
      ],
    },
    {
      label: 'Edit',
      items: [
        {
          label: 'Undo',
          icon: 'undo',
          shortcut: `${MOD}Z`,
          disabled: !state.canUndo,
          action: () => run(() => editor.undo()),
        },
        {
          label: 'Redo',
          icon: 'redo',
          shortcut: `${MOD}Y`,
          disabled: !state.canRedo,
          action: () => run(() => editor.redo()),
        },
        'separator',
        {
          label: 'Cut',
          shortcut: `${MOD}X`,
          action: () => run(() => document.execCommand('cut')),
        },
        {
          label: 'Copy',
          icon: 'content_copy',
          shortcut: `${MOD}C`,
          action: () => run(() => document.execCommand('copy')),
        },
        {
          label: 'Paste',
          shortcut: `${MOD}V`,
          action: () => void paste(false),
        },
        {
          label: 'Paste without formatting',
          shortcut: `${MOD}${SHIFT}V`,
          action: () => void paste(true),
        },
        'separator',
        { label: 'Select all', shortcut: `${MOD}A`, action: () => run(() => editor.selectAll()) },
        {
          label: 'Delete',
          icon: 'delete',
          action: () => run(() => editor.deleteBackward('char')),
        },
      ],
    },
    {
      label: 'View',
      items: [
        {
          label: 'Zoom',
          items: ZOOMS.map((zoom) => ({
            label: `${Math.round(zoom * 100)}%`,
            checked: state.zoom === zoom,
            action: () => run(() => editor.setZoom(zoom)),
          })),
        },
        'separator',
        {
          label: 'Show ruler',
          checked: handlers.showRuler,
          action: handlers.onToggleRuler,
        },
        {
          label: 'Hide the menus',
          icon: 'keyboard_arrow_up',
          shortcut: IS_MAC ? '^⇧F' : 'Ctrl+Shift+F',
          action: handlers.onToggleMenus,
        },
      ],
    },
    {
      label: 'Insert',
      items: [
        {
          label: 'Break',
          items: [
            {
              label: 'Page break',
              shortcut: `${MOD}Enter`,
              action: () => run(() => editor.insertPageBreak()),
            },
            {
              label: 'Line break',
              shortcut: `${SHIFT}Enter`,
              action: () => run(() => editor.insertLineBreak()),
            },
          ],
        },
      ],
    },
    {
      label: 'Format',
      items: [
        {
          label: 'Text',
          icon: 'format_bold',
          items: [
            {
              label: 'Bold',
              icon: 'format_bold',
              shortcut: `${MOD}B`,
              checked: format.bold,
              action: () => run(() => editor.toggleTextStyle('bold')),
            },
            {
              label: 'Italic',
              icon: 'format_italic',
              shortcut: `${MOD}I`,
              checked: format.italic,
              action: () => run(() => editor.toggleTextStyle('italic')),
            },
            {
              label: 'Underline',
              icon: 'format_underlined',
              shortcut: `${MOD}U`,
              checked: format.underline,
              action: () => run(() => editor.toggleTextStyle('underline')),
            },
            {
              label: 'Strikethrough',
              icon: 'strikethrough_s',
              shortcut: `${MOD}${SHIFT}X`,
              checked: format.strikethrough,
              action: () => run(() => editor.toggleTextStyle('strikethrough')),
            },
            {
              label: 'Superscript',
              shortcut: `${MOD}.`,
              checked: format.verticalAlign === 'superscript',
              action: () => run(() => editor.toggleVerticalAlign('superscript')),
            },
            {
              label: 'Subscript',
              shortcut: `${MOD},`,
              checked: format.verticalAlign === 'subscript',
              action: () => run(() => editor.toggleVerticalAlign('subscript')),
            },
          ],
        },
        {
          label: 'Paragraph styles',
          icon: 'text_fields',
          items: NAMED_STYLE_ORDER.map((name, i) => ({
            label: NAMED_STYLES[name].label,
            checked: format.namedStyle === name,
            shortcut:
              name === 'normal'
                ? `${MOD}${ALT}0`
                : name.startsWith('h')
                  ? `${MOD}${ALT}${name[1]}`
                  : undefined,
            action: () => run(() => editor.setNamedStyle(NAMED_STYLE_ORDER[i])),
          })),
        },
        {
          label: 'Align & indent',
          icon: 'format_indent_increase',
          items: [
            {
              label: 'Left',
              icon: 'format_align_left',
              shortcut: `${MOD}${SHIFT}L`,
              checked: format.align === 'left',
              action: () => run(() => editor.setParagraphStyle({ align: null })),
            },
            {
              label: 'Centre',
              icon: 'format_align_center',
              shortcut: `${MOD}${SHIFT}E`,
              checked: format.align === 'center',
              action: () => run(() => editor.setParagraphStyle({ align: 'center' })),
            },
            {
              label: 'Right',
              icon: 'format_align_right',
              shortcut: `${MOD}${SHIFT}R`,
              checked: format.align === 'right',
              action: () => run(() => editor.setParagraphStyle({ align: 'right' })),
            },
            {
              label: 'Justified',
              icon: 'format_align_justify',
              shortcut: `${MOD}${SHIFT}J`,
              checked: format.align === 'justify',
              action: () => run(() => editor.setParagraphStyle({ align: 'justify' })),
            },
            'separator',
            {
              label: 'Increase indent',
              icon: 'format_indent_increase',
              shortcut: `${MOD}]`,
              action: () => run(() => editor.indent(1)),
            },
            {
              label: 'Decrease indent',
              icon: 'format_indent_decrease',
              shortcut: `${MOD}[`,
              action: () => run(() => editor.indent(-1)),
            },
          ],
        },
        {
          label: 'Line & paragraph spacing',
          icon: 'format_line_spacing',
          items: [
            ...LINE_SPACINGS.map((spacing) => ({
              label: spacing.label,
              checked: format.lineSpacing === spacing.value,
              action: () =>
                run(() =>
                  editor.setParagraphStyle({
                    lineSpacing: spacing.value === 1.15 ? null : spacing.value,
                  }),
                ),
            })),
            'separator' as const,
            {
              label:
                format.spaceBefore > 0
                  ? 'Remove space before paragraph'
                  : 'Add space before paragraph',
              action: () => run(() => editor.toggleParagraphSpace('spaceBefore')),
            },
            {
              label:
                format.spaceAfter > 0
                  ? 'Remove space after paragraph'
                  : 'Add space after paragraph',
              action: () => run(() => editor.toggleParagraphSpace('spaceAfter')),
            },
          ],
        },
        {
          label: 'Bullets & numbering',
          icon: 'format_list_bulleted',
          items: [
            {
              label: 'Bulleted list',
              icon: 'format_list_bulleted',
              shortcut: `${MOD}${SHIFT}8`,
              checked: format.list === 'bullet',
              action: () => run(() => editor.toggleList('bullet')),
            },
            {
              label: 'Numbered list',
              icon: 'format_list_numbered',
              shortcut: `${MOD}${SHIFT}7`,
              checked: format.list === 'number',
              action: () => run(() => editor.toggleList('number')),
            },
            {
              label: 'Checklist',
              icon: 'checklist',
              shortcut: `${MOD}${SHIFT}9`,
              checked: format.list === 'check',
              action: () => run(() => editor.toggleList('check')),
            },
          ],
        },
        'separator',
        {
          label: 'Clear formatting',
          icon: 'format_clear',
          shortcut: `${MOD}\\`,
          action: () => run(() => editor.clearFormatting()),
        },
      ],
    },
    {
      label: 'Tools',
      items: [
        {
          label: 'Word count',
          shortcut: `${MOD}${SHIFT}C`,
          action: handlers.onWordCount,
        },
      ],
    },
  ];

  /** Edit > Paste: the browser asks first, as reading the clipboard needs permission. */
  async function paste(plain: boolean) {
    try {
      if (!plain && navigator.clipboard.read) {
        for (const item of await navigator.clipboard.read()) {
          if (!item.types.includes('text/html')) continue;
          const slice = sliceFromHtml(await (await item.getType('text/html')).text());
          if (slice) {
            run(() => editor.insertSlice(slice));
            return;
          }
        }
      }
      const text = await navigator.clipboard.readText();
      run(() => editor.insertPlainText(text));
    } catch {
      window.alert(`The browser didn't allow pasting. Use ${MOD}V to paste.`);
    }
  }
}
