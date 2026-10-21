import type { CSSProperties, KeyboardEvent } from 'react';
import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';

import styles from './ConditionalFormatPanel.module.css';
import { addressRange, formatAddress, parseAddress } from './grid/address.ts';
import { CONDITION_VALUES } from './grid/conditional.ts';
import type { ConditionalFormat, ConditionType } from './grid/conditional.ts';
import type { TextStyle } from './grid/format.ts';
import type { SheetModel } from './grid/model.ts';
import type { CellRange } from './grid/selection.ts';
import { useWorkbook } from './grid/workbook-context.ts';

const CONDITIONS: { type: ConditionType; label: string }[] = [
  { type: 'empty', label: 'Is empty' },
  { type: 'notEmpty', label: 'Is not empty' },
  { type: 'textContains', label: 'Text contains' },
  { type: 'textNotContains', label: 'Text does not contain' },
  { type: 'textStartsWith', label: 'Text starts with' },
  { type: 'textEndsWith', label: 'Text ends with' },
  { type: 'textIs', label: 'Text is exactly' },
  { type: 'greaterThan', label: 'Greater than' },
  { type: 'greaterOrEqual', label: 'Greater than or equal to' },
  { type: 'lessThan', label: 'Less than' },
  { type: 'lessOrEqual', label: 'Less than or equal to' },
  { type: 'equal', label: 'Is equal to' },
  { type: 'notEqual', label: 'Is not equal to' },
  { type: 'between', label: 'Is between' },
  { type: 'notBetween', label: 'Is not between' },
  { type: 'formula', label: 'Custom formula is' },
];
const CONDITION_LABELS = Object.fromEntries(CONDITIONS.map((c) => [c.type, c.label]));

/** Sheets' default style for a new rule: a light green fill. */
const DEFAULT_STYLE: TextStyle = { fill: '#b7e1cd' };

/** A rule being added or edited. */
interface Draft {
  /** `null` for a new rule. */
  id: number | null;
  rangeText: string;
  kind: 'condition' | 'scale';
  condition: ConditionType;
  values: [string, string];
  style: TextStyle;
  min: string;
  mid: string | null;
  max: string;
}

function draftOf(format: ConditionalFormat, sheet: SheetModel): Draft {
  const { rule } = format;
  return {
    id: format.id,
    rangeText: rangesText(format.ranges, sheet),
    kind: rule.kind,
    condition: rule.kind === 'condition' ? rule.condition : 'notEmpty',
    values: rule.kind === 'condition' ? [rule.values[0] ?? '', rule.values[1] ?? ''] : ['', ''],
    style: rule.kind === 'condition' ? rule.style : DEFAULT_STYLE,
    min: rule.kind === 'scale' ? rule.min : '#ffffff',
    mid: rule.kind === 'scale' ? (rule.mid ?? null) : null,
    max: rule.kind === 'scale' ? rule.max : '#57bb8a',
  };
}

function rangesText(ranges: readonly CellRange[], sheet: SheetModel): string {
  return ranges.map((r) => formatAddress(r, sheet.rowCount, sheet.columnCount)).join(', ');
}

/** Ranges typed as `A1:B5, D:D`, or `null` if any part isn't an address on this sheet. */
function parseRanges(text: string, sheet: SheetModel): CellRange[] | null {
  const parts = text.split(',').filter((part) => part.trim());
  const ranges: CellRange[] = [];
  for (const part of parts) {
    const address = parseAddress(part);
    if (!address || (address.sheet && address.sheet.toLowerCase() !== sheet.name.toLowerCase())) {
      return null;
    }
    ranges.push(addressRange(address, sheet.rowCount, sheet.columnCount));
  }
  return ranges.length > 0 ? ranges : null;
}

function previewStyle(format: ConditionalFormat): CSSProperties {
  const { rule } = format;
  if (rule.kind === 'scale') {
    const stops = [rule.min, rule.mid, rule.max].filter(Boolean).join(', ');
    return { background: `linear-gradient(to right, ${stops})` };
  }
  const { style } = rule;
  return {
    fontWeight: style.bold ? 700 : undefined,
    fontStyle: style.italic ? 'italic' : undefined,
    textDecoration:
      [style.underline && 'underline', style.strikethrough && 'line-through']
        .filter(Boolean)
        .join(' ') || undefined,
    color: style.color,
    background: style.fill,
  };
}

/**
 * Sheets' "Conditional format rules" side panel for the shown sheet: the rules in the order they
 * apply, and a form to add or edit one. Changes go through the grid, so they can be undone.
 */
export function ConditionalFormatPanel({ sheet }: { sheet: SheetModel }) {
  const { controller } = useWorkbook();
  const state = useSyncExternalStore(controller.subscribe, controller.getState);
  const subscribe = useCallback((listener: () => void) => sheet.subscribe(listener), [sheet]);
  const formats = useSyncExternalStore(subscribe, () => sheet.conditionalFormats);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [rangeError, setRangeError] = useState(false);
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => headingRef.current?.focus(), []);

  function save() {
    if (!draft) return;
    const ranges = parseRanges(draft.rangeText, sheet);
    if (!ranges) {
      setRangeError(true);
      return;
    }
    const id = draft.id ?? Math.max(0, ...formats.map((f) => f.id)) + 1;
    const format: ConditionalFormat = {
      id,
      ranges,
      rule:
        draft.kind === 'scale'
          ? { kind: 'scale', min: draft.min, mid: draft.mid ?? undefined, max: draft.max }
          : {
              kind: 'condition',
              condition: draft.condition,
              values: draft.values.slice(0, CONDITION_VALUES[draft.condition]),
              style: draft.style,
            },
    };
    const exists = formats.some((f) => f.id === id);
    controller.setConditionalFormats(
      exists ? formats.map((f) => (f.id === id ? format : f)) : [...formats, format],
    );
    setDraft(null);
  }

  function remove(id: number) {
    controller.setConditionalFormats(formats.filter((f) => f.id !== id));
    setDraft(null);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    if (draft) setDraft(null);
    else controller.closePanel();
  }

  const update = (patch: Partial<Draft>) => setDraft((d) => (d ? { ...d, ...patch } : d));
  const updateStyle = (patch: Partial<TextStyle>) =>
    setDraft((d) => (d ? { ...d, style: { ...d.style, ...patch } } : d));

  return (
    <aside className={styles.panel} aria-labelledby={headingId} onKeyDown={handleKeyDown}>
      <div className={styles.header}>
        <h2 id={headingId} ref={headingRef} tabIndex={-1} className={styles.title}>
          Conditional format rules
        </h2>
        <button
          type="button"
          className={styles.iconButton}
          aria-label="Close"
          onClick={() => controller.closePanel()}
        >
          ×
        </button>
      </div>

      {!draft && (
        <div className={styles.body}>
          {formats.length === 0 && <p className={styles.empty}>No rules on this sheet yet.</p>}
          <ul className={styles.rules}>
            {formats.map((format) => (
              <li key={format.id} className={styles.rule}>
                <button
                  type="button"
                  className={styles.ruleButton}
                  onClick={() => {
                    setRangeError(false);
                    setDraft(draftOf(format, sheet));
                  }}
                >
                  <span className={styles.preview} style={previewStyle(format)} aria-hidden="true">
                    {format.rule.kind === 'condition' ? '123' : ''}
                  </span>
                  <span className={styles.ruleText}>
                    <span>
                      {format.rule.kind === 'scale'
                        ? 'Color scale'
                        : `${CONDITION_LABELS[format.rule.condition]} ${format.rule.values.join(' and ')}`}
                    </span>
                    <span className={styles.ruleRange}>{rangesText(format.ranges, sheet)}</span>
                  </span>
                </button>
                <button
                  type="button"
                  className={styles.iconButton}
                  aria-label="Delete rule"
                  title="Delete rule"
                  onClick={() => remove(format.id)}
                >
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    aria-hidden="true"
                  >
                    <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" />
                  </svg>
                </button>
              </li>
            ))}
          </ul>
          <button
            type="button"
            className={styles.primary}
            onClick={() => {
              setRangeError(false);
              setDraft({
                id: null,
                rangeText: state.address,
                kind: 'condition',
                condition: 'notEmpty',
                values: ['', ''],
                style: DEFAULT_STYLE,
                min: '#ffffff',
                mid: null,
                max: '#57bb8a',
              });
            }}
          >
            {formats.length === 0 ? 'Add a rule' : 'Add another rule'}
          </button>
        </div>
      )}

      {draft && (
        <form
          className={styles.body}
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          <label className={styles.field}>
            Apply to range
            <input
              className={styles.input}
              value={draft.rangeText}
              aria-invalid={rangeError}
              onChange={(event) => {
                setRangeError(false);
                update({ rangeText: event.target.value });
              }}
            />
            {rangeError && <span className={styles.error}>Enter ranges like A1:B10, D:D</span>}
          </label>

          <div className={styles.tabs} role="radiogroup" aria-label="Rule type">
            {(['condition', 'scale'] as const).map((kind) => (
              <label key={kind} className={styles.tab}>
                <input
                  type="radio"
                  name="kind"
                  checked={draft.kind === kind}
                  onChange={() => update({ kind })}
                />
                {kind === 'condition' ? 'Single color' : 'Color scale'}
              </label>
            ))}
          </div>

          {draft.kind === 'condition' ? (
            <>
              <label className={styles.field}>
                Format cells if…
                <select
                  className={styles.input}
                  value={draft.condition}
                  onChange={(event) => update({ condition: event.target.value as ConditionType })}
                >
                  {CONDITIONS.map((condition) => (
                    <option key={condition.type} value={condition.type}>
                      {condition.label}
                    </option>
                  ))}
                </select>
              </label>
              {Array.from({ length: CONDITION_VALUES[draft.condition] }, (_, i) => (
                <input
                  key={i}
                  className={styles.input}
                  aria-label={i === 0 ? 'Value or formula' : 'Second value'}
                  placeholder={draft.condition === 'formula' ? '=A1>10' : 'Value or formula'}
                  value={draft.values[i]}
                  onChange={(event) => {
                    const values: [string, string] = [...draft.values];
                    values[i] = event.target.value;
                    update({ values });
                  }}
                />
              ))}
              <fieldset className={styles.fieldset}>
                <legend>Formatting style</legend>
                <div className={styles.styleRow}>
                  {(
                    [
                      ['bold', 'B', 'Bold'],
                      ['italic', 'I', 'Italic'],
                      ['underline', 'U', 'Underline'],
                      ['strikethrough', 'S', 'Strikethrough'],
                    ] as const
                  ).map(([key, glyph, label]) => (
                    <button
                      key={key}
                      type="button"
                      className={`${styles.iconButton} ${styles[key]}`}
                      aria-label={label}
                      aria-pressed={draft.style[key] ?? false}
                      onClick={() => updateStyle({ [key]: draft.style[key] ? undefined : true })}
                    >
                      {glyph}
                    </button>
                  ))}
                </div>
                <ColorField
                  label="Text color"
                  value={draft.style.color}
                  fallback="#000000"
                  onChange={(color) => updateStyle({ color })}
                />
                <ColorField
                  label="Fill color"
                  value={draft.style.fill}
                  fallback="#b7e1cd"
                  onChange={(fill) => updateStyle({ fill })}
                />
              </fieldset>
            </>
          ) : (
            <fieldset className={styles.fieldset}>
              <legend>Colors (lowest to highest number)</legend>
              <ColorField
                label="Minpoint"
                value={draft.min}
                onChange={(min) => update({ min: min ?? '#ffffff' })}
              />
              <ColorField
                label="Midpoint"
                value={draft.mid ?? undefined}
                fallback="#ffd666"
                onChange={(mid) => update({ mid: mid ?? null })}
              />
              <ColorField
                label="Maxpoint"
                value={draft.max}
                onChange={(max) => update({ max: max ?? '#57bb8a' })}
              />
            </fieldset>
          )}

          <div className={styles.actions}>
            {draft.id !== null && (
              <button
                type="button"
                className={styles.secondary}
                onClick={() => draft.id !== null && remove(draft.id)}
              >
                Delete
              </button>
            )}
            <span className={styles.spacer} />
            <button type="button" className={styles.secondary} onClick={() => setDraft(null)}>
              Cancel
            </button>
            <button type="submit" className={styles.primary}>
              Done
            </button>
          </div>
        </form>
      )}
    </aside>
  );
}

/**
 * A colour input. With a `fallback` it can also be turned off (unset), shown by its checkbox;
 * without one it always has a colour.
 */
function ColorField({
  label,
  value,
  fallback,
  onChange,
}: {
  label: string;
  value: string | undefined;
  fallback?: string;
  onChange: (color: string | undefined) => void;
}) {
  return (
    <div className={styles.colorField}>
      {fallback ? (
        <label className={styles.check}>
          <input
            type="checkbox"
            checked={value !== undefined}
            onChange={(event) => onChange(event.target.checked ? fallback : undefined)}
          />
          {label}
        </label>
      ) : (
        <span>{label}</span>
      )}
      <input
        type="color"
        aria-label={label}
        value={value ?? fallback ?? '#000000'}
        disabled={value === undefined}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}
