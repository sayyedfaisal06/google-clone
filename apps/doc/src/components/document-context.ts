import { createContext, useContext } from 'react';

import type { Editor } from '../editor/editor.ts';
import type { EditorView } from '../editor/view.ts';
import type { SyncClient } from '../lib/sync.ts';

export interface DocumentContextValue {
  sync: SyncClient;
  editor: Editor;
  /** Runs a command from the toolbar or a menu, then gives the keyboard back to the document. */
  run: (command: () => void) => void;
  /** Called with the editor's view once it's on the page (null once it's gone). */
  setView: (view: EditorView | null) => void;
}

export const DocumentContext = createContext<DocumentContextValue | null>(null);

/** The open document (inside DocumentProvider). */
export function useDocument(): DocumentContextValue {
  const value = useContext(DocumentContext);
  if (!value) throw new Error('useDocument must be used inside DocumentProvider');
  return value;
}
