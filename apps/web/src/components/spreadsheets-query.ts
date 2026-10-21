import { queryOptions } from '@tanstack/react-query';

import { listSpreadsheets } from '../lib/spreadsheets.ts';

/** Every spreadsheet, most recently changed first (for the home page). */
export const spreadsheetsQuery = queryOptions({
  queryKey: ['spreadsheets'],
  queryFn: listSpreadsheets,
});
