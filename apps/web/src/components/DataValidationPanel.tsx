import type { KeyboardEvent } from 'react';
import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';

import styles from './ConditionalFormatPanel.module.css';
import { addressRange, formatAddress, parseAddress } from './grid/address.ts';
import { CONDITION_VALUES } from './grid/conditional.ts';
import type { ConditionType } from './grid/conditional.ts';
import type { SheetModel } from './grid/model.ts';
import type { CellRange } from './grid/selection.ts';
import type { Validation, ValidationRule } from './grid/validation.ts';
import { useWorkbook } from './grid/workbook-context.ts';

type Criterion = 'list' | 'range' | 'checkbox' | ConditionType;

const CRITERIA: { value: Criterion; label: string }[] = [
  { value: 'list', label: 'Dropdown' },
  { value: 'range', label: 'Dropdown (from a range)' },
  { value: 'checkbox', label: 'Checkbox' },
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
  { value: 'formula', label: 'Custom formula is' },
];
const CRITERION_LABELS = Object.fromEntries(CRITERIA.map((c) => [c.value, c.label]));

interface Draft {
  id: number | null;
  rangeText: string;
  criterion: Criterion;
  /** Dropdown options, one per line. */
  options: string;
  source: string;
  values: [string, string];
  reject: boolean;
  helpText: string;
}

function criterionOf(rule: ValidationRule): Criterion {
  return rule.kind === 'condition' ? rule.condition : rule.kind;
}

function rangesText(ranges: readonly CellRange[], sheet: SheetModel): string {
  return ranges.map((r) => formatAddress(r, sheet.rowCount, sheet.columnCount)).join(', ');
}

function summary(validation: Validation): string {
  const { rule } = validation;
  if (rule.kind === 'list') return `Dropdown: ${rule.values.join(', ')}`;
  if (rule.kind === 'range') return `Dropdown from ${rule.source}`;
  if (rule.kind === 'checkbox') return 'Checkbox';
  return `${CRITERION_LABELS[rule.condition]} ${rule.values.join(' and ')}`;
}

/**
 * Sheets' "Data validation rules" side panel for the shown sheet: the rules, and a form to add or
 * edit one (range, criteria, and whether invalid input is rejected or just marked).
 */
export function DataValidationPanel({ sheet }: { sheet: SheetModel }) {
  const { controller } = useWorkbook();
  const subscribe = useCallback((listener: () => void) => sheet.subscribe(listener), [sheet]);
  const validations = useSyncExternalStore(subscribe, () => sheet.validations);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => headingRef.current?.focus(), []);

  function edit(validation: Validation | null) {
    setError(null);
    const range = controller.selectionRange();
    const rule = validation?.rule;
    setDraft({
      id: validation?.id ?? null,
      rangeText: validation
        ? rangesText(validation.ranges, sheet)
        : range
          ? formatAddress(range, sheet.rowCount, sheet.columnCount)
          : '',
      criterion: rule ? criterionOf(rule) : 'list',
      options: rule?.kind === 'list' ? rule.values.join('\n') : '',
      source: rule?.kind === 'range' ? rule.source : '',
      values: rule?.kind === 'condition' ? [rule.values[0] ?? '', rule.values[1] ?? ''] : ['', ''],
      reject: validation?.reject ?? true,
      helpText: validation?.helpText ?? '',
    });
  }

  function save() {
    if (!draft) return;
    const ranges: CellRange[] = [];
    for (const part of draft.rangeText.split(',').filter((p) => p.trim())) {
      const address = parseAddress(part);
      if (!address) return setError('Enter ranges like A1:B10, D:D');
      ranges.push(addressRange(address, sheet.rowCount, sheet.columnCount));
    }
    if (ranges.length === 0) return setError('Enter a range');
    const { criterion } = draft;
    const rule: ValidationRule =
      criterion === 'list'
        ? {
            kind: 'list',
            values: draft.options
              .split('\n')
              .map((o) => o.trim())
              .filter(Boolean),
          }
        : criterion === 'range'
          ? { kind: 'range', source: draft.source.trim() }
          : criterion === 'checkbox'
            ? { kind: 'checkbox' }
            : {
                kind: 'condition',
                condition: criterion,
                values: draft.values.slice(0, CONDITION_VALUES[criterion]),
              };
    const id = draft.id ?? Math.max(0, ...validations.map((v) => v.id)) + 1;
    const validation: Validation = {
      id,
      ranges,
      rule,
      reject: draft.reject,
      helpText: draft.helpText.trim() || undefined,
    };
    controller.setValidations(
      validations.some((v) => v.id === id)
        ? validations.map((v) => (v.id === id ? validation : v))
        : [...validations, validation],
    );
    setDraft(null);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    if (draft) setDraft(null);
    else controller.closePanel();
  }

  const update = (patch: Partial<Draft>) => setDraft((d) => (d ? { ...d, ...patch } : d));

  return (
    <aside className={styles.panel} aria-labelledby={headingId} onKeyDown={handleKeyDown}>
      <div className={styles.header}>
        <h2 id={headingId} ref={headingRef} tabIndex={-1} className={styles.title}>
          Data validation rules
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
                    <span>{summary(validation)}</span>
                    <span className={styles.ruleRange}>{rangesText(validation.ranges, sheet)}</span>
                  </span>
                </button>
                <button
                  type="button"
                  className={styles.iconButton}
                  aria-label="Delete rule"
                  title="Delete rule"
                  onClick={() =>
                    controller.setValidations(validations.filter((v) => v.id !== validation.id))
                  }
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
          <button type="button" className={styles.primary} onClick={() => edit(null)}>
            Add rule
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
            <label className={styles.field}>
              Options (one per line)
              <textarea
                className={styles.input}
                rows={4}
                value={draft.options}
                onChange={(event) => update({ options: event.target.value })}
              />
            </label>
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
          <fieldset className={styles.fieldset}>
            <legend>If the data is invalid</legend>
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
          <label className={styles.field}>
            Help text
            <input
              className={styles.input}
              value={draft.helpText}
              onChange={(event) => update({ helpText: event.target.value })}
            />
          </label>
          {error && <span className={styles.error}>{error}</span>}
          <div className={styles.actions}>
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
