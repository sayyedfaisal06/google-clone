import type { CSSProperties, KeyboardEvent, ReactNode } from 'react';
import { useState, useSyncExternalStore } from 'react';
import { ColorIcon, Icon } from '@spreedsheet-ai/ui/Icon';
import type { IconName } from '@spreedsheet-ai/ui/Icon';

import { ZOOMS } from '../editor/editor.ts';
import type { TextToggle } from '../editor/editor.ts';
import { FONT_FAMILIES, NAMED_STYLE_ORDER, NAMED_STYLES } from '../editor/styles.ts';
import type { Alignment, ListType } from '../editor/styles.ts';
import { printDocument } from '../lib/export.ts';
import { useDocument } from './document-context.ts';
import { IS_MAC, LINE_SPACINGS, MOD } from './menus.ts';
import styles from './Toolbar.module.css';
import { ColorPalette } from './toolbar/ColorPalette.tsx';
import { ToolbarPopover } from './toolbar/ToolbarPopover.tsx';

const SHIFT = IS_MAC ? '⇧' : 'Shift+';

const TEXT_STYLES: { key: TextToggle; label: string; icon: IconName }[] = [
  { key: 'bold', label: `Bold (${MOD}B)`, icon: 'format_bold' },
  { key: 'italic', label: `Italic (${MOD}I)`, icon: 'format_italic' },
  { key: 'underline', label: `Underline (${MOD}U)`, icon: 'format_underlined' },
];

const ALIGNMENTS: { value: Alignment; label: string; icon: IconName }[] = [
  { value: 'left', label: `Left align (${MOD}${SHIFT}L)`, icon: 'format_align_left' },
  { value: 'center', label: `Centre align (${MOD}${SHIFT}E)`, icon: 'format_align_center' },
  { value: 'right', label: `Right align (${MOD}${SHIFT}R)`, icon: 'format_align_right' },
  { value: 'justify', label: `Justify (${MOD}${SHIFT}J)`, icon: 'format_align_justify' },
];

const LISTS: { type: ListType; label: string; icon: IconName }[] = [
  { type: 'check', label: `Checklist (${MOD}${SHIFT}9)`, icon: 'checklist' },
  { type: 'bullet', label: `Bulleted list (${MOD}${SHIFT}8)`, icon: 'format_list_bulleted' },
  { type: 'number', label: `Numbered list (${MOD}${SHIFT}7)`, icon: 'format_list_numbered' },
];

/** Labels in the Styles menu are drawn at this share of their style's size. */
const STYLE_PREVIEW_SCALE = 0.75;

/**
 * The formatting toolbar, laid out as Docs' (docs/GOOGLE_DOCS_EDITOR_INTERNALS.md §11.2): history,
 * print and paint format, zoom, paragraph style, font, font size, text style and colours,
 * alignment and spacing, lists, indent, clear formatting, and the arrow that hides the menus.
 * Every control runs one of the editor's commands and shows the formatting where the selection is.
 */
export function Toolbar({
  className,
  menusHidden,
  onToggleMenus,
}: {
  className?: string;
  menusHidden: boolean;
  onToggleMenus: () => void;
}) {
  const { editor, run } = useDocument();
  const state = useSyncExternalStore(editor.subscribe, editor.getState);
  const { format } = state;
  // Roving tabindex: one control is in the Tab order; arrow keys move between them.
  const [focusIndex, setFocusIndex] = useState(0);
  const [fontSizeText, setFontSizeText] = useState<string | null>(null);

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const target = event.target as HTMLElement;
    // Popovers and text inputs handle their own keys.
    if (target.closest('[popover]') || target instanceof HTMLInputElement) return;
    const controls = [
      ...event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), input'),
    ].filter((control) => !control.closest('[popover]'));
    const index = controls.indexOf(document.activeElement as HTMLElement);
    const targets: Record<string, number> = {
      ArrowLeft: index - 1,
      ArrowRight: index + 1,
      Home: 0,
      End: controls.length - 1,
    };
    const next = targets[event.key];
    if (next === undefined || index === -1) return;
    event.preventDefault();
    controls[(next + controls.length) % controls.length].focus();
  }

  let nextIndex = 0;
  const control = () => {
    const index = nextIndex++;
    return { tabIndex: index === focusIndex ? 0 : -1, onFocus: () => setFocusIndex(index) };
  };

  const button = (
    icon: IconName,
    label: string,
    onClick: () => void,
    options: { pressed?: boolean; disabled?: boolean } = {},
  ) => (
    <button
      type="button"
      className={styles.button}
      aria-label={label}
      title={label}
      aria-pressed={options.pressed}
      disabled={options.disabled}
      onClick={() => run(onClick)}
      {...control()}
    >
      <Icon name={icon} />
    </button>
  );

  const menuItem = (
    label: string,
    onClick: () => void,
    options: { checked?: boolean; icon?: ReactNode; style?: CSSProperties } = {},
  ) => (
    <button
      key={label}
      type="button"
      role={options.checked === undefined ? 'menuitem' : 'menuitemradio'}
      aria-checked={options.checked}
      className={styles.menuItem}
      style={options.style}
      onClick={onClick}
    >
      <span className={styles.menuItemIcon}>
        {options.checked ? <Icon name="check" /> : options.icon}
      </span>
      <span className={styles.menuItemLabel}>{label}</span>
    </button>
  );

  function applyFontSize(text: string) {
    setFontSizeText(null);
    const size = Math.min(400, Math.round(Number(text)));
    if (Number.isFinite(size) && size > 0) run(() => editor.setTextStyle({ fontSize: size }));
  }

  /** The font size field: type a size and press Enter (Escape goes back to the document). */
  const fontSizeInput = () => {
    const fontSizeControl = control();
    return (
      <input
        className={styles.fontSize}
        aria-label="Font size"
        title="Font size"
        inputMode="numeric"
        value={fontSizeText ?? (format.fontSize === null ? '' : String(format.fontSize))}
        {...fontSizeControl}
        onFocus={(event) => {
          fontSizeControl.onFocus();
          setFontSizeText(event.currentTarget.value);
          event.currentTarget.select();
        }}
        onChange={(event) => setFontSizeText(event.target.value)}
        onBlur={() => setFontSizeText(null)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            applyFontSize(event.currentTarget.value);
          } else if (event.key === 'Escape') {
            event.preventDefault();
            setFontSizeText(null);
            run(() => {});
          }
        }}
      />
    );
  };

  const divider = <span className={styles.divider} aria-hidden="true" />;
  const menusLabel = `${menusHidden ? 'Show' : 'Hide'} the menus (${IS_MAC ? '^⇧F' : 'Ctrl+Shift+F'})`;
  const named = format.namedStyle ? NAMED_STYLES[format.namedStyle] : null;
  const alignment = ALIGNMENTS.find((a) => a.value === format.align) ?? ALIGNMENTS[0];

  return (
    <div className={className ? `${styles.wrapper} ${className}` : styles.wrapper}>
      <div
        className={styles.toolbar}
        role="toolbar"
        aria-label="Formatting"
        onKeyDown={handleKeyDown}
      >
        <div className={styles.groups}>
          <div className={styles.group}>
            {button('undo', `Undo (${MOD}Z)`, () => editor.undo(), { disabled: !state.canUndo })}
            {button('redo', `Redo (${MOD}Y)`, () => editor.redo(), { disabled: !state.canRedo })}
            {button('print', `Print (${MOD}P)`, () => void printDocument(editor.layout))}
            {button('format_paint', 'Paint format', () => editor.togglePaintFormat(), {
              pressed: state.paintFormat,
            })}
            <ToolbarPopover
              label="Zoom"
              trigger={<span className={styles.textTrigger}>{Math.round(state.zoom * 100)}%</span>}
              className={styles.zoom}
              control={control()}
            >
              {(close) => (
                <div className={styles.menuList} role="menu" aria-label="Zoom">
                  {ZOOMS.map((zoom) =>
                    menuItem(
                      `${Math.round(zoom * 100)}%`,
                      () => {
                        close();
                        run(() => editor.setZoom(zoom));
                      },
                      { checked: state.zoom === zoom },
                    ),
                  )}
                </div>
              )}
            </ToolbarPopover>
          </div>
          {divider}
          <div className={styles.group}>
            <ToolbarPopover
              label="Styles"
              trigger={
                <span className={`${styles.textTrigger} ${styles.styles}`}>
                  {named?.label ?? ''}
                </span>
              }
              control={control()}
            >
              {(close) => (
                <div className={styles.menuList} role="menu" aria-label="Styles">
                  {NAMED_STYLE_ORDER.map((name) => {
                    const style = NAMED_STYLES[name];
                    return menuItem(
                      style.label,
                      () => {
                        close();
                        run(() => editor.setNamedStyle(name));
                      },
                      {
                        checked: format.namedStyle === name,
                        style: {
                          fontSize: `${(style.text.fontSize ?? 11) * STYLE_PREVIEW_SCALE * (4 / 3)}px`,
                          color: style.text.color,
                          fontStyle: style.text.italic ? 'italic' : undefined,
                          minHeight: 36,
                        },
                      },
                    );
                  })}
                </div>
              )}
            </ToolbarPopover>
          </div>
          {divider}
          <div className={styles.group}>
            <ToolbarPopover
              label="Font"
              trigger={
                <span className={`${styles.textTrigger} ${styles.fontFamily}`}>
                  {format.fontFamily ?? ''}
                </span>
              }
              control={control()}
            >
              {(close) => (
                <div className={styles.menuList} role="menu" aria-label="Font">
                  {FONT_FAMILIES.map((family) =>
                    menuItem(
                      family,
                      () => {
                        close();
                        run(() => editor.setTextStyle({ fontFamily: family }));
                      },
                      { checked: format.fontFamily === family, style: { fontFamily: family } },
                    ),
                  )}
                </div>
              )}
            </ToolbarPopover>
          </div>
          {divider}
          <div className={styles.group}>
            {button('remove', `Decrease font size (${MOD}${SHIFT},)`, () =>
              editor.stepFontSize(-1),
            )}
            {fontSizeInput()}
            {button('add', `Increase font size (${MOD}${SHIFT}.)`, () => editor.stepFontSize(1))}
          </div>
          {divider}
          <div className={styles.group}>
            {TEXT_STYLES.map(({ key, label, icon }) => (
              <span key={key} className={styles.contents}>
                {button(icon, label, () => editor.toggleTextStyle(key), { pressed: format[key] })}
              </span>
            ))}
            <ToolbarPopover
              label="Text colour"
              arrow={false}
              trigger={<ColorIcon name="format_color_text" color={format.color} />}
              control={control()}
            >
              {(close) => (
                <ColorPalette
                  label="Text colour"
                  value={format.color}
                  resetLabel="Reset"
                  onPick={(color) => {
                    close();
                    run(() => editor.setTextStyle({ color: color ?? null }));
                  }}
                />
              )}
            </ToolbarPopover>
            <ToolbarPopover
              label="Highlight colour"
              arrow={false}
              trigger={<ColorIcon name="border_color" color={format.background ?? 'transparent'} />}
              control={control()}
            >
              {(close) => (
                <ColorPalette
                  label="Highlight colour"
                  value={format.background ?? undefined}
                  resetLabel="None"
                  onPick={(color) => {
                    close();
                    run(() => editor.setTextStyle({ background: color ?? null }));
                  }}
                />
              )}
            </ToolbarPopover>
          </div>
          {divider}
          <div className={styles.group}>
            <ToolbarPopover
              label="Align and indent"
              trigger={<Icon name={alignment.icon} />}
              control={control()}
            >
              {(close) => (
                <div className={styles.choices} role="menu" aria-label="Align">
                  {ALIGNMENTS.map(({ value, label, icon }) => (
                    <button
                      key={value}
                      type="button"
                      role="menuitemradio"
                      className={styles.button}
                      aria-label={label}
                      title={label}
                      aria-checked={format.align === value}
                      aria-pressed={format.align === value}
                      onClick={() => {
                        close();
                        run(() =>
                          editor.setParagraphStyle({ align: value === 'left' ? null : value }),
                        );
                      }}
                    >
                      <Icon name={icon} />
                    </button>
                  ))}
                </div>
              )}
            </ToolbarPopover>
            <ToolbarPopover
              label="Line & paragraph spacing"
              arrow={false}
              trigger={<Icon name="format_line_spacing" />}
              control={control()}
            >
              {(close) => (
                <div className={styles.menuList} role="menu" aria-label="Line & paragraph spacing">
                  {LINE_SPACINGS.map((spacing) =>
                    menuItem(
                      spacing.label,
                      () => {
                        close();
                        run(() =>
                          editor.setParagraphStyle({
                            lineSpacing: spacing.value === 1.15 ? null : spacing.value,
                          }),
                        );
                      },
                      { checked: format.lineSpacing === spacing.value },
                    ),
                  )}
                  <div className={styles.menuSeparator} role="separator" />
                  {menuItem(
                    format.spaceBefore > 0
                      ? 'Remove space before paragraph'
                      : 'Add space before paragraph',
                    () => {
                      close();
                      run(() => editor.toggleParagraphSpace('spaceBefore'));
                    },
                  )}
                  {menuItem(
                    format.spaceAfter > 0
                      ? 'Remove space after paragraph'
                      : 'Add space after paragraph',
                    () => {
                      close();
                      run(() => editor.toggleParagraphSpace('spaceAfter'));
                    },
                  )}
                </div>
              )}
            </ToolbarPopover>
          </div>
          {divider}
          <div className={styles.group}>
            {LISTS.map(({ type, label, icon }) => (
              <span key={type} className={styles.contents}>
                {button(icon, label, () => editor.toggleList(type), {
                  pressed: format.list === type,
                })}
              </span>
            ))}
            {button('format_indent_decrease', `Decrease indent (${MOD}[)`, () => editor.indent(-1))}
            {button('format_indent_increase', `Increase indent (${MOD}])`, () => editor.indent(1))}
          </div>
          {divider}
          <div className={styles.group}>
            {button('format_clear', `Clear formatting (${MOD}\\)`, () => editor.clearFormatting())}
          </div>
        </div>
        <button
          type="button"
          className={styles.button}
          aria-label={menusLabel}
          title={menusLabel}
          onClick={onToggleMenus}
          {...control()}
        >
          <Icon name={menusHidden ? 'keyboard_arrow_down' : 'keyboard_arrow_up'} />
        </button>
      </div>
    </div>
  );
}
