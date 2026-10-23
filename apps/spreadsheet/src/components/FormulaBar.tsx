import type { FocusEvent, KeyboardEvent } from 'react';
import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';

import styles from './FormulaBar.module.css';
import type { EditEnd } from './grid/controller.ts';
import { useWorkbook } from './grid/workbook-context.ts';

/**
 * The bar above the grid, as in Sheets. The name box shows the selection's address, and goes to
 * one typed into it. The formula bar shows what the active cell holds as typed (its formula, not
 * its value) and edits it; the cell shows the same text while editing.
 */
export function FormulaBar() {
  const { workbook, controller } = useWorkbook();
  const state = useSyncExternalStore(controller.subscribe, controller.getState);
  const named = useSyncExternalStore(workbook.subscribe, () => workbook.namedRanges);
  const listId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const listButtonRef = useRef<HTMLButtonElement>(null);
  // While a box has focus it shows what's typed in it, rather than the grid's state.
  const [name, setName] = useState<string | null>(null);
  const [nameInvalid, setNameInvalid] = useState(false);
  const [content, setContent] = useState<string | null>(null);
  const contentRef = useRef<HTMLTextAreaElement>(null);
  const disabled = !state.active;
  // A formula typed for a cell on another sheet (pointing at cells here) is edited in this bar.
  const { session } = state;
  const activeSheet = useSyncExternalStore(workbook.subscribe, () => workbook.activeSheet.id);
  const sessionCaret = session?.caret;

  // Keep the session's caret in the bar (also after a click puts a reference in), and focus it
  // when the session starts or another sheet shows.
  useEffect(() => {
    const input = contentRef.current;
    if (!input || sessionCaret === undefined) return;
    if (document.activeElement !== input) input.focus();
    input.setSelectionRange(sessionCaret, sessionCaret);
  }, [sessionCaret, session?.text, activeSheet]);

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
    if (session && (key === 'Enter' || key === 'Tab' || key === 'Escape')) {
      event.preventDefault();
      if (key === 'Escape') controller.cancelSession();
      else controller.commitSession();
      return;
    }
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
    if (session) return;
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
      <button
        ref={listButtonRef}
        type="button"
        className={styles.nameList}
        aria-label="Named ranges"
        aria-haspopup="menu"
        popoverTarget={listId}
        disabled={disabled}
      >
        <svg viewBox="0 0 10 10" aria-hidden="true">
          <path d="M2 4l3 3 3-3" />
        </svg>
      </button>
      <div
        ref={listRef}
        id={listId}
        popover="auto"
        role="menu"
        aria-label="Named ranges"
        className={styles.menu}
        onToggle={(event) => {
          const anchor = listButtonRef.current?.getBoundingClientRect();
          const menu = listRef.current;
          if (event.newState !== 'open' || !anchor || !menu) return;
          menu.style.left = `${anchor.left - 104}px`;
          menu.style.top = `${anchor.bottom + 2}px`;
          menu.querySelector<HTMLElement>('[role=menuitem]')?.focus();
        }}
      >
        {named.map((n) => (
          <button
            key={n.name}
            type="button"
            role="menuitem"
            className={styles.menuItem}
            onClick={() => {
              listRef.current?.hidePopover();
              controller.goTo(n.name);
            }}
          >
            {n.name}
          </button>
        ))}
        <button
          type="button"
          role="menuitem"
          className={styles.menuItem}
          onClick={() => {
            listRef.current?.hidePopover();
            controller.openPanel('named-ranges');
          }}
        >
          Manage named ranges
        </button>
      </div>
      <span className={styles.fx} aria-hidden="true">
        fx
      </span>
      <textarea
        ref={contentRef}
        className={styles.content}
        aria-label="Formula bar"
        data-formula-bar
        rows={1}
        wrap="off"
        value={session ? session.text : (content ?? state.content)}
        disabled={disabled && !session}
        readOnly={!workbook.canEdit}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        onFocus={() => {
          if (!session) setContent(controller.getState().content);
        }}
        onChange={(event) => {
          if (session) controller.updateSession(event.target.value, event.target.selectionStart);
          else edit(event.target.value);
        }}
        onSelect={(event) => {
          const caret = event.currentTarget.selectionStart;
          const current = controller.session;
          // Moving the caret away from a pointed reference means the next click adds a new one.
          if (current && caret !== current.caret) {
            controller.updateSession(
              current.text,
              caret,
              current.pointed?.end === caret ? current.pointed : null,
            );
          }
        }}
        onBlur={handleContentBlur}
        onKeyDown={handleContentKeyDown}
      />
    </div>
  );
}
