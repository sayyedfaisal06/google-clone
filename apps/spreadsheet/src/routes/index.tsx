import { createFileRoute } from '@tanstack/react-router';

import { Dashboard } from '../components/Dashboard.tsx';
import { spreadsheetsQuery } from '../components/spreadsheets-query.ts';

/** The home page: spreadsheets as cards, as on Sheets' home. */
export const Route = createFileRoute('/')({
  loader: ({ context }) => context.queryClient.ensureQueryData(spreadsheetsQuery),
  component: Dashboard,
});
