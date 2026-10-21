import type { KeyboardEvent, ReactNode } from 'react';
import { useState, useSyncExternalStore } from 'react';

import type { BorderTarget } from './grid/commands.ts';
import { CELL_FONT_SIZE } from './grid/constants.ts';
import { FONT_FAMILIES } from './grid/format.ts';
import type {
  Alignment,
  BorderStyle,
  CellFormat,
  FormatType,
  VerticalAlignment,
  WrapMode,
} from './grid/format.ts';
import { useWorkbook } from './grid/workbook-context.ts';
import styles from './Toolbar.module.css';
import { ColorPalette } from './toolbar/ColorPalette.tsx';
import {
  AlignIcon,
  BorderIcon,
  ClearFormattingIcon,
  ConditionalFormattingIcon,
  FillColorIcon,
  FilterIcon,
  MergeIcon,
  TextColorIcon,
  VerticalAlignIcon,
  WrapIcon,
} from './toolbar/icons.tsx';
import { ToolbarPopover } from './toolbar/ToolbarPopover.tsx';

interface ToolbarProps {
  className?: string;
}

const FORMATS: { type: FormatType; label: string }[] = [
  { type: 'general', label: 'Automatic' },
  { type: 'text', label: 'Plain text' },
  { type: 'number', label: 'Number' },
  { type: 'percent', label: 'Percent' },
  { type: 'scientific', label: 'Scientific' },
  { type: 'currency', label: 'Currency' },
  { type: 'date', label: 'Date' },
  { type: 'time', label: 'Time' },
  { type: 'datetime', label: 'Date time' },
];

const TEXT_STYLES = [
  { key: 'bold', label: 'Bold', glyph: 'B' },
  { key: 'italic', label: 'Italic', glyph: 'I' },
  { key: 'strikethrough', label: 'Strikethrough', glyph: 'S' },
  { key: 'underline', label: 'Underline', glyph: 'U' },
] as const;

const BORDER_TARGETS: { target: BorderTarget; label: string }[] = [
  { target: 'all', label: 'All borders' },
  { target: 'inner', label: 'Inner borders' },
  { target: 'horizontal', label: 'Horizontal borders' },
  { target: 'vertical', label: 'Vertical borders' },
  { target: 'outer', label: 'Outer borders' },
  { target: 'left', label: 'Left border' },
  { target: 'top', label: 'Top border' },
  { target: 'right', label: 'Right border' },
  { target: 'bottom', label: 'Bottom border' },
  { target: 'none', label: 'Clear borders' },
];

const BORDER_STYLES: { style: BorderStyle; label: string }[] = [
  { style: 'thin', label: 'Thin' },
  { style: 'medium', label: 'Medium' },
  { style: 'thick', label: 'Thick' },
  { style: 'dashed', label: 'Dashed' },
  { style: 'dotted', label: 'Dotted' },
  { style: 'double', label: 'Double' },
];

const ALIGNMENTS: { value: Alignment; label: string }[] = [
  { value: 'left', label: 'Left' },
  { value: 'center', label: 'Center' },
  { value: 'right', label: 'Right' },
];

const VERTICAL_ALIGNMENTS: { value: VerticalAlignment; label: string }[] = [
  { value: 'top', label: 'Top' },
  { value: 'middle', label: 'Middle' },
  { value: 'bottom', label: 'Bottom' },
];

const WRAP_MODES: { value: WrapMode; label: string }[] = [
  { value: 'overflow', label: 'Overflow' },
  { value: 'wrap', label: 'Wrap' },
  { value: 'clip', label: 'Clip' },
];

export function Toolbar({ className }: ToolbarProps) {
  const { controller } = useWorkbook();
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

  return (
    <div
      className={className ? `${styles.toolbar} ${className}` : styles.toolbar}
      role="toolbar"
      aria-label="Formatting"
      onKeyDown={handleKeyDown}
    >
      <button
        type="button"
        className={styles.button}
        aria-label="Format as currency"
        title="Format as currency"
        aria-pressed={formatType === 'currency'}
        disabled={disabled}
        onClick={() => controller.setFormat('currency')}
        {...control()}
      >
        $
      </button>
      <button
        type="button"
        className={styles.button}
        aria-label="Format as percent"
        title="Format as percent"
        aria-pressed={formatType === 'percent'}
        disabled={disabled}
        onClick={() => controller.setFormat('percent')}
        {...control()}
      >
        %
      </button>
      <button
        type="button"
        className={styles.button}
        aria-label="Decrease decimal places"
        title="Decrease decimal places"
        disabled={disabled}
        onClick={() => controller.changeDecimals(-1)}
        {...control()}
      >
        .0
        <span aria-hidden="true" className={styles.arrow}>
          ←
        </span>
      </button>
      <button
        type="button"
        className={styles.button}
        aria-label="Increase decimal places"
        title="Increase decimal places"
        disabled={disabled}
        onClick={() => controller.changeDecimals(1)}
        {...control()}
      >
        .00
        <span aria-hidden="true" className={styles.arrow}>
          →
        </span>
      </button>
      <select
        className={styles.select}
        aria-label="Number format"
        value={formatType}
        disabled={disabled}
        onChange={(event) => controller.setFormat(event.target.value as FormatType)}
        {...control()}
      >
        {FORMATS.map((option) => (
          <option key={option.type} value={option.type}>
            {option.label}
          </option>
        ))}
      </select>
      <Divider />
      <select
        className={`${styles.select} ${styles.fontFamily}`}
        aria-label="Font"
        value={format.fontFamily ?? ''}
        disabled={disabled}
        onChange={(event) => controller.setStyle({ fontFamily: event.target.value || undefined })}
        {...control()}
      >
        <option value="">Default</option>
        {FONT_FAMILIES.map((family) => (
          <option key={family} value={family} style={{ fontFamily: family }}>
            {family}
          </option>
        ))}
      </select>
      <Divider />
      <button
        type="button"
        className={styles.button}
        aria-label="Decrease font size"
        title="Decrease font size"
        disabled={disabled}
        onClick={() => stepFontSize(-1)}
        {...control()}
      >
        −
      </button>
      <input
        className={styles.fontSize}
        aria-label="Font size"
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
      <button
        type="button"
        className={styles.button}
        aria-label="Increase font size"
        title="Increase font size"
        disabled={disabled}
        onClick={() => stepFontSize(1)}
        {...control()}
      >
        +
      </button>
      <Divider />
      {TEXT_STYLES.map(({ key, label, glyph }) => (
        <button
          key={key}
          type="button"
          className={`${styles.button} ${styles[key]}`}
          aria-label={label}
          title={label}
          aria-pressed={format[key] ?? false}
          disabled={disabled}
          onClick={() => controller.setStyle({ [key]: format[key] ? undefined : true })}
          {...control()}
        >
          {glyph}
        </button>
      ))}
      <ToolbarPopover
        label="Text color"
        trigger={<TextColorIcon color={format.color ?? 'var(--color-text)'} />}
        disabled={disabled}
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
      <ToolbarPopover
        label="Fill color"
        trigger={<FillColorIcon color={format.fill ?? 'transparent'} />}
        disabled={disabled}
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
      <Divider />
      <ToolbarPopover
        label="Borders"
        trigger={<BorderIcon target="all" />}
        disabled={disabled}
        control={control()}
      >
        {(close) => (
          <div className={styles.borders}>
            <div className={styles.borderTargets}>
              {BORDER_TARGETS.map(({ target, label }) => (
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
                      target === 'none' ? undefined : { style: borderStyle, color: borderColor },
                    );
                  }}
                >
                  <BorderIcon target={target} />
                </button>
              ))}
            </div>
            <div className={styles.borderOptions}>
              <label className={styles.custom}>
                Color
                <input
                  type="color"
                  value={borderColor}
                  onChange={(event) => setBorderColor(event.target.value)}
                />
              </label>
              <select
                className={styles.select}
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
            </div>
          </div>
        )}
      </ToolbarPopover>
      <button
        type="button"
        className={styles.button}
        aria-label={state.merged ? 'Unmerge cells' : 'Merge cells'}
        title={state.merged ? 'Unmerge cells' : 'Merge cells'}
        aria-pressed={state.merged}
        disabled={disabled || (!state.merged && !state.canMerge)}
        onClick={() => controller.toggleMerge()}
        {...control()}
      >
        <MergeIcon />
      </button>
      <Divider />
      <ToolbarPopover
        label="Horizontal align"
        trigger={<AlignIcon align={format.align ?? 'left'} />}
        disabled={disabled}
        control={control()}
      >
        {(close) => (
          <Choices
            options={ALIGNMENTS}
            value={format.align}
            icon={(value) => <AlignIcon align={value} />}
            onPick={(align) => {
              close();
              controller.setStyle({ align });
            }}
          />
        )}
      </ToolbarPopover>
      <ToolbarPopover
        label="Vertical align"
        trigger={<VerticalAlignIcon align={format.verticalAlign ?? 'bottom'} />}
        disabled={disabled}
        control={control()}
      >
        {(close) => (
          <Choices
            options={VERTICAL_ALIGNMENTS}
            value={format.verticalAlign ?? 'bottom'}
            icon={(value) => <VerticalAlignIcon align={value} />}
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
        trigger={<WrapIcon mode={format.wrap ?? 'overflow'} />}
        disabled={disabled}
        control={control()}
      >
        {(close) => (
          <Choices
            options={WRAP_MODES}
            value={format.wrap ?? 'overflow'}
            icon={(value) => <WrapIcon mode={value} />}
            onPick={(wrap) => {
              close();
              controller.setStyle({ wrap: wrap === 'overflow' ? undefined : wrap });
            }}
          />
        )}
      </ToolbarPopover>
      <Divider />
      <button
        type="button"
        className={styles.button}
        aria-label="Clear formatting"
        title="Clear formatting"
        disabled={disabled}
        onClick={() => controller.clearFormatting()}
        {...control()}
      >
        <ClearFormattingIcon />
      </button>
      <button
        type="button"
        className={styles.button}
        aria-label={state.filtered ? 'Remove filter' : 'Create a filter'}
        title={state.filtered ? 'Remove filter' : 'Create a filter'}
        aria-pressed={state.filtered}
        disabled={disabled}
        onClick={() => controller.toggleFilter()}
        {...control()}
      >
        <FilterIcon />
      </button>
      <button
        type="button"
        className={styles.button}
        aria-label="Conditional formatting"
        title="Conditional formatting"
        aria-pressed={state.panel === 'conditional-formatting'}
        disabled={disabled}
        onClick={() =>
          state.panel === 'conditional-formatting'
            ? controller.closePanel()
            : controller.openPanel('conditional-formatting')
        }
        {...control()}
      >
        <ConditionalFormattingIcon />
      </button>
    </div>
  );
}

function Divider() {
  return <div className={styles.divider} role="separator" aria-orientation="vertical" />;
}

/** A row of icon buttons for picking one value; the current one is pressed. */
function Choices<T extends string>({
  options,
  value,
  icon,
  onPick,
}: {
  options: { value: T; label: string }[];
  value: T | undefined;
  icon: (value: T) => ReactNode;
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
          {icon(option.value)}
        </button>
      ))}
    </div>
  );
}
