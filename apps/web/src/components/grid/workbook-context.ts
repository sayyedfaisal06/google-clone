import { createContext, use } from 'react';

import type { GridController } from './controller.ts';
import type { Workbook } from './workbook.ts';

export interface WorkbookContextValue {
  workbook: Workbook;
  /** Connects the toolbar to whichever grid is showing. */
  controller: GridController;
}

export const WorkbookContext = createContext<WorkbookContextValue | null>(null);

export function useWorkbook(): WorkbookContextValue {
  const value = use(WorkbookContext);
  if (!value) throw new Error('useWorkbook must be used inside a WorkbookProvider');
  return value;
}
