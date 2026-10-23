import { createFileRoute } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { currentUser } from '@spreedsheet-ai/ui/user';

import { DocumentLayout } from '../components/DocumentLayout.tsx';
import { DocumentProvider } from '../components/DocumentProvider.tsx';
import { OpenError } from '../components/OpenError.tsx';
import { loadDocument } from '../lib/documents.ts';
import type { LoadedDocument } from '../lib/documents.ts';
import { markOpened } from '../lib/recent.ts';
import { SyncClient } from '../lib/sync.ts';

/**
 * A document, at the URL Docs uses: `/document/d/<id>/edit`. It's loaded once each time it's
 * opened (its latest snapshot and the changes since, as Docs' page carries the whole model), and
 * not again while open: from then on the sync keeps it up to date, also through a lost connection.
 */
export const Route = createFileRoute('/document/d/$documentId/edit')({
  loader: ({ params }) => loadDocument(params.documentId),
  shouldReload: false,
  gcTime: 0,
  component: DocumentPage,
  errorComponent: ({ error }) => <OpenError error={error} />,
});

function DocumentPage() {
  const loaded = Route.useLoaderData();
  return <Document key={loaded.id} loaded={loaded} />;
}

function Document({ loaded }: { loaded: LoadedDocument }) {
  const [sync] = useState(() => new SyncClient(loaded, currentUser()));

  // The tab shows the document's title, as in Docs; the home page lists it as opened now.
  useEffect(() => {
    markOpened(sync.documentId);
    const original = document.title;
    const update = () => {
      document.title = sync.getState().title;
    };
    update();
    const unsubscribe = sync.subscribe(update);
    return () => {
      unsubscribe();
      document.title = original;
    };
  }, [sync]);

  return (
    <DocumentProvider sync={sync}>
      <DocumentLayout />
    </DocumentProvider>
  );
}
