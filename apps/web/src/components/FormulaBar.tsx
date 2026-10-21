import type { FocusEvent, KeyboardEvent } from 'react';
import { useState, useSyncExternalStore } from 'react';

import styles from './FormulaBar.module.css';
import type { EditEnd } from './grid/controller.ts';
import { useWorkbook } from './grid/workbook-context.ts';

/**
 * The bar above the grid, as in Sheets. The name box shows the selection's address, and goes to
 * one typed into it. The formula bar shows what the active cell holds as typed (its formula, not
 * its value) and edits it; the cell shows the same text while editing.
 */
export function FormulaBar() {
  const { controller } = useWorkbook();
  const state = useSyncExternalStore(controller.subscribe, controller.getState);
  // While a box has focus it shows what's typed in it, rather than the grid's state.
  const [name, setName] = useState<string | null>(null);
  const [nameInvalid, setNameInvalid] = useState(false);
  const [content, setContent] = useState<string | null>(null);
  const disabled = !state.active;

  function handleNameKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Enter') {
      event.preventDefault();
      if (controller.goTo(event.currentTarget.value)) setName(null);
      else setNameInvalid(true);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      controller.focusGrid();
    }
  }

  function edit(text: string) {
    setContent(text);
    controller.editFromBar(text);
  }

  function finish(end: EditEnd) {
    setContent(null);
    controller.finishEdit(end);
  }

  function handleContentKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    const { key, shiftKey } = event;
    if (key === 'Enter' && (event.altKey || event.ctrlKey || event.metaKey)) {
      // A line break inside the cell.
      event.preventDefault();
      const input = event.currentTarget;
      input.setRangeText('\n', input.selectionStart, input.selectionEnd, 'end');
      edit(input.value);
    } else if (key === 'Enter') {
      event.preventDefault();
      finish(shiftKey ? 'up' : 'down');
    } else if (key === 'Tab') {
      event.preventDefault();
      finish(shiftKey ? 'left' : 'right');
    } else if (key === 'Escape') {
      event.preventDefault();
      finish('cancel');
    }
  }

  /** Moving focus elsewhere on the page commits; moving into the grid carries on editing there. */
  function handleContentBlur(event: FocusEvent<HTMLTextAreaElement>) {
    setContent(null);
    const to = event.relatedTarget;
    if (controller.getState().editing && to && !controller.gridContains(to)) {
      controller.finishEdit('stay', false);
    }
  }

  return (
    <div className={styles.bar}>
      <input
        className={styles.nameBox}
        aria-label="Name box"
        aria-invalid={nameInvalid}
        title={nameInvalid ? 'Not a cell, range or sheet in this spreadsheet' : undefined}
        value={name ?? state.address}
        disabled={disabled}
        spellCheck={false}
        autoComplete="off"
        onFocus={(event) => {
          setName(state.address);
          event.currentTarget.select();
        }}
        onChange={(event) => {
          setName(event.target.value);
          setNameInvalid(false);
        }}
        onBlur={() => {
          setName(null);
          setNameInvalid(false);
        }}
        onKeyDown={handleNameKeyDown}
      />
      <span className={styles.fx} aria-hidden="true">
        fx
      </span>
      <textarea
        className={styles.content}
        aria-label="Formula bar"
        data-formula-bar
        rows={1}
        wrap="off"
        value={content ?? state.content}
        disabled={disabled}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        onFocus={() => setContent(controller.getState().content)}
        onChange={(event) => edit(event.target.value)}
        onBlur={handleContentBlur}
        onKeyDown={handleContentKeyDown}
      />
    </div>
  );
}
