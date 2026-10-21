import type { ReactNode } from 'react';
import { useState } from 'react';

import { GridController } from './grid/controller.ts';
import { Workbook } from './grid/workbook.ts';
import { WorkbookContext } from './grid/workbook-context.ts';

/** Holds the open workbook, and the toolbar ↔ grid connection, for everything below it. */
export function WorkbookProvider({ children }: { children: ReactNode }) {
  const [value] = useState(() => {
    const workbook = new Workbook();
    return { workbook, controller: new GridController(workbook) };
  });
  return <WorkbookContext value={value}>{children}</WorkbookContext>;
}
