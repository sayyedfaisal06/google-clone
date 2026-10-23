import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { currentUser, subscribeUser } from '@spreedsheet-ai/ui/user';

import type { EditorView } from '../editor/view.ts';
import type { SyncClient } from '../lib/sync.ts';
import { DocumentContext } from './document-context.ts';
import type { DocumentContextValue } from './document-context.ts';

/**
 * Holds the open document for everything below it: its editor, the sync with the server (started
 * while mounted), and a way for the toolbar and menus to run commands and hand the keyboard back.
 */
export function DocumentProvider({ sync, children }: { sync: SyncClient; children: ReactNode }) {
  const [value] = useState<DocumentContextValue>(() => {
    let view: EditorView | null = null;
    return {
      sync,
      editor: sync.editor,
      run(command) {
        // Focus first: Cut and Copy from the menu go to the document's input.
        view?.focus();
        command();
        view?.revealCaret();
      },
      setView(next) {
        view = next;
      },
    };
  });

  useEffect(() => {
    sync.start();
    const unsubscribeUser = subscribeUser(() => sync.setUser(currentUser()));
    return () => {
      unsubscribeUser();
      sync.stop();
    };
  }, [sync]);

  return <DocumentContext value={value}>{children}</DocumentContext>;
}
