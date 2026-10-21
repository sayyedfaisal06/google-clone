import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';

import type { SyncClient } from '../lib/sync.ts';
import { currentUser, subscribeUser } from '../lib/user.ts';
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
    const { controller } = value;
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
      sync.stop();
    };
  }, [sync, value]);

  return <WorkbookContext value={value}>{children}</WorkbookContext>;
}
