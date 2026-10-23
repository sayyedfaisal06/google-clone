import { createFileRoute } from '@tanstack/react-router';

import { documentsQuery } from '../components/documents-query.ts';
import { Home } from '../components/Home.tsx';

/** The home page: documents as cards, as on Docs' home. */
export const Route = createFileRoute('/')({
  loader: ({ context }) => context.queryClient.ensureQueryData(documentsQuery),
  component: Home,
});
