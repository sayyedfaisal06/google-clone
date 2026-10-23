import { queryOptions } from '@tanstack/react-query';

import { listDocuments } from '../lib/documents.ts';

/** Every document, most recently changed first (for the home page). */
export const documentsQuery = queryOptions({
  queryKey: ['documents'],
  queryFn: listDocuments,
});
