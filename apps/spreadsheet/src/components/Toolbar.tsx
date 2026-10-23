import type { KeyboardEvent, ReactNode } from 'react';
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ColorIcon, Icon } from '@spreedsheet-ai/ui/Icon';
import type { IconName } from '@spreedsheet-ai/ui/Icon';

import type { BorderTarget } from './grid/commands.ts';
import { CELL_FONT_SIZE } from './grid/constants.ts';
import { FONT_FAMILIES } from './grid/format.ts';
import type {
  Alignment,
  BorderStyle,
  CellFormat,
  TextRotation,
  VerticalAlignment,
  WrapMode,
} from './grid/format.ts';
import { FUNCTION_HELP } from './grid/formula/help.ts';
import { useWorkbook } from './grid/workbook-context.ts';
import { COMMON_FUNCTIONS, NUMBER_FORMATS, ROTATIONS, ZOOMS } from './menus.ts';
import styles from './Toolbar.module.css';
import { ColorPalette } from './toolbar/ColorPalette.tsx';
import { MenuSearch } from './toolbar/MenuSearch.tsx';
import { ToolbarPopover } from './toolbar/ToolbarPopover.tsx';

interface ToolbarProps {
  className?: string;
}

const IS_MAC = /Mac|iPhone|iPad/.test(navigator.userAgent);
const MOD = IS_MAC ? '⌘' : 'Ctrl+';

const TEXT_STYLES = [
  { key: 'bold', label: `Bold (${MOD}B)`, icon: 'format_bold' },
  { key: 'italic', label: `Italic (${MOD}I)`, icon: 'format_italic' },
  {
    key: 'strikethrough',
    label: `Strikethrough (${IS_MAC ? '⌘⇧X' : 'Alt+Shift+5'})`,
    icon: 'strikethrough_s',
  },
] as const;

const BORDER_TARGETS: { target: BorderTarget; label: string; icon: IconName }[] = [
  { target: 'all', label: 'All borders', icon: 'border_all' },
  { target: 'inner', label: 'Inner borders', icon: 'border_inner' },
  { target: 'horizontal', label: 'Horizontal borders', icon: 'border_horizontal' },
  { target: 'vertical', label: 'Vertical borders', icon: 'border_vertical' },
  { target: 'outer', label: 'Outer borders', icon: 'border_outer' },
  { target: 'left', label: 'Left border', icon: 'border_left' },
  { target: 'top', label: 'Top border', icon: 'border_top' },
  { target: 'right', label: 'Right border', icon: 'border_right' },
  { target: 'bottom', label: 'Bottom border', icon: 'border_bottom' },
  { target: 'none', label: 'Clear borders', icon: 'border_clear' },
];

const BORDER_STYLES: { style: BorderStyle; label: string }[] = [
  { style: 'thin', label: 'Thin' },
  { style: 'medium', label: 'Medium' },
  { style: 'thick', label: 'Thick' },
  { style: 'dashed', label: 'Dashed' },
  { style: 'dotted', label: 'Dotted' },
  { style: 'double', label: 'Double' },
];

const ALIGNMENTS: { value: Alignment; label: string; icon: IconName }[] = [
  { value: 'left', label: 'Left', icon: 'format_align_left' },
  { value: 'center', label: 'Center', icon: 'format_align_center' },
  { value: 'right', label: 'Right', icon: 'format_align_right' },
];

const VERTICAL_ALIGNMENTS: { value: VerticalAlignment; label: string; icon: IconName }[] = [
  { value: 'top', label: 'Top', icon: 'vertical_align_top' },
  { value: 'middle', label: 'Middle', icon: 'vertical_align_center' },
  { value: 'bottom', label: 'Bottom', icon: 'vertical_align_bottom' },
];

const WRAP_MODES: { value: WrapMode; label: string; icon: IconName }[] = [
  { value: 'overflow', label: 'Overflow', icon: 'format_text_overflow' },
  { value: 'wrap', label: 'Wrap', icon: 'wrap_text' },
  { value: 'clip', label: 'Clip', icon: 'format_text_clip' },
];

/** The other functions, for the Σ menu after the common ones. */
const OTHER_FUNCTIONS = Object.keys(FUNCTION_HELP)
  .filter((name) => !COMMON_FUNCTIONS.includes(name))
  .sort();

/**
 * The formatting toolbar, laid out as Sheets' (GM3): a rounded bar of groups — history and zoom,
 * number formats, font, font size, text style, cell style, alignment, insert — after the menu
 * search, with the arrow that hides the menus at the end. Groups that don't fit go into a "More"
 * menu, as in Sheets.
 */
export function Toolbar({ className }: ToolbarProps) {
  const { controller, workbook } = useWorkbook();
  const state = useSyncExternalStore(controller.subscribe, controller.getState);
  const format: CellFormat = state.format ?? {};
  const formatType = format.type ?? 'general';
  const fontSize = format.fontSize ?? CELL_FONT_SIZE;
  // Roving tabindex: one control is in the Tab order; arrow keys move between them.
  const [focusIndex, setFocusIndex] = useState(0);
  const [fontSizeText, setFontSizeText] = useState<string | null>(null);
  // The border menu remembers its colour and style, as in Sheets.
  const [borderColor, setBorderColor] = useState('#000000');
  const [borderStyle, setBorderStyle] = useState<BorderStyle>('thin');
  const disabled = !state.active;

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const target = event.target as HTMLElement;
    // Popovers and text inputs handle their own keys.
    if (target.closest('[popover]') || target instanceof HTMLInputElement) return;
    const controls = [
      ...event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), select, input'),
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

  function applyFontSize(text: string) {
    setFontSizeText(null);
    const size = Math.min(400, Math.round(Number(text)));
    if (Number.isFinite(size) && size > 0) {
      controller.setStyle({ fontSize: size === CELL_FONT_SIZE ? undefined : size });
    }
  }

  function stepFontSize(delta: 1 | -1) {
    const size = Math.min(400, Math.max(1, fontSize + delta));
    controller.setStyle({ fontSize: size === CELL_FONT_SIZE ? undefined : size });
  }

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
      disabled={disabled || options.disabled}
      onClick={onClick}
      {...control()}
    >
      <Icon name={icon} />
    </button>
  );

  const menuItem = (
    label: string,
    onClick: () => void,
    options: { checked?: boolean; detail?: string; icon?: ReactNode; font?: string } = {},
  ) => (
    <button
      key={label}
      type="button"
      role={options.checked === undefined ? 'menuitem' : 'menuitemradio'}
      aria-checked={options.checked}
      className={styles.menuItem}
      style={options.font ? { fontFamily: options.font } : undefined}
      onClick={onClick}
    >
      <span className={styles.menuItemIcon}>
        {options.checked ? <Icon name="check" /> : options.icon}
      </span>
      <span className={styles.menuItemLabel}>{label}</span>
      {options.detail && <span className={styles.menuItemDetail}>{options.detail}</span>}
    </button>
  );

  const zoomPercent = `${Math.round(state.zoom * 100)}%`;
  const zoomMenu = () => (
    <ToolbarPopover
      label="Zoom"
      trigger={<span className={styles.textTrigger}>{zoomPercent}</span>}
      disabled={disabled}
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
                controller.setZoom(zoom);
              },
              { checked: state.zoom === zoom },
            ),
          )}
        </div>
      )}
    </ToolbarPopover>
  );
  const commentButton = () =>
    button('add_comment', `Insert comment (${MOD}${IS_MAC ? '⌥' : 'Alt+'}M)`, () =>
      controller.insertComment(),
    );
  // Without edit access, only what doesn't change the spreadsheet (as Sheets' toolbar for viewers).
  const viewGroups: { key: string; content: ReactNode }[] = [
    {
      key: 'view',
      content: (
        <>
          {button('print', `Print (${MOD}P)`, () => controller.print())}
          {zoomMenu()}
        </>
      ),
    },
    ...(workbook.canComment ? [{ key: 'comment', content: commentButton() }] : []),
  ];
  const editGroups: { key: string; content: ReactNode }[] = [
    {
      key: 'history',
      content: (
        <>
          {button('undo', `Undo (${MOD}Z)`, () => controller.undo())}
          {button('redo', `Redo (${IS_MAC ? '⌘⇧Z' : 'Ctrl+Y'})`, () => controller.redo())}
          {button('print', `Print (${MOD}P)`, () => controller.print())}
          {button('format_paint', 'Paint format', () => controller.paintFormat(), {
            pressed: state.painting,
          })}
          {zoomMenu()}
        </>
      ),
    },
    {
      key: 'number',
      content: (
        <>
          {button('attach_money', 'Format as currency', () => controller.setFormat('currency'), {
            pressed: formatType === 'currency',
          })}
          {button('percent', 'Format as percent', () => controller.setFormat('percent'), {
            pressed: formatType === 'percent',
          })}
          {button('decimal_decrease', 'Decrease decimal places', () =>
            controller.changeDecimals(-1),
          )}
          {button('decimal_increase', 'Increase decimal places', () =>
            controller.changeDecimals(1),
          )}
          <ToolbarPopover
            label="More formats"
            trigger={<span className={styles.textTrigger}>123</span>}
            disabled={disabled}
            control={control()}
          >
            {(close) => (
              <div className={styles.menuList} role="menu" aria-label="Number formats">
                {NUMBER_FORMATS.map((option, i) =>
                  option === null ? (
                    <div key={`separator-${i}`} className={styles.menuSeparator} role="separator" />
                  ) : (
                    menuItem(
                      option.label,
                      () => {
                        close();
                        controller.setFormat(option.type);
                      },
                      { checked: formatType === option.type, detail: option.example },
                    )
                  ),
                )}
              </div>
            )}
          </ToolbarPopover>
        </>
      ),
    },
    {
      key: 'font',
      content: (
        <ToolbarPopover
          label="Font"
          trigger={
            <span className={`${styles.textTrigger} ${styles.fontFamily}`}>
              {format.fontFamily ?? 'Default'}
            </span>
          }
          disabled={disabled}
          control={control()}
        >
          {(close) => (
            <div className={styles.menuList} role="menu" aria-label="Fonts">
              {menuItem(
                'Default',
                () => {
                  close();
                  controller.setStyle({ fontFamily: undefined });
                },
                { checked: !format.fontFamily },
              )}
              <div className={styles.menuSeparator} role="separator" />
              {FONT_FAMILIES.map((family) =>
                menuItem(
                  family,
                  () => {
                    close();
                    controller.setStyle({ fontFamily: family });
                  },
                  { checked: format.fontFamily === family, font: family },
                ),
              )}
            </div>
          )}
        </ToolbarPopover>
      ),
    },
    {
      key: 'size',
      content: (
        <>
          {button('remove', 'Decrease font size', () => stepFontSize(-1))}
          <input
            className={styles.fontSize}
            aria-label="Font size"
            title="Font size"
            inputMode="numeric"
            value={fontSizeText ?? String(fontSize)}
            disabled={disabled}
            onChange={(event) => setFontSizeText(event.target.value)}
            onBlur={() => setFontSizeText(null)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') applyFontSize(event.currentTarget.value);
              if (event.key === 'Escape') {
                setFontSizeText(null);
                controller.focusGrid();
              }
            }}
            {...control()}
          />
          {button('add', 'Increase font size', () => stepFontSize(1))}
        </>
      ),
    },
    {
      key: 'text',
      content: (
        <>
          {TEXT_STYLES.map(({ key, label, icon }) => (
            <span key={key} className={styles.contents}>
              {button(
                icon,
                label,
                () => controller.setStyle({ [key]: format[key] ? undefined : true }),
                {
                  pressed: format[key] ?? false,
                },
              )}
            </span>
          ))}
          <ToolbarPopover
            label="Text color"
            trigger={<ColorIcon name="format_color_text" color={format.color ?? '#000000'} />}
            disabled={disabled}
            arrow={false}
            control={control()}
          >
            {(close) => (
              <ColorPalette
                label="Text color"
                value={format.color}
                resetLabel="Reset"
                onPick={(color) => {
                  close();
                  controller.setStyle({ color });
                }}
              />
            )}
          </ToolbarPopover>
        </>
      ),
    },
    {
      key: 'cell',
      content: (
        <>
          <ToolbarPopover
            label="Fill color"
            trigger={<ColorIcon name="format_color_fill" color={format.fill ?? 'transparent'} />}
            disabled={disabled}
            arrow={false}
            control={control()}
          >
            {(close) => (
              <ColorPalette
                label="Fill color"
                value={format.fill}
                resetLabel="Reset"
                onPick={(fill) => {
                  close();
                  controller.setStyle({ fill });
                }}
              />
            )}
          </ToolbarPopover>
          <ToolbarPopover
            label="Borders"
            trigger={<Icon name="border_all" />}
            disabled={disabled}
            arrow={false}
            control={control()}
          >
            {(close) => (
              <div className={styles.borders}>
                <div className={styles.borderTargets}>
                  {BORDER_TARGETS.map(({ target, label, icon }) => (
                    <button
                      key={target}
                      type="button"
                      className={styles.button}
                      aria-label={label}
                      title={label}
                      onClick={() => {
                        close();
                        controller.setBorders(
                          target,
                          target === 'none'
                            ? undefined
                            : { style: borderStyle, color: borderColor },
                        );
                      }}
                    >
                      <Icon name={icon} />
                    </button>
                  ))}
                </div>
                <div className={styles.borderOptions}>
                  <label className={styles.borderColor} title="Border color">
                    <ColorIcon name="border_color" color={borderColor} />
                    <input
                      type="color"
                      aria-label="Border color"
                      value={borderColor}
                      onChange={(event) => setBorderColor(event.target.value)}
                    />
                  </label>
                  <label className={styles.borderStyle} title="Border style">
                    <Icon name="line_style" />
                    <select
                      aria-label="Border style"
                      value={borderStyle}
                      onChange={(event) => setBorderStyle(event.target.value as BorderStyle)}
                    >
                      {BORDER_STYLES.map(({ style, label }) => (
                        <option key={style} value={style}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              </div>
            )}
          </ToolbarPopover>
          {button(
            'cell_merge',
            state.merged ? 'Unmerge cells' : 'Merge cells',
            () => controller.toggleMerge(),
            {
              pressed: state.merged,
              disabled: !state.merged && !state.canMerge,
            },
          )}
        </>
      ),
    },
    {
      key: 'align',
      content: (
        <>
          <ToolbarPopover
            label="Horizontal align"
            trigger={<Icon name={iconOf(ALIGNMENTS, format.align ?? 'left')} />}
            disabled={disabled}
            control={control()}
          >
            {(close) => (
              <Choices
                options={ALIGNMENTS}
                value={format.align}
                onPick={(align) => {
                  close();
                  controller.setStyle({ align });
                }}
              />
            )}
          </ToolbarPopover>
          <ToolbarPopover
            label="Vertical align"
            trigger={<Icon name={iconOf(VERTICAL_ALIGNMENTS, format.verticalAlign ?? 'bottom')} />}
            disabled={disabled}
            control={control()}
          >
            {(close) => (
              <Choices
                options={VERTICAL_ALIGNMENTS}
                value={format.verticalAlign ?? 'bottom'}
                onPick={(verticalAlign) => {
                  close();
                  controller.setStyle({
                    verticalAlign: verticalAlign === 'bottom' ? undefined : verticalAlign,
                  });
                }}
              />
            )}
          </ToolbarPopover>
          <ToolbarPopover
            label="Text wrapping"
            trigger={<Icon name={iconOf(WRAP_MODES, format.wrap ?? 'overflow')} />}
            disabled={disabled}
            control={control()}
          >
            {(close) => (
              <Choices
                options={WRAP_MODES}
                value={format.wrap ?? 'overflow'}
                onPick={(wrap) => {
                  close();
                  controller.setStyle({ wrap: wrap === 'overflow' ? undefined : wrap });
                }}
              />
            )}
          </ToolbarPopover>
          <ToolbarPopover
            label="Text rotation"
            trigger={<Icon name={rotationIcon(format.rotation)} />}
            disabled={disabled}
            control={control()}
          >
            {(close) => (
              <div className={styles.rotation}>
                <div className={styles.choices}>
                  {ROTATIONS.map((rotation) => (
                    <button
                      key={rotation.label}
                      type="button"
                      className={styles.button}
                      aria-label={rotation.label}
                      title={rotation.label}
                      aria-pressed={format.rotation === rotation.value}
                      onClick={() => {
                        close();
                        controller.setStyle({ rotation: rotation.value });
                      }}
                    >
                      <Icon name={rotation.icon} />
                    </button>
                  ))}
                </div>
                <label className={styles.customAngle}>
                  Custom angle
                  <input
                    type="number"
                    min={-90}
                    max={90}
                    step={5}
                    defaultValue={typeof format.rotation === 'number' ? format.rotation : 0}
                    onKeyDown={(event) => {
                      if (event.key !== 'Enter') return;
                      event.preventDefault();
                      const angle = Math.round(Number(event.currentTarget.value));
                      if (!Number.isFinite(angle)) return;
                      close();
                      const clamped = Math.max(-90, Math.min(90, angle));
                      controller.setStyle({ rotation: clamped === 0 ? undefined : clamped });
                    }}
                  />
                  °
                </label>
              </div>
            )}
          </ToolbarPopover>
        </>
      ),
    },
    {
      key: 'insert',
      content: (
        <>
          {button('link', `Insert link (${MOD}K)`, () => controller.insertLink())}
          {commentButton()}
          {button('insert_chart', 'Insert chart', () => controller.insertChart())}
          {button(
            'filter_alt',
            state.filtered ? 'Remove filter' : 'Create a filter',
            () => controller.toggleFilter(),
            { pressed: state.filtered },
          )}
          <ToolbarPopover
            label="Functions"
            trigger={<Icon name="functions" />}
            disabled={disabled}
            control={control()}
          >
            {(close) => (
              <div
                className={`${styles.menuList} ${styles.functions}`}
                role="menu"
                aria-label="Functions"
              >
                {[...COMMON_FUNCTIONS, null, ...OTHER_FUNCTIONS].map((name, i) =>
                  name === null ? (
                    <div key={`separator-${i}`} className={styles.menuSeparator} role="separator" />
                  ) : (
                    menuItem(name, () => {
                      close();
                      controller.insertFunction(name);
                    })
                  ),
                )}
              </div>
            )}
          </ToolbarPopover>
        </>
      ),
    },
  ];

  const groups = workbook.canEdit ? editGroups : viewGroups;
  const { groupsRef, shown } = useOverflow(groups.map((group) => group.key));
  const inline = groups.slice(0, shown);
  const overflow = groups.slice(shown);
  const group = ({ key, content }: (typeof groups)[number], i: number) => (
    <div key={key} className={styles.group} data-group={key}>
      {i > 0 && <Divider />}
      {content}
    </div>
  );

  return (
    <div className={className ? `${styles.wrapper} ${className}` : styles.wrapper}>
      <div className={styles.toolbar} role="toolbar" aria-label="Main" onKeyDown={handleKeyDown}>
        <MenuSearch control={control()} />
        <div ref={groupsRef} className={styles.groups}>
          {inline.map(group)}
          {overflow.length > 0 && (
            <div className={styles.group}>
              <Divider />
              <ToolbarPopover
                label="More"
                trigger={<Icon name="more_vert" />}
                arrow={false}
                control={control()}
              >
                {() => <div className={styles.overflow}>{overflow.map(group)}</div>}
              </ToolbarPopover>
            </div>
          )}
        </div>
        {!workbook.canEdit && (
          <span className={styles.accessBadge}>
            <Icon name={workbook.canComment ? 'comment' : 'visibility'} />
            {workbook.canComment ? 'Comment only' : 'View only'}
          </span>
        )}
        <button
          type="button"
          className={styles.button}
          aria-label={`${state.menusHidden ? 'Show' : 'Hide'} the menus (Ctrl+Shift+F)`}
          title={`${state.menusHidden ? 'Show' : 'Hide'} the menus (Ctrl+Shift+F)`}
          onClick={() => controller.toggleMenus()}
          {...control()}
        >
          <Icon name={state.menusHidden ? 'keyboard_arrow_down' : 'keyboard_arrow_up'} />
        </button>
      </div>
    </div>
  );
}

/** The rotation menu's icon for a cell's rotation (a custom angle tilts up or down). */
function rotationIcon(rotation: TextRotation | undefined): IconName {
  const exact = ROTATIONS.find((r) => r.value === rotation);
  if (exact) return exact.icon;
  return typeof rotation === 'number' && rotation < 0
    ? 'text_rotation_angledown'
    : 'text_rotation_angleup';
}

function iconOf<T extends string>(options: { value: T; icon: IconName }[], value: T): IconName {
  return options.find((option) => option.value === value)?.icon ?? options[0].icon;
}

/**
 * How many of the toolbar's groups fit: they're measured while shown (and remembered), and the
 * ones after the last that fits go into the "More" menu.
 */
function useOverflow(keys: string[]) {
  const groupsRef = useRef<HTMLDivElement>(null);
  const widths = useRef(new Map<string, number>());
  const [shown, setShown] = useState(keys.length);
  const signature = keys.join();

  useLayoutEffect(() => {
    const element = groupsRef.current;
    if (!element) return;
    const fit = () => {
      for (const child of element.querySelectorAll<HTMLElement>(':scope > [data-group]')) {
        widths.current.set(child.dataset.group ?? '', child.offsetWidth);
      }
      // Room for the "More" button when something doesn't fit.
      const more = 44;
      const available = element.clientWidth;
      const list = signature.split(',');
      const all = list.map((key) => widths.current.get(key) ?? 0);
      const total = all.reduce((sum, width) => sum + width, 0);
      let count = list.length;
      if (total > available) {
        let used = 0;
        count = 0;
        while (count < list.length && used + all[count] + more <= available) used += all[count++];
      }
      setShown(count);
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(element);
    return () => observer.disconnect();
  }, [signature]);

  return { groupsRef, shown };
}

function Divider() {
  return <div className={styles.divider} role="separator" aria-orientation="vertical" />;
}

/** A row of icon buttons for picking one value; the current one is pressed. */
function Choices<T extends string>({
  options,
  value,
  onPick,
}: {
  options: { value: T; label: string; icon: IconName }[];
  value: T | undefined;
  onPick: (value: T) => void;
}) {
  return (
    <div className={styles.choices}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          className={styles.button}
          aria-label={option.label}
          title={option.label}
          aria-pressed={option.value === value}
          onClick={() => onPick(option.value)}
        >
          <Icon name={option.icon} />
        </button>
      ))}
    </div>
  );
}
