import { createContext, use } from 'react';

import type { SyncClient } from '../../lib/sync.ts';
import type { GridController } from './controller.ts';
import type { Workbook } from './workbook.ts';

export interface WorkbookContextValue {
  workbook: Workbook;
  /** Connects the toolbar to whichever grid is showing. */
  controller: GridController;
  /** Saves changes and brings in others' (title, save status, collaborators, versions). */
  sync: SyncClient;
}

export const WorkbookContext = createContext<WorkbookContextValue | null>(null);

export function useWorkbook(): WorkbookContextValue {
  const value = use(WorkbookContext);
  if (!value) throw new Error('useWorkbook must be used inside a WorkbookProvider');
  return value;
}
