import type { KeyboardEvent } from 'react';
import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';

import { colorIndex, initials, PERSON_COLORS } from '@spreedsheet-ai/ui/user';
import { formatTime } from './grid/comment-card.ts';
import { cellAddress } from './grid/selection.ts';
import { useWorkbook } from './grid/workbook-context.ts';
import type { Workbook } from './grid/workbook.ts';
import styles from './ConditionalFormatPanel.module.css';

type Filter = 'open' | 'resolved' | 'all';

/** Changes to the workbook or any of its sheets, as a number that goes up (for re-rendering). */
function useWorkbookVersion(workbook: Workbook): number {
  const [store] = useState(() => {
    let version = 0;
    return {
      subscribe(listener: () => void) {
        let sheets: (() => void)[] = [];
        const bump = () => {
          version++;
          listener();
        };
        const watchSheets = () => {
          for (const unsubscribe of sheets) unsubscribe();
          sheets = workbook.sheets.map((sheet) => sheet.subscribe(bump));
        };
        watchSheets();
        const unsubscribe = workbook.subscribe(() => {
          watchSheets();
          bump();
        });
        return () => {
          unsubscribe();
          for (const off of sheets) off();
        };
      },
      get: () => version,
    };
  });
  return useSyncExternalStore(store.subscribe, store.get);
}

/**
 * All comments (the comments button in the header), as in Sheets: every thread in the spreadsheet,
 * latest first, open or resolved. Clicking one goes to its cell; threads can be resolved or
 * reopened from here.
 */
export function CommentsPanel() {
  const { workbook, controller } = useWorkbook();
  useWorkbookVersion(workbook);
  const [filter, setFilter] = useState<Filter>('open');
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => headingRef.current?.focus(), []);

  const threads = workbook.sheets
    .flatMap((sheet) =>
      [
        ...sheet.commentsIn({
          top: 0,
          bottom: sheet.rowCount - 1,
          left: 0,
          right: sheet.columnCount - 1,
        }),
      ].map(([row, col, thread]) => ({ sheet, row, col, thread })),
    )
    .filter(({ thread }) =>
      filter === 'all' ? true : filter === 'resolved' ? thread.resolved : !thread.resolved,
    )
    .sort((a, b) => (b.thread.messages.at(-1)?.time ?? 0) - (a.thread.messages.at(-1)?.time ?? 0));

  function handleKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    controller.closePanel();
  }

  return (
    <aside className={styles.panel} aria-labelledby={headingId} onKeyDown={handleKeyDown}>
      <div className={styles.header}>
        <h2 id={headingId} ref={headingRef} tabIndex={-1} className={styles.title}>
          Comments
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
      <div className={styles.body}>
        <label className={styles.field}>
          Show
          <select
            className={styles.input}
            value={filter}
            onChange={(event) => setFilter(event.target.value as Filter)}
          >
            <option value="open">Open</option>
            <option value="resolved">Resolved</option>
            <option value="all">All</option>
          </select>
        </label>
        {threads.length === 0 && (
          <p className={styles.empty}>
            {filter === 'resolved' ? 'No resolved comments.' : 'No comments yet.'} Select a cell and
            use Insert › Comment to add one.
          </p>
        )}
        <ul className={styles.list}>
          {threads.map(({ sheet, row, col, thread }) => {
            const [first] = thread.messages;
            const replies = thread.messages.length - 1;
            const where = `${sheet.name} › ${cellAddress({ row, col })}`;
            return (
              <li key={`${sheet.gid}:${thread.id}`} className={styles.card}>
                <button
                  type="button"
                  className={styles.cardButton}
                  aria-label={`${where}: ${first?.authorName ?? ''}: ${first?.text ?? ''}`}
                  onClick={() =>
                    controller.showSheet(sheet, { top: row, bottom: row, left: col, right: col })
                  }
                >
                  <span className={styles.cardMeta}>{where}</span>
                  {first && (
                    <span className={styles.cardHead}>
                      <span
                        className={styles.avatar}
                        style={{ background: PERSON_COLORS[colorIndex(first.authorId)] }}
                        aria-hidden="true"
                      >
                        {initials(first.authorName)}
                      </span>
                      <span className={styles.cardWho}>
                        <span className={styles.cardAuthor}>{first.authorName}</span>
                        <span className={styles.cardMeta}>{formatTime(first.time)}</span>
                      </span>
                    </span>
                  )}
                  <span className={styles.cardText}>{first?.text}</span>
                  {replies > 0 && (
                    <span className={styles.cardMeta}>
                      {replies === 1 ? '1 reply' : `${replies} replies`}
                    </span>
                  )}
                </button>
                {workbook.canComment && (
                  <button
                    type="button"
                    className={styles.secondary}
                    onClick={() =>
                      workbook.changeComment(sheet, row, col, {
                        kind: 'resolve',
                        thread: thread.id,
                        resolved: !thread.resolved,
                      })
                    }
                  >
                    {thread.resolved ? 'Reopen' : 'Resolve'}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </aside>
  );
}
