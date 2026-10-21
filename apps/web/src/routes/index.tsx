import { createFileRoute, redirect } from '@tanstack/react-router';

import { createSpreadsheet, listSpreadsheets } from '../lib/spreadsheets.ts';

/** Opens the most recently edited spreadsheet, or a new one when there are none. */
export const Route = createFileRoute('/')({
  loader: async () => {
    const [latest] = await listSpreadsheets();
    const { id } = latest ?? (await createSpreadsheet());
    throw redirect({ to: '/spreadsheets/d/$spreadsheetId/edit', params: { spreadsheetId: id } });
  },
});
