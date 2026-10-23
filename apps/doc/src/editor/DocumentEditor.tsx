import { useEffect, useRef } from 'react';

import type { Editor } from './editor.ts';
import styles from './Editor.module.css';
import { EditorView } from './view.ts';

interface DocumentEditorProps {
  editor: Editor;
  /** View > Show ruler. */
  showRuler: boolean;
  /** Gets the view once it's there (to focus it after a toolbar command), and null when it goes. */
  onView?: (view: EditorView | null) => void;
}

/**
 * The document's pages, painted on canvas, with the caret, others' carets and the hidden input
 * over them, under the ruler. EditorView does the work.
 */
export function DocumentEditor({ editor, showRuler, onView }: DocumentEditorProps) {
  const rulerRef = useRef<HTMLDivElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const scroller = scrollerRef.current;
    const content = contentRef.current;
    const overlay = overlayRef.current;
    const input = inputRef.current;
    const ruler = rulerRef.current;
    if (!scroller || !content || !overlay || !input || !ruler) return;
    const view = new EditorView({ scroller, content, overlay, input, ruler }, editor);
    view.focus();
    onView?.(view);
    return () => {
      onView?.(null);
      view.destroy();
    };
  }, [editor, onView]);

  return (
    <div className={styles.editor}>
      {/* Drawn by the view; a pointer tool, so screen readers skip it (indents are on the menus). */}
      <div ref={rulerRef} className={styles.ruler} hidden={!showRuler} aria-hidden="true" />
      <div ref={scrollerRef} className={styles.scroller}>
        <div ref={contentRef} className={styles.content}>
          <div ref={overlayRef} className={styles.overlay} aria-hidden="true" />
          <textarea
            ref={inputRef}
            className={styles.input}
            aria-label="Document content"
            aria-multiline="true"
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            autoComplete="off"
            rows={1}
          />
        </div>
      </div>
    </div>
  );
}
