import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { currentUser, subscribeUser } from '@spreedsheet-ai/ui/user';

import { pagePreview } from '../lib/link-previews.ts';
import { listSpreadsheets } from '../lib/spreadsheets.ts';
import type { SyncClient } from '../lib/sync.ts';
import { GridController } from './grid/controller.ts';
import { WorkbookContext } from './grid/workbook-context.ts';

/**
 * Holds the open spreadsheet for everything below it: its workbook, the toolbar ↔ grid connection,
 * and the sync with the server (started while mounted). Others' selections show on the grid, and
 * this session's go to them.
 */
export function WorkbookProvider({ sync, children }: { sync: SyncClient; children: ReactNode }) {
  const [value] = useState(() => ({
    workbook: sync.workbook,
    controller: new GridController(sync.workbook),
    sync,
  }));

  useEffect(() => {
    const { controller, workbook } = value;
    // Smart chips mention people (you, those here now, and those who commented) and link files.
    controller.setChipSources({
      people() {
        const people = new Map<string, string>();
        const me = currentUser();
        people.set(me.id, me.name);
        for (const { user } of sync.getState().collaborators) people.set(user.id, user.name);
        for (const sheet of workbook.sheets) {
          const all = { top: 0, bottom: sheet.rowCount - 1, left: 0, right: sheet.columnCount - 1 };
          for (const [, , thread] of sheet.commentsIn(all)) {
            for (const message of thread.messages) people.set(message.authorId, message.authorName);
          }
        }
        return [...people].map(([id, name]) => ({ id, name }));
      },
      async files() {
        const all = await listSpreadsheets();
        return all
          .filter((spreadsheet) => spreadsheet.id !== sync.spreadsheetId)
          .map(({ id, title }) => ({ id, title }));
      },
      openFile(id) {
        window.open(`/spreadsheets/d/${encodeURIComponent(id)}/edit`, '_blank');
      },
    });
    // Links' cards show the pages' titles and icons, which the server reads.
    controller.setPagePreviews(pagePreview);
    sync.start();
    const unsubscribeController = controller.subscribe(() =>
      sync.setSelection(controller.selection()),
    );
    const unsubscribeSync = sync.subscribe(() => {
      const collaborators = sync
        .getState()
        .collaborators.flatMap(({ user, color, selection }) =>
          selection ? [{ ...selection, name: user.name, color }] : [],
        );
      if (JSON.stringify(collaborators) !== JSON.stringify(controller.collaborators)) {
        controller.setCollaborators(collaborators);
      }
    });
    const unsubscribeUser = subscribeUser(() => sync.setUser(currentUser()));
    return () => {
      unsubscribeController();
      unsubscribeSync();
      unsubscribeUser();
      controller.setChipSources(null);
      controller.setPagePreviews(null);
      sync.stop();
    };
  }, [sync, value]);

  return <WorkbookContext value={value}>{children}</WorkbookContext>;
}
