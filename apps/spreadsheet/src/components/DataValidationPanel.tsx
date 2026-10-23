import type { DragEvent, KeyboardEvent } from 'react';
import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { Icon } from '@spreedsheet-ai/ui/Icon';

import styles from './ConditionalFormatPanel.module.css';
import { addressRange, formatAddress, parseAddress } from './grid/address.ts';
import { CONDITION_VALUES } from './grid/conditional.ts';
import type { ConditionType } from './grid/conditional.ts';
import type { SheetModel } from './grid/model.ts';
import type { CellRange } from './grid/selection.ts';
import { CHIP_COLORS, chipColors, isDropdown } from './grid/validation.ts';
import type { DropdownStyle, Validation, ValidationRule } from './grid/validation.ts';
import { useWorkbook } from './grid/workbook-context.ts';

type Criterion = 'list' | 'range' | 'checkbox' | ConditionType;

const CRITERIA: { value: Criterion; label: string }[] = [
  { value: 'list', label: 'Dropdown' },
  { value: 'range', label: 'Dropdown (from a range)' },
  { value: 'textContains', label: 'Text contains' },
  { value: 'textNotContains', label: 'Text does not contain' },
  { value: 'textIs', label: 'Text is exactly' },
  { value: 'greaterThan', label: 'Greater than' },
  { value: 'greaterOrEqual', label: 'Greater than or equal to' },
  { value: 'lessThan', label: 'Less than' },
  { value: 'lessOrEqual', label: 'Less than or equal to' },
  { value: 'equal', label: 'Is equal to' },
  { value: 'notEqual', label: 'Is not equal to' },
  { value: 'between', label: 'Is between' },
  { value: 'notBetween', label: 'Is not between' },
  { value: 'checkbox', label: 'Checkbox' },
  { value: 'formula', label: 'Custom formula is' },
];
const CRITERION_LABELS = Object.fromEntries(CRITERIA.map((c) => [c.value, c.label]));

const STYLES: { value: DropdownStyle; label: string }[] = [
  { value: 'chip', label: 'Chip' },
  { value: 'arrow', label: 'Arrow' },
  { value: 'plain', label: 'Plain text' },
];

interface OptionDraft {
  /** Keeps a row's identity while options are added, removed and reordered. */
  key: number;
  value: string;
  color: string | null;
}

interface Draft {
  id: number | null;
  rangeText: string;
  criterion: Criterion;
  options: OptionDraft[];
  source: string;
  /** A range dropdown's colours (by value), kept as they are. */
  sourceColors: Record<string, string>;
  values: [string, string];
  multiple: boolean;
  style: DropdownStyle;
  customValues: boolean;
  checked: string;
  unchecked: string;
  reject: boolean;
  showHelp: boolean;
  helpText: string;
  advanced: boolean;
}

let nextKey = 1;
const option = (value: string, color: string | null = null): OptionDraft => ({
  key: nextKey++,
  value,
  color,
});

function criterionOf(rule: ValidationRule): Criterion {
  return rule.kind === 'condition' ? rule.condition : rule.kind;
}

function rangesText(ranges: readonly CellRange[], sheet: SheetModel): string {
  return ranges.map((r) => formatAddress(r, sheet.rowCount, sheet.columnCount)).join(', ');
}

function summary(rule: ValidationRule): string {
  if (rule.kind === 'list') return 'Dropdown';
  if (rule.kind === 'range') return `Dropdown from ${rule.source}`;
  if (rule.kind === 'checkbox') return 'Checkbox';
  return `${CRITERION_LABELS[rule.condition]} ${rule.values.join(' and ')}`;
}

function draftOf(validation: Validation | null, rangeText: string): Draft {
  const rule = validation?.rule;
  const dropdown = isDropdown(rule) ? rule : null;
  return {
    id: validation?.id ?? null,
    rangeText,
    criterion: rule ? criterionOf(rule) : 'list',
    options:
      rule?.kind === 'list'
        ? rule.values.map((value) => option(value, rule.colors?.[value] ?? null))
        : [option(''), option('')],
    source: rule?.kind === 'range' ? rule.source : '',
    sourceColors: rule?.kind === 'range' ? (rule.colors ?? {}) : {},
    values: rule?.kind === 'condition' ? [rule.values[0] ?? '', rule.values[1] ?? ''] : ['', ''],
    multiple: dropdown?.multiple ?? false,
    style: dropdown?.style ?? 'chip',
    customValues: rule?.kind === 'checkbox' && rule.checked !== undefined,
    checked: rule?.kind === 'checkbox' ? (rule.checked ?? '') : '',
    unchecked: rule?.kind === 'checkbox' ? (rule.unchecked ?? '') : '',
    reject: validation?.reject ?? true,
    showHelp: !!validation?.helpText,
    helpText: validation?.helpText ?? '',
    advanced: false,
  };
}

/**
 * Sheets' "Data validation rules" panel for the shown sheet: the rules (range and criteria, with a
 * dropdown's chips), and a rule's editor: the range, the criteria (a dropdown's options, each with
 * its chip colour, which can be dragged into order; a checkbox's custom values), and the advanced
 * options (help text, warning or rejecting invalid data, and how a dropdown looks).
 */
export function DataValidationPanel({
  sheet,
  editId = null,
}: {
  sheet: SheetModel;
  /** Opens with this rule being edited (Insert > Dropdown, or the dropdown list's pencil). */
  editId?: number | null;
}) {
  const { controller } = useWorkbook();
  const subscribe = useCallback((listener: () => void) => sheet.subscribe(listener), [sheet]);
  const validations = useSyncExternalStore(subscribe, () => sheet.validations);
  const [draft, setDraft] = useState<Draft | null>(() => {
    const validation = sheet.validations.find((v) => v.id === editId);
    return validation ? draftOf(validation, rangesText(validation.ranges, sheet)) : null;
  });
  const [error, setError] = useState<string | null>(null);
  const [dragged, setDragged] = useState<number | null>(null);
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => headingRef.current?.focus(), []);

  function edit(validation: Validation | null) {
    setError(null);
    const range = controller.selectionRange();
    setDraft(
      draftOf(
        validation,
        validation
          ? rangesText(validation.ranges, sheet)
          : range
            ? formatAddress(range, sheet.rowCount, sheet.columnCount)
            : '',
      ),
    );
  }

  /** Saves the rule being edited; false (with the reason shown) if it can't be. */
  function save(): boolean {
    if (!draft) return true;
    const ranges: CellRange[] = [];
    for (const part of draft.rangeText.split(',').filter((p) => p.trim())) {
      const address = parseAddress(part);
      if (!address) {
        setError('Enter ranges like A1:B10, D:D');
        return false;
      }
      ranges.push(addressRange(address, sheet.rowCount, sheet.columnCount));
    }
    if (ranges.length === 0) {
      setError('Enter a range');
      return false;
    }
    const { criterion } = draft;
    const look = { style: draft.style, multiple: draft.style === 'chip' && draft.multiple };
    let rule: ValidationRule;
    if (criterion === 'list') {
      const options = draft.options.filter((o) => o.value.trim());
      rule = {
        kind: 'list',
        values: options.map((o) => o.value.trim()),
        colors: Object.fromEntries(
          options.flatMap((o) => (o.color ? [[o.value.trim(), o.color]] : [])),
        ),
        ...look,
      };
    } else if (criterion === 'range') {
      rule = { kind: 'range', source: draft.source.trim(), colors: draft.sourceColors, ...look };
    } else if (criterion === 'checkbox') {
      rule = draft.customValues
        ? { kind: 'checkbox', checked: draft.checked.trim(), unchecked: draft.unchecked.trim() }
        : { kind: 'checkbox' };
    } else {
      rule = {
        kind: 'condition',
        condition: criterion,
        values: draft.values.slice(0, CONDITION_VALUES[criterion]),
      };
    }
    const id = draft.id ?? Math.max(0, ...validations.map((v) => v.id)) + 1;
    const validation: Validation = {
      id,
      ranges,
      rule,
      reject: draft.reject,
      helpText: (draft.showHelp && draft.helpText.trim()) || undefined,
    };
    const existing = validations.find((v) => v.id === id);
    if (JSON.stringify(existing) !== JSON.stringify(validation)) {
      controller.setValidations(
        existing
          ? validations.map((v) => (v.id === id ? validation : v))
          : [...validations, validation],
      );
    }
    return true;
  }

  /** Done: saves and goes back to the rules, as Sheets does. */
  function done() {
    if (save()) setDraft(null);
  }

  /** Closing keeps what was changed (Sheets applies changes as they're made). */
  function close() {
    if (save()) controller.closePanel();
  }

  function remove() {
    if (draft?.id != null) controller.setValidations(validations.filter((v) => v.id !== draft.id));
    setDraft(null);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== 'Escape' || (event.target as HTMLElement).closest('[popover]')) return;
    event.preventDefault();
    if (draft) done();
    else controller.closePanel();
  }

  const update = (patch: Partial<Draft>) => setDraft((d) => (d ? { ...d, ...patch } : d));
  const setOption = (key: number, patch: Partial<OptionDraft>) =>
    setDraft((d) =>
      d ? { ...d, options: d.options.map((o) => (o.key === key ? { ...o, ...patch } : o)) } : d,
    );

  function dropOn(key: number) {
    setDraft((d) => {
      if (!d || dragged === null || dragged === key) return d;
      const moving = d.options.find((o) => o.key === dragged);
      if (!moving) return d;
      const rest = d.options.filter((o) => o.key !== dragged);
      rest.splice(
        rest.findIndex((o) => o.key === key),
        0,
        moving,
      );
      return { ...d, options: rest };
    });
    setDragged(null);
  }

  const dropdown = draft?.criterion === 'list' || draft?.criterion === 'range';

  return (
    <aside className={styles.panel} aria-labelledby={headingId} onKeyDown={handleKeyDown}>
      <div className={styles.header}>
        <h2 id={headingId} ref={headingRef} tabIndex={-1} className={styles.title}>
          Data validation rules
        </h2>
        <button type="button" className={styles.iconButton} aria-label="Close" onClick={close}>
          ×
        </button>
      </div>
      {!draft && (
        <div className={styles.body}>
          {validations.length === 0 && <p className={styles.empty}>No rules on this sheet yet.</p>}
          <ul className={styles.rules}>
            {validations.map((validation) => (
              <li key={validation.id} className={styles.rule}>
                <button
                  type="button"
                  className={styles.ruleButton}
                  onClick={() => edit(validation)}
                >
                  <span className={styles.ruleText}>
                    <span className={styles.ruleTitle}>{rangesText(validation.ranges, sheet)}</span>
                    <span className={styles.ruleRange}>{summary(validation.rule)}</span>
                    {validation.rule.kind === 'list' && (
                      <span className={styles.chipPreview}>
                        {validation.rule.values.slice(0, 6).map((value) => {
                          const colors = chipColors(
                            validation.rule.kind === 'list'
                              ? validation.rule.colors?.[value]
                              : undefined,
                          );
                          return (
                            <span
                              key={value}
                              className={styles.chip}
                              style={{ background: colors.fill, color: colors.text }}
                            >
                              {value}
                            </span>
                          );
                        })}
                      </span>
                    )}
                  </span>
                </button>
                <button
                  type="button"
                  className={styles.iconButton}
                  aria-label="Remove rule"
                  title="Remove rule"
                  onClick={() =>
                    controller.setValidations(validations.filter((v) => v.id !== validation.id))
                  }
                >
                  <Icon name="delete" />
                </button>
              </li>
            ))}
          </ul>
          <button type="button" className={styles.textButton} onClick={() => edit(null)}>
            <Icon name="add" />
            Add rule
          </button>
        </div>
      )}
      {draft && (
        <form
          className={styles.body}
          onSubmit={(event) => {
            event.preventDefault();
            done();
          }}
        >
          <label className={styles.field}>
            Apply to range
            <input
              className={styles.input}
              value={draft.rangeText}
              aria-invalid={error !== null}
              onChange={(event) => {
                setError(null);
                update({ rangeText: event.target.value });
              }}
            />
          </label>
          <label className={styles.field}>
            Criteria
            <select
              className={styles.input}
              value={draft.criterion}
              onChange={(event) => update({ criterion: event.target.value as Criterion })}
            >
              {CRITERIA.map((criterion) => (
                <option key={criterion.value} value={criterion.value}>
                  {criterion.label}
                </option>
              ))}
            </select>
          </label>
          {draft.criterion === 'list' && (
            <div className={styles.options}>
              {draft.options.map((o, i) => (
                <div
                  key={o.key}
                  className={styles.optionRow}
                  data-dragging={dragged === o.key ? '' : undefined}
                  onDragOver={(event: DragEvent) => {
                    if (dragged !== null) event.preventDefault();
                  }}
                  onDrop={() => dropOn(o.key)}
                >
                  <span
                    className={styles.dragHandle}
                    draggable
                    aria-hidden="true"
                    title="Drag to reorder"
                    onDragStart={(event) => {
                      event.dataTransfer.effectAllowed = 'move';
                      setDragged(o.key);
                    }}
                    onDragEnd={() => setDragged(null)}
                  >
                    <Icon name="drag_indicator" />
                  </span>
                  <ChipColorPicker
                    label={`Colour of ${o.value || `item ${i + 1}`}`}
                    color={o.color}
                    onPick={(color) => setOption(o.key, { color })}
                  />
                  <input
                    className={styles.input}
                    aria-label={`Item ${i + 1}`}
                    placeholder={`Option ${i + 1}`}
                    value={o.value}
                    onChange={(event) => setOption(o.key, { value: event.target.value })}
                  />
                  <button
                    type="button"
                    className={styles.iconButton}
                    aria-label={`Delete item ${i + 1}`}
                    title="Delete item"
                    onClick={() =>
                      update({ options: draft.options.filter((other) => other.key !== o.key) })
                    }
                  >
                    <Icon name="delete" />
                  </button>
                </div>
              ))}
              <button
                type="button"
                className={styles.secondary}
                onClick={() => update({ options: [...draft.options, option('')] })}
              >
                Add another item
              </button>
            </div>
          )}
          {draft.criterion === 'range' && (
            <label className={styles.field}>
              Range of options
              <input
                className={styles.input}
                placeholder="Sheet1!A1:A10"
                value={draft.source}
                onChange={(event) => update({ source: event.target.value })}
              />
            </label>
          )}
          {dropdown && (
            <label className={styles.check}>
              <input
                type="checkbox"
                checked={draft.multiple}
                disabled={draft.style !== 'chip'}
                onChange={(event) => update({ multiple: event.target.checked })}
              />
              Allow multiple selections
            </label>
          )}
          {draft.criterion === 'checkbox' && (
            <>
              <label className={styles.check}>
                <input
                  type="checkbox"
                  checked={draft.customValues}
                  onChange={(event) => update({ customValues: event.target.checked })}
                />
                Use custom cell values
              </label>
              {draft.customValues && (
                <>
                  <label className={styles.field}>
                    Checked
                    <input
                      className={styles.input}
                      value={draft.checked}
                      onChange={(event) => update({ checked: event.target.value })}
                    />
                  </label>
                  <label className={styles.field}>
                    Unchecked
                    <input
                      className={styles.input}
                      value={draft.unchecked}
                      onChange={(event) => update({ unchecked: event.target.value })}
                    />
                  </label>
                </>
              )}
            </>
          )}
          {draft.criterion !== 'list' &&
            draft.criterion !== 'range' &&
            draft.criterion !== 'checkbox' &&
            Array.from({ length: CONDITION_VALUES[draft.criterion] }, (_, i) => (
              <input
                key={i}
                className={styles.input}
                aria-label={i === 0 ? 'Value or formula' : 'Second value'}
                placeholder={draft.criterion === 'formula' ? '=A1>0' : 'Value or formula'}
                value={draft.values[i]}
                onChange={(event) => {
                  const values: [string, string] = [...draft.values];
                  values[i] = event.target.value;
                  update({ values });
                }}
              />
            ))}
          <button
            type="button"
            className={styles.disclosure}
            aria-expanded={draft.advanced}
            onClick={() => update({ advanced: !draft.advanced })}
          >
            Advanced options
            <Icon name={draft.advanced ? 'keyboard_arrow_up' : 'keyboard_arrow_down'} />
          </button>
          {draft.advanced && (
            <>
              <label className={styles.check}>
                <input
                  type="checkbox"
                  checked={draft.showHelp}
                  onChange={(event) => update({ showHelp: event.target.checked })}
                />
                Show help text for a selected cell
              </label>
              {draft.showHelp && (
                <input
                  className={styles.input}
                  aria-label="Help text"
                  placeholder="Enter help text"
                  value={draft.helpText}
                  onChange={(event) => update({ helpText: event.target.value })}
                />
              )}
              <fieldset className={styles.fieldset}>
                <legend>If the data is invalid:</legend>
                <label className={styles.check}>
                  <input
                    type="radio"
                    checked={!draft.reject}
                    onChange={() => update({ reject: false })}
                  />
                  Show a warning
                </label>
                <label className={styles.check}>
                  <input
                    type="radio"
                    checked={draft.reject}
                    onChange={() => update({ reject: true })}
                  />
                  Reject the input
                </label>
              </fieldset>
              {dropdown && (
                <fieldset className={styles.fieldset}>
                  <legend>Display style</legend>
                  {STYLES.map((s) => (
                    <label key={s.value} className={styles.check}>
                      <input
                        type="radio"
                        checked={draft.style === s.value}
                        onChange={() => update({ style: s.value })}
                      />
                      {s.label}
                    </label>
                  ))}
                </fieldset>
              )}
            </>
          )}
          {error && <span className={styles.error}>{error}</span>}
          <div className={styles.actions}>
            {draft.id !== null && (
              <button type="button" className={styles.textButton} onClick={remove}>
                Remove rule
              </button>
            )}
            <span className={styles.spacer} />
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
 * A dropdown option's colour: a swatch that opens Sheets' chip colours (eight light, eight dark)
 * and "None" (grey).
 */
function ChipColorPicker({
  label,
  color,
  onPick,
}: {
  label: string;
  color: string | null;
  onPick: (color: string | null) => void;
}) {
  const id = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const pick = (next: string | null) => {
    document.getElementById(id)?.hidePopover();
    onPick(next);
  };
  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={styles.colorButton}
        aria-label={label}
        title={label}
        aria-haspopup="dialog"
        popoverTarget={id}
      >
        <span
          className={styles.colorDot}
          style={{ background: chipColors(color ?? undefined).fill }}
        />
        <Icon name="arrow_drop_down" />
      </button>
      <div
        ref={popoverRef}
        id={id}
        popover="auto"
        role="dialog"
        aria-label={label}
        className={styles.colorPopover}
        onToggle={(event) => {
          const anchor = buttonRef.current?.getBoundingClientRect();
          const popover = popoverRef.current;
          if (event.newState !== 'open' || !anchor || !popover) return;
          popover.style.left = `${Math.min(anchor.left, window.innerWidth - popover.offsetWidth - 8)}px`;
          popover.style.top = `${anchor.bottom + 4}px`;
          popover.querySelector<HTMLElement>('[aria-pressed="true"], button')?.focus();
        }}
      >
        <div className={styles.swatchGrid}>
          {CHIP_COLORS.map((c) => (
            <button
              key={c.fill}
              type="button"
              className={styles.chipSwatch}
              style={{ background: c.fill, color: c.text }}
              aria-label={c.fill}
              title={c.fill}
              aria-pressed={color === c.fill}
              onClick={() => pick(c.fill)}
            >
              {color === c.fill ? <Icon name="check" size={16} /> : 'A'}
            </button>
          ))}
        </div>
        <button type="button" className={styles.textButton} onClick={() => pick(null)}>
          None
        </button>
      </div>
    </>
  );
}
